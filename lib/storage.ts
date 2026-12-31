import { promises as fs } from "node:fs";
import path from "node:path";
import { config, type NodeId } from "./config";
import { blobDelete, blobEnabled, blobExists, blobGet, blobPut } from "./blobstore";

/**
 * Storage-node driver: the "S3" of this system.
 *
 * A storage node is anything that can put/get/delete/exists a chunk by its
 * content hash. Two drivers implement the same interface:
 *
 *  - local (default, fully tested): each node is a directory under
 *    .data/nodes/<node-id>/, chunk bytes in a file named by hash. This
 *    simulates three separate servers on one machine.
 *  - s3 (STORAGE_DRIVER=s3): each node maps to an S3-compatible bucket
 *    (AWS S3 or Cloudflare R2) from env vars. Same code path, real cloud.
 *    Honest status: typechecks and builds, but NOT tested against a live
 *    bucket because no credentials were available during development.
 */

export interface StorageDriver {
  put(node: NodeId, hash: string, bytes: Buffer): Promise<void>;
  get(node: NodeId, hash: string): Promise<Buffer | null>;
  delete(node: NodeId, hash: string): Promise<void>;
  exists(node: NodeId, hash: string): Promise<boolean>;
}

class LocalDriver implements StorageDriver {
  private fileFor(node: NodeId, hash: string): string {
    return path.join(config.dataDir, "nodes", node, hash);
  }

  async put(node: NodeId, hash: string, bytes: Buffer): Promise<void> {
    const file = this.fileFor(node, hash);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmp, bytes);
    await fs.rename(tmp, file);
  }

  async get(node: NodeId, hash: string): Promise<Buffer | null> {
    try {
      return await fs.readFile(this.fileFor(node, hash));
    } catch {
      return null;
    }
  }

  async delete(node: NodeId, hash: string): Promise<void> {
    await fs.rm(this.fileFor(node, hash), { force: true });
  }

  async exists(node: NodeId, hash: string): Promise<boolean> {
    try {
      await fs.access(this.fileFor(node, hash));
      return true;
    } catch {
      return false;
    }
  }
}

class S3Driver implements StorageDriver {
  // Lazily created so local mode never loads AWS config.
  private clientPromise: Promise<import("@aws-sdk/client-s3").S3Client> | null =
    null;

  private async client() {
    if (!this.clientPromise) {
      this.clientPromise = (async () => {
        const { S3Client } = await import("@aws-sdk/client-s3");
        return new S3Client({
          region: config.s3.region,
          endpoint: config.s3.endpoint,
          forcePathStyle: Boolean(config.s3.endpoint),
          credentials:
            config.s3.accessKeyId && config.s3.secretAccessKey
              ? {
                  accessKeyId: config.s3.accessKeyId,
                  secretAccessKey: config.s3.secretAccessKey,
                }
              : undefined,
        });
      })();
    }
    return this.clientPromise;
  }

  private bucket(node: NodeId): string {
    const bucket = config.s3.buckets[node] || config.s3.bucket;
    if (!bucket) {
      throw new Error(
        `STORAGE_DRIVER=s3 but no bucket configured for ${node} ` +
          `(set S3_BUCKET, or S3_BUCKET_${node.slice(-1).toUpperCase()} per node)`,
      );
    }
    return bucket;
  }

  private key(node: NodeId, hash: string): string {
    // Per-node buckets keep chunks/<hash>; a single shared bucket namespaces
    // each node under its own prefix so replicas stay distinct objects.
    return config.s3.buckets[node]
      ? `chunks/${hash}`
      : `nodes/${node}/chunks/${hash}`;
  }

  async put(node: NodeId, hash: string, bytes: Buffer): Promise<void> {
    const { PutObjectCommand } = await import("@aws-sdk/client-s3");
    const client = await this.client();
    await client.send(
      new PutObjectCommand({
        Bucket: this.bucket(node),
        Key: this.key(node, hash),
        Body: bytes,
      }),
    );
  }

  async get(node: NodeId, hash: string): Promise<Buffer | null> {
    const { GetObjectCommand } = await import("@aws-sdk/client-s3");
    const client = await this.client();
    try {
      const res = await client.send(
        new GetObjectCommand({
          Bucket: this.bucket(node),
          Key: this.key(node, hash),
        }),
      );
      if (!res.Body) return null;
      return Buffer.from(await res.Body.transformToByteArray());
    } catch {
      return null;
    }
  }

  async delete(node: NodeId, hash: string): Promise<void> {
    const { DeleteObjectCommand } = await import("@aws-sdk/client-s3");
    const client = await this.client();
    await client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket(node),
        Key: this.key(node, hash),
      }),
    );
  }

  async exists(node: NodeId, hash: string): Promise<boolean> {
    const { HeadObjectCommand } = await import("@aws-sdk/client-s3");
    const client = await this.client();
    try {
      await client.send(
        new HeadObjectCommand({
          Bucket: this.bucket(node),
          Key: this.key(node, hash),
        }),
      );
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Vercel Blob driver: each node is a prefix in one private Blob store
 * (nodes/<node-id>/<hash>). Used automatically when a Blob store is
 * connected to the deployment, so chunk bytes are shared across serverless
 * instances and survive redeploys — local disk on Vercel does neither.
 */
class BlobDriver implements StorageDriver {
  private key(node: NodeId, hash: string): string {
    return `nodes/${node}/${hash}`;
  }

  async put(node: NodeId, hash: string, bytes: Buffer): Promise<void> {
    await blobPut(this.key(node, hash), bytes);
  }

  async get(node: NodeId, hash: string): Promise<Buffer | null> {
    return blobGet(this.key(node, hash));
  }

  async delete(node: NodeId, hash: string): Promise<void> {
    await blobDelete(this.key(node, hash));
  }

  async exists(node: NodeId, hash: string): Promise<boolean> {
    return blobExists(this.key(node, hash));
  }
}

let driver: StorageDriver | null = null;

export function storage(): StorageDriver {
  if (!driver) {
    driver =
      config.storageDriver === "s3"
        ? new S3Driver()
        : blobEnabled()
          ? new BlobDriver()
          : new LocalDriver();
  }
  return driver;
}

export function storageDriverName(): string {
  if (config.storageDriver === "s3") return "s3";
  return blobEnabled() ? "vercel-blob" : "local";
}
