import path from "node:path";

/**
 * Central configuration. Everything has a local default so the system runs
 * with zero setup; cloud behaviour is switched on purely via env vars.
 */

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const NODE_IDS = ["node-a", "node-b", "node-c"] as const;
export type NodeId = (typeof NODE_IDS)[number];

export const config = {
  /** Directory holding db.json and local node data. */
  dataDir: path.resolve(process.cwd(), process.env.DATA_DIR || ".data"),
  /** Bytes per chunk. Browser slices files at this size. */
  chunkSize: intEnv("CHUNK_SIZE_BYTES", 1024 * 1024),
  /** Logical bytes a user may store (sum of READY file sizes). */
  quotaBytes: intEnv("QUOTA_BYTES", 100 * 1024 * 1024),
  /** Copies of every chunk kept on distinct nodes. */
  replicationFactor: Math.min(intEnv("REPLICATION_FACTOR", 2), NODE_IDS.length),
  sessionSecret:
    process.env.SESSION_SECRET || "chunkvault-dev-secret-change-me",
  storageDriver: (process.env.STORAGE_DRIVER || "local").toLowerCase(),
  s3: {
    endpoint: process.env.S3_ENDPOINT || undefined,
    region: process.env.S3_REGION || "auto",
    accessKeyId: process.env.S3_ACCESS_KEY_ID || undefined,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || undefined,
    /** Single-bucket mode: nodes become prefixes nodes/<node-id>/ inside it. */
    bucket: process.env.S3_BUCKET || "",
    buckets: {
      "node-a": process.env.S3_BUCKET_A || "",
      "node-b": process.env.S3_BUCKET_B || "",
      "node-c": process.env.S3_BUCKET_C || "",
    } as Record<NodeId, string>,
  },
};
