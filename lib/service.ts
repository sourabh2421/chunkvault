import { randomBytes, randomUUID } from "node:crypto";
import { config, NODE_IDS, type NodeId } from "./config";
import {
  readDb,
  withDb,
  type Chunk,
  type Db,
  type FileRec,
  type Share,
  type User,
} from "./db";
import { HASH_RE, placeChunk, sha256Hex } from "./ring";
import { storage, storageDriverName } from "./storage";

/**
 * Core ChunkVault logic, shared by the API routes.
 *
 * The split that makes this "distributed storage" and not a file-upload app:
 * metadata (lib/db.ts) knows file -> ordered chunk hashes -> node locations;
 * storage nodes (lib/storage.ts) hold only content-addressed chunk bytes;
 * this module owns placement, dedup, replication, repair and refcounting.
 */

export class ServiceError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export function publicFile(file: FileRec) {
  return {
    id: file.id,
    name: file.name,
    size: file.size,
    mimeType: file.mimeType,
    fileHash: file.fileHash,
    chunkCount: file.chunkHashes.length,
    status: file.status,
    createdAt: file.createdAt,
    updatedAt: file.updatedAt,
    completedAt: file.completedAt ?? null,
  };
}

function healthyNodes(db: Db): NodeId[] {
  return NODE_IDS.filter((n) => db.nodeState[n]);
}

/** Locations on nodes that are currently up. */
function liveLocations(db: Db, chunk: Chunk): NodeId[] {
  return chunk.locations.filter((n) => db.nodeState[n]);
}

function chunkByHash(db: Db, hash: string): Chunk | undefined {
  return db.chunks.find((c) => c.hash === hash);
}

/** A chunk is "present" if metadata knows a copy on a live node. */
function isPresent(db: Db, hash: string): boolean {
  const chunk = chunkByHash(db, hash);
  return Boolean(chunk && liveLocations(db, chunk).length > 0);
}

export interface InitInput {
  name: string;
  size: number;
  mimeType?: string;
  fileHash: string;
  chunkHashes: string[];
}

export async function initUpload(user: User, input: InitInput) {
  const { name, size, fileHash, chunkHashes } = input;
  if (!name || typeof name !== "string") {
    throw new ServiceError("name is required");
  }
  if (!Number.isInteger(size) || size < 0) {
    throw new ServiceError("size must be a non-negative integer");
  }
  if (!HASH_RE.test(fileHash)) throw new ServiceError("invalid fileHash");
  if (!Array.isArray(chunkHashes) || chunkHashes.some((h) => !HASH_RE.test(h))) {
    throw new ServiceError("invalid chunkHashes");
  }
  const expectedChunks = size === 0 ? 0 : Math.ceil(size / config.chunkSize);
  if (chunkHashes.length !== expectedChunks) {
    throw new ServiceError(
      `chunkHashes length ${chunkHashes.length} does not match size ${size} ` +
        `at chunk size ${config.chunkSize} (expected ${expectedChunks})`,
    );
  }

  const now = new Date().toISOString();
  const { file, missing, resumed } = await withDb((db) => {
    // Resume: same owner re-selecting the same file reuses the upload record,
    // so init only reports chunks that are still missing.
    let existing = db.files.find(
      (f) =>
        f.ownerId === user.id &&
        f.fileHash === fileHash &&
        f.size === size &&
        f.status === "UPLOADING",
    );
    let resumedUpload = Boolean(existing);
    if (!existing) {
      const owner = db.users.find((u) => u.id === user.id);
      if (!owner) throw new ServiceError("user not found", 404);
      if (owner.usedBytes + size > Math.max(owner.quotaBytes, config.quotaBytes)) {
        throw new ServiceError("storage quota exceeded", 413);
      }
      existing = {
        id: randomUUID(),
        ownerId: user.id,
        name,
        size,
        mimeType: input.mimeType || "application/octet-stream",
        fileHash,
        chunkHashes,
        status: "UPLOADING",
        createdAt: now,
        updatedAt: now,
      };
      db.files.push(existing);
      resumedUpload = false;
    } else {
      existing.name = name;
      existing.chunkHashes = chunkHashes;
      existing.updatedAt = now;
    }
    const missingIdx = chunkHashes
      .map((hash, index) => (isPresent(db, hash) ? -1 : index))
      .filter((i) => i >= 0);
    return { file: existing, missing: missingIdx, resumed: resumedUpload };
  });

  // Instant-complete path: every chunk already stored (dedup hit).
  let finalFile = file;
  let finalMissing = missing;
  if (missing.length === 0) {
    const result = await tryComplete(user, file.id);
    finalFile = result.file;
    finalMissing = result.missing;
  }

  return {
    uploadId: finalFile.id,
    file: publicFile(finalFile),
    chunkSize: config.chunkSize,
    missingChunks: finalMissing,
    dedupedChunks: chunkHashes.length - finalMissing.length,
    resumed,
    instantComplete: finalFile.status === "READY",
  };
}

