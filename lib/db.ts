import { promises as fs } from "node:fs";
import path from "node:path";
import { config, NODE_IDS, type NodeId } from "./config";

/**
 * Metadata store — the "DynamoDB" of this system.
 *
 * File BYTES never live here. This store only records where things are:
 * users, files (ordered chunk-hash lists), chunks (locations + refCount),
 * shares, and node up/down state.
 *
 * Default implementation is a JSON file (.data/db.json) with atomic writes
 * (write temp file, then rename) and an in-process write queue so concurrent
 * API calls cannot corrupt it. The whole metadata layer is isolated in this
 * one module: swapping in DynamoDB or MongoDB means reimplementing
 * `withDb`/`readDb` behind the same record shapes. See README for the
 * DynamoDB table design this maps to.
 */

export interface User {
  id: string;
  email: string;
  name: string;
  passwordHash: string; // hex scrypt output
  salt: string; // hex
  quotaBytes: number;
  usedBytes: number;
  createdAt: string;
}

export type FileStatus = "UPLOADING" | "READY" | "FAILED";

export interface FileRec {
  id: string; // also the uploadId while UPLOADING
  ownerId: string;
  name: string;
  size: number;
  mimeType: string;
  fileHash: string; // SHA-256 of the whole file
  chunkHashes: string[]; // ordered SHA-256 per chunk
  status: FileStatus;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface Chunk {
  hash: string; // content address: SHA-256 of the chunk bytes
  size: number;
  locations: NodeId[]; // nodes that hold a copy (up or down)
  refCount: number; // number of READY files referencing this chunk
  createdAt: string;
}

export interface Share {
  id: string;
  fileId: string;
  token: string;
  expiresAt: string;
  downloadCount: number;
  createdAt: string;
}

export interface Db {
  users: User[];
  files: FileRec[];
  chunks: Chunk[];
  shares: Share[];
  nodeState: Record<NodeId, boolean>; // true = up
}

function emptyDb(): Db {
  return {
    users: [],
    files: [],
    chunks: [],
    shares: [],
    nodeState: Object.fromEntries(NODE_IDS.map((n) => [n, true])) as Record<
      NodeId,
      boolean
    >,
  };
}

const dbPath = () => path.join(config.dataDir, "db.json");

let cache: Db | null = null;
let queue: Promise<unknown> = Promise.resolve();

async function load(): Promise<Db> {
  if (cache) return cache;
  try {
    const raw = await fs.readFile(dbPath(), "utf8");
    const parsed = JSON.parse(raw) as Db;
    // Tolerate older/partial files.
    cache = { ...emptyDb(), ...parsed };
    for (const n of NODE_IDS) {
      if (typeof cache.nodeState[n] !== "boolean") cache.nodeState[n] = true;
    }
  } catch {
    cache = emptyDb();
  }
  return cache;
}

async function persist(db: Db): Promise<void> {
  await fs.mkdir(config.dataDir, { recursive: true });
  const tmp = `${dbPath()}.tmp-${process.pid}`;
  await fs.writeFile(tmp, JSON.stringify(db, null, 2), "utf8");
  await fs.rename(tmp, dbPath()); // atomic on the same filesystem
}

/** Run `fn` with exclusive access to the metadata, then persist. */
export function withDb<T>(fn: (db: Db) => Promise<T> | T): Promise<T> {
  const run = queue.then(async () => {
    const db = await load();
    const result = await fn(db);
    await persist(db);
    return result;
  });
  // Keep the queue alive even if one operation throws.
  queue = run.catch(() => undefined);
  return run;
}

/** Read-only access, still queued behind writes for a consistent view. */
export function readDb<T>(fn: (db: Db) => Promise<T> | T): Promise<T> {
  const run = queue.then(async () => fn(await load()));
  queue = run.catch(() => undefined);
  return run;
}