export async function putChunk(
  user: User,
  fileId: string,
  index: number,
  bytes: Buffer,
) {
  const snapshot = await readDb((db) => {
    const file = db.files.find((f) => f.id === fileId);
    if (!file || file.ownerId !== user.id) {
      throw new ServiceError("upload not found", 404);
    }
    if (file.status !== "UPLOADING") {
      throw new ServiceError(`file is ${file.status}, not UPLOADING`, 409);
    }
    if (!Number.isInteger(index) || index < 0 || index >= file.chunkHashes.length) {
      throw new ServiceError("chunk index out of range");
    }
    const hash = file.chunkHashes[index];
    const expectedSize =
      index === file.chunkHashes.length - 1
        ? file.size - config.chunkSize * index
        : config.chunkSize;
    const chunk = chunkByHash(db, hash);
    return {
      file,
      hash,
      expectedSize,
      healthy: healthyNodes(db),
      existingLocations: chunk ? [...chunk.locations] : [],
      liveCount: chunk ? liveLocations(db, chunk).length : 0,
    };
  });

  if (bytes.length !== snapshot.expectedSize) {
    throw new ServiceError(
      `chunk ${index} must be ${snapshot.expectedSize} bytes, got ${bytes.length}`,
    );
  }
  // Content addressing: the bytes must hash to the name they claim.
  if (sha256Hex(bytes) !== snapshot.hash) {
    throw new ServiceError("chunk hash mismatch: bytes do not match declared hash");
  }
  if (snapshot.healthy.length === 0) {
    throw new ServiceError("no storage nodes are up", 503);
  }

  // Idempotent: already replicated enough on live nodes -> nothing to write.
  if (snapshot.liveCount >= config.replicationFactor) {
    return { index, hash: snapshot.hash, locations: snapshot.existingLocations, alreadyStored: true };
  }

  const targets = placeChunk(
    snapshot.hash,
    snapshot.healthy,
    config.replicationFactor,
  );
  const driver = storage();
  const written: NodeId[] = [];
  for (const node of targets) {
    if (snapshot.existingLocations.includes(node) && (await driver.exists(node, snapshot.hash))) {
      written.push(node);
      continue;
    }
    await driver.put(node, snapshot.hash, bytes);
    written.push(node);
  }

  const locations = await withDb((db) => {
    let chunk = chunkByHash(db, snapshot.hash);
    if (!chunk) {
      chunk = {
        hash: snapshot.hash,
        size: bytes.length,
        locations: [],
        refCount: 0,
        createdAt: new Date().toISOString(),
      };
      db.chunks.push(chunk);
    }
    for (const node of written) {
      if (!chunk.locations.includes(node)) chunk.locations.push(node);
    }
    const file = db.files.find((f) => f.id === fileId);
    if (file) file.updatedAt = new Date().toISOString();
    return [...chunk.locations];
  });

  return { index, hash: snapshot.hash, locations, alreadyStored: false };
}

/**
 * Verify every chunk has at least one physically readable live replica,
 * then mark READY, bump chunk refCounts and charge quota. Idempotent.
 */
export async function tryComplete(user: User, fileId: string) {
  const snapshot = await readDb((db) => {
    const file = db.files.find((f) => f.id === fileId);
    if (!file || file.ownerId !== user.id) {
      throw new ServiceError("file not found", 404);
    }
    return { file, nodeState: { ...db.nodeState }, chunks: db.chunks };
  });
  if (snapshot.file.status === "READY") {
    return { file: snapshot.file, missing: [] as number[] };
  }

  const driver = storage();
  const missing: number[] = [];
  for (let i = 0; i < snapshot.file.chunkHashes.length; i++) {
    const hash = snapshot.file.chunkHashes[i];
    const chunk = snapshot.chunks.find((c) => c.hash === hash);
    const live = (chunk?.locations ?? []).filter((n) => snapshot.nodeState[n]);
    let readable = false;
    for (const node of live) {
      if (await driver.exists(node, hash)) {
        readable = true;
        break;
      }
    }
    if (!readable) missing.push(i);
  }
  if (missing.length > 0) return { file: snapshot.file, missing };

  const file = await withDb((db) => {
    const rec = db.files.find((f) => f.id === fileId);
    if (!rec) throw new ServiceError("file not found", 404);
    if (rec.status === "READY") return rec;
    const owner = db.users.find((u) => u.id === user.id);
    if (!owner) throw new ServiceError("user not found", 404);
    if (owner.usedBytes + rec.size > Math.max(owner.quotaBytes, config.quotaBytes)) {
      rec.status = "FAILED";
      rec.updatedAt = new Date().toISOString();
      throw new ServiceError("storage quota exceeded", 413);
    }
    for (const hash of new Set(rec.chunkHashes)) {
      const chunk = chunkByHash(db, hash);
      if (chunk) chunk.refCount += 1;
    }
    owner.usedBytes += rec.size;
    rec.status = "READY";
    rec.completedAt = new Date().toISOString();
    rec.updatedAt = rec.completedAt;
    return rec;
  });
  return { file, missing: [] as number[] };
}

export async function getOwnedFile(user: User, fileId: string): Promise<FileRec> {
  return readDb((db) => {
    const file = db.files.find((f) => f.id === fileId);
    if (!file || file.ownerId !== user.id) {
      throw new ServiceError("file not found", 404);
    }
    return file;
  });
}

export async function uploadStatus(user: User, fileId: string) {
  return readDb((db) => {
    const file = db.files.find((f) => f.id === fileId);
    if (!file || file.ownerId !== user.id) {
      throw new ServiceError("file not found", 404);
    }
    const missingChunks = file.chunkHashes
      .map((hash, index) => (isPresent(db, hash) ? -1 : index))
      .filter((i) => i >= 0);
    return { file: publicFile(file), missingChunks };
  });
}

/**
 * Reassemble a file chunk by chunk, in order, from any live replica.
 * Each chunk's hash is verified on read; a missing/corrupt replica falls
 * through to the next one. This is why download survives a node failure.
 *
 * Trade-off: the file is assembled in memory (bounded by the per-user
 * quota) so the response carries an exact Content-Length. A production
 * system would stream or hand out presigned URLs instead — see LEARN.md.
 */
export async function readFileBytes(file: FileRec): Promise<Buffer> {
  const out = Buffer.alloc(file.size);
  let offset = 0;
  const driver = storage();
  for (const hash of file.chunkHashes) {
    const locations = await readDb((db) => {
      const chunk = chunkByHash(db, hash);
      // Down nodes are treated as unreachable.
      return chunk ? liveLocations(db, chunk) : ([] as NodeId[]);
    });
    let chunkBytes: Buffer | null = null;
    for (const node of locations) {
      const bytes = await driver.get(node, hash);
      if (bytes && sha256Hex(bytes) === hash) {
        chunkBytes = bytes;
        break;
      }
      // Missing or corrupt replica: try the next one.
    }
    if (!chunkBytes) {
      throw new ServiceError(
        `chunk ${hash} has no readable live replica`,
        503,
      );
    }
    chunkBytes.copy(out, offset);
    offset += chunkBytes.length;
  }
  return out;
}

export function downloadHeaders(file: FileRec): HeadersInit {
  const safeName = file.name.replace(/["\r\n]/g, "_");
  return {
    "Content-Type": file.mimeType || "application/octet-stream",
    "Content-Length": String(file.size),
    "Content-Disposition": `attachment; filename="${safeName}"`,
  };
}

export async function deleteFile(user: User, fileId: string) {
  const toPhysicallyDelete = await withDb((db) => {
    const idx = db.files.findIndex((f) => f.id === fileId);
    if (idx === -1 || db.files[idx].ownerId !== user.id) {
      throw new ServiceError("file not found", 404);
    }
    const [file] = db.files.splice(idx, 1);
    // Shares of a deleted file die with it.
    db.shares = db.shares.filter((s) => s.fileId !== file.id);
    if (file.status === "READY") {
      const owner = db.users.find((u) => u.id === user.id);
      if (owner) owner.usedBytes = Math.max(0, owner.usedBytes - file.size);
      for (const hash of new Set(file.chunkHashes)) {
        const chunk = chunkByHash(db, hash);
        if (chunk) chunk.refCount = Math.max(0, chunk.refCount - 1);
      }
    }
    return collectOrphanChunks(db);
  });
  await physicallyDelete(toPhysicallyDelete);
  return { deleted: fileId, chunksRemoved: toPhysicallyDelete.length };
}

/**
 * Chunks with refCount 0 that no remaining file (READY or UPLOADING)
 * references can be physically removed from every node.
 */
function collectOrphanChunks(db: Db): Chunk[] {
  const referenced = new Set<string>();
  for (const f of db.files) for (const h of f.chunkHashes) referenced.add(h);
  const orphans = db.chunks.filter(
    (c) => c.refCount <= 0 && !referenced.has(c.hash),
  );
  if (orphans.length > 0) {
    const orphanHashes = new Set(orphans.map((c) => c.hash));
    db.chunks = db.chunks.filter((c) => !orphanHashes.has(c.hash));
  }
  return orphans;
}

async function physicallyDelete(chunks: Chunk[]): Promise<void> {
  const driver = storage();
  for (const chunk of chunks) {
    for (const node of chunk.locations) {
      await driver.delete(node, chunk.hash).catch(() => undefined);
    }
  }
}

export async function createShare(
  user: User,
  fileId: string,
  expiresInDays = 7,
  expiresInSeconds?: number,
): Promise<Share> {
  return withDb((db) => {
    const file = db.files.find((f) => f.id === fileId);
    if (!file || file.ownerId !== user.id) {
      throw new ServiceError("file not found", 404);
    }
    if (file.status !== "READY") {
      throw new ServiceError("only READY files can be shared", 409);
    }
    const ttlMs =
      expiresInSeconds !== undefined
        ? expiresInSeconds * 1000
        : Math.max(1, expiresInDays) * 24 * 60 * 60 * 1000;
    const share: Share = {
      id: randomUUID(),
      fileId,
      token: randomBytes(32).toString("base64url"),
      expiresAt: new Date(Date.now() + ttlMs).toISOString(),
      downloadCount: 0,
      createdAt: new Date().toISOString(),
    };
    db.shares.push(share);
    return share;
  });
}

export async function resolveShare(token: string) {
  return readDb((db) => {
    const share = db.shares.find((s) => s.token === token);
    if (!share) throw new ServiceError("share link not found", 404);
    if (new Date(share.expiresAt).getTime() < Date.now()) {
      throw new ServiceError("share link has expired", 410);
    }
    const file = db.files.find((f) => f.id === share.fileId);
    if (!file || file.status !== "READY") {
      throw new ServiceError("shared file is no longer available", 404);
    }
    return { share, file };
  });
}

export async function recordShareDownload(shareId: string): Promise<void> {
  await withDb((db) => {
    const share = db.shares.find((s) => s.id === shareId);
    if (share) share.downloadCount += 1;
  });
}

export async function healthReport() {
  return readDb((db) => {
    const nodes = NODE_IDS.map((id) => {
      const held = db.chunks.filter((c) => c.locations.includes(id));
      return {
        id,
        up: db.nodeState[id],
        chunkCount: held.length,
        bytes: held.reduce((sum, c) => sum + c.size, 0),
      };
    });
    const chunkDetails = db.chunks.map((c) => ({
      hash: c.hash,
      size: c.size,
      locations: c.locations,
      liveReplicas: liveLocations(db, c).length,
      refCount: c.refCount,
    }));
    const underReplicated = chunkDetails.filter(
      (c) => c.liveReplicas < config.replicationFactor,
    );
    return {
      driver: storageDriverName(),
      replicationFactor: config.replicationFactor,
      nodes,
      totalChunks: db.chunks.length,
      totalFiles: db.files.length,
      underReplicatedCount: underReplicated.length,
      underReplicated,
      chunks: chunkDetails,
    };
  });
}

export async function setNodeState(node: NodeId, up: boolean) {
  if (!NODE_IDS.includes(node)) throw new ServiceError("unknown node", 404);
  await withDb((db) => {
    db.nodeState[node] = up;
  });
  return { node, up };
}

/**
 * Repair: for every under-replicated chunk, copy it from a verified live
 * replica to healthy nodes (ring preference first) until the replication
 * factor is restored or no healthy node remains.
 */
export async function repair() {
  const snapshot = await readDb((db) => ({
    healthy: healthyNodes(db),
    chunks: db.chunks.map((c) => ({
      ...c,
      locations: [...c.locations],
      live: liveLocations(db, c),
    })),
  }));
  const driver = storage();
  const repaired: string[] = [];
  const stillUnder: string[] = [];
  const newLocations = new Map<string, NodeId[]>();

  for (const chunk of snapshot.chunks) {
    if (chunk.live.length >= config.replicationFactor) continue;
    // Find a verified source replica.
    let source: Buffer | null = null;
    for (const node of chunk.live) {
      const bytes = await driver.get(node, chunk.hash);
      if (bytes && sha256Hex(bytes) === chunk.hash) {
        source = bytes;
        break;
      }
    }
    if (!source) {
      stillUnder.push(chunk.hash);
      continue;
    }
    const preferred = placeChunk(
      chunk.hash,
      snapshot.healthy,
      snapshot.healthy.length,
    );
    const live = new Set(chunk.live);
    for (const node of preferred) {
      if (live.size >= config.replicationFactor) break;
      if (live.has(node)) continue;
      await driver.put(node, chunk.hash, source);
      live.add(node);
      const list = newLocations.get(chunk.hash) ?? [];
      list.push(node);
      newLocations.set(chunk.hash, list);
    }
    if (live.size >= config.replicationFactor) repaired.push(chunk.hash);
    else stillUnder.push(chunk.hash);
  }

  if (newLocations.size > 0) {
    await withDb((db) => {
      for (const [hash, nodes] of newLocations) {
        const chunk = chunkByHash(db, hash);
        if (!chunk) continue;
        for (const node of nodes) {
          if (!chunk.locations.includes(node)) chunk.locations.push(node);
        }
      }
    });
  }
  return { repaired, repairedCount: repaired.length, stillUnder };
}

/** Remove incomplete uploads older than maxAgeHours, then orphan chunks. */
export async function cleanup(maxAgeHours = 24) {
  const cutoff = Date.now() - maxAgeHours * 60 * 60 * 1000;
  const result = await withDb((db) => {
    const before = db.files.length;
    db.files = db.files.filter(
      (f) =>
        f.status === "READY" ||
        new Date(f.updatedAt).getTime() >= cutoff,
    );
    const removedUploads = before - db.files.length;
    const orphans = collectOrphanChunks(db);
    return { removedUploads, orphans };
  });
  await physicallyDelete(result.orphans);
  return {
    removedUploads: result.removedUploads,
    chunksRemoved: result.orphans.length,
  };
}
