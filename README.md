# ChunkVault — Distributed File Storage System

**Live demo:** https://chunkvault-six.vercel.app (metadata + chunk bytes persist
in a private Vercel Blob store connected to the deployment; locally everything
runs on disk with zero setup, and the S3/R2 driver is env-switchable)

A distributed file storage system built from scratch with Next.js + TypeScript:
files are split into content-addressed chunks, deduplicated by hash, placed on
storage nodes by consistent hashing, replicated, and automatically repaired
when a node fails. Uploads are resumable, downloads verify every chunk, and
files can be shared with expiring links.

This is the honest version of the classic "build your own S3 + DynamoDB"
project idea: instead of only uploading to a managed bucket (which is a
file-upload app, not a distributed system), ChunkVault implements the
distributed-systems parts itself — chunking, placement, replication, dedup,
refcounting, failure handling and repair — and treats object storage as a
replaceable driver underneath.

## Architecture

```
Browser (Next.js UI)
  │  1. Slice file into 1 MB chunks, SHA-256 each chunk + whole file
  │  2. POST /api/files/init  { name, size, fileHash, chunkHashes[] }
  ▼
Next.js API (metadata service) ─────────────► Metadata store (.data/db.json)
  │  quota check · dedup check · resume check     users · files · chunks
  │  returns only the MISSING chunk indexes        shares · node state
  │  3. PUT /api/files/:id/chunks/:index  (raw bytes, hash-verified)
  ▼
Placement: consistent-hash ring (128 virtual nodes per node)
  │  chunk hash -> first 2 distinct healthy nodes
  ▼
Storage nodes (replication factor 2)
  ├─ node-a   .data/nodes/node-a/<chunk-hash>     (or S3 bucket A)
  ├─ node-b   .data/nodes/node-b/<chunk-hash>     (or S3 bucket B)
  └─ node-c   .data/nodes/node-c/<chunk-hash>     (or S3 bucket C)

Download: metadata gives ordered chunk list -> fetch each chunk from any
live replica, verify its hash, fall back to the next replica on failure,
reassemble in order.
Repair:   scan for chunks with < 2 live replicas -> copy from a verified
          replica to a healthy node until redundancy is restored.
```

The key split: **metadata** (where things are) is separate from **bytes**
(the chunks themselves). The metadata store never holds file content, and
storage nodes know nothing about files or users — only chunk hashes.

## How it works, step by step

1. **Register / login** — email + password (scrypt-hashed), signed
   httpOnly session cookie. Dashboard and all operator controls are behind
   login; the public landing page has no admin/demo controls.
2. **Init upload** — the browser hashes every chunk and sends the hash list.
   The server checks quota (100 MB/user by default), finds which chunks it
   already stores (dedup), and returns only the missing indexes. If nothing
   is missing, the upload completes instantly with zero bytes transferred.
   Re-selecting the same file after an interruption resumes the same upload.
3. **Upload chunks** — each chunk is PUT as raw bytes. The server verifies
   `SHA-256(bytes) == declared hash` before storing, places it via the
   consistent-hash ring, and writes it to 2 distinct healthy nodes.
   Re-uploading a stored chunk is idempotent.
4. **Complete** — the server verifies every chunk has at least one readable
   live replica, marks the file `READY`, increments chunk refCounts and
   charges quota. File states: `UPLOADING -> READY` (or `FAILED`).
5. **Download** — chunks are fetched in order from any live replica, each
   hash-verified on read; a missing/corrupt replica falls through to the
   next. Download keeps working with one node down.
6. **Share** — creates a random 32-byte token link with expiry (default
   7 days). Anyone with the link can download until it expires; download
   count is tracked. Expired/invalid tokens are rejected.
7. **Delete** — decrements chunk refCounts; chunks reaching zero references
   are physically deleted from every node and quota is freed. Deleting one
   of two identical files keeps the shared chunks.
8. **Health / repair / cleanup** — authenticated panel + API: node up/down
   state (toggle to simulate failure), per-chunk live replica counts,
   under-replicated list, one-click repair, and cleanup of incomplete
   uploads older than 24 hours plus orphan chunks.

## Run it locally

Requirements: Node.js 20+ (developed on Node 24). No accounts, no cloud,
no cost — everything runs locally by default.

```bash
npm install
npm run dev          # http://localhost:3000
```

or production mode:

```bash
npm run build
npm start
```

Then open the site, create an account, and upload a file. Good demo flow:
upload a file twice (second is instant — dedup), share it, take a node down
in the health panel, download anyway, run repair.

### Tests

```bash
npm run build && npm start                 # terminal 1
BASE_URL=http://localhost:3000 npm run test:e2e   # terminal 2
```

The E2E script (`scripts/e2e-test.mjs`, 31 checks) verifies against the
running server: register, multi-chunk upload with hash rejection of bad
chunks, byte-identical download, dedup instant-complete, share link +
expired/invalid token rejection, download during node failure, repair
restoring replication, resume, and delete freeing chunks and quota.

## Configuration

All optional; defaults run fully locally. Copy `.env.example` to
`.env.local` to change them.

| Variable | Default | Meaning |
|---|---|---|
| `SESSION_SECRET` | dev fallback | Signs session cookies. Set a long random value in production. |
| `CHUNK_SIZE_BYTES` | `1048576` (1 MB) | Chunk size the browser slices at. |
| `QUOTA_BYTES` | `104857600` (100 MB) | Per-user logical storage quota. |
| `REPLICATION_FACTOR` | `2` | Copies of every chunk, on distinct nodes. |
| `DATA_DIR` | `.data` | Metadata file + local node directories. |
| `STORAGE_DRIVER` | `local` | `local` or `s3`. |
| `S3_ENDPOINT` | — | S3-compatible endpoint (e.g. Cloudflare R2). Omit for AWS S3. |
| `S3_REGION` | `auto` | Region (`auto` for R2, e.g. `ap-south-1` for AWS). |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | — | Credentials, env only. Never commit. |
| `S3_BUCKET_A` / `_B` / `_C` | — | One bucket per storage node. |

## Going to real cloud: S3/R2 + DynamoDB mapping

**Storage (S3 / Cloudflare R2).** Set `STORAGE_DRIVER=s3` and the `S3_*`
variables; each node maps to one bucket and chunks are stored as
`chunks/<sha256>` objects via `@aws-sdk/client-s3`. R2 is S3-compatible, so
the same driver works for both (set `S3_ENDPOINT` to your R2 endpoint and
`S3_REGION=auto`). Placement, dedup, replication and repair logic are
unchanged — only the driver swaps. *Honest status: the S3 driver
typechecks and builds, but was not tested against a live bucket because no
credentials were available during development.*

**Metadata (DynamoDB).** The metadata layer is isolated in `lib/db.ts`
behind `withDb`/`readDb` with fixed record shapes, so it can be swapped
without touching routes or service logic. The natural DynamoDB single-table
design for these access patterns:

| Entity | PK | SK | Notes |
|---|---|---|---|
| User | `USER#<email>` | `PROFILE` | login lookup by email |
| File | `USER#<userId>` | `FILE#<fileId>` | list a user's files = one Query |
| Chunk | `CHUNK#<hash>` | `META` | locations, refCount, size |
| Share | `SHARE#<token>` | `META` | resolve token in one GetItem; TTL attribute = expiry |
| Node state | `NODE#<nodeId>` | `STATE` | up/down flag |

MongoDB maps just as directly: one collection per entity (`users`, `files`,
`chunks`, `shares`), indexes on `users.email`, `files.ownerId`,
`chunks.hash` (unique) and `shares.token` (unique).

## Project structure

```
app/
  page.tsx                 landing page (public, no operator controls)
  login/ register/         auth pages
  dashboard/               upload, files, storage meter, health panel
  share/[token]/           public share download page
  api/                     auth, config, files, share, health routes
lib/
  config.ts                env config + node list
  db.ts                    metadata store (JSON default, swappable)
  auth.ts                  scrypt passwords, signed session cookie
  ring.ts                  consistent hashing with virtual nodes
  storage.ts               local + S3-compatible storage drivers
  service.ts               upload/dedup/replication/repair/share logic
scripts/e2e-test.mjs       end-to-end integration test (31 checks)
LEARN.md                   interview Q&A based on this codebase
```

## Honest limits

- **Local nodes simulate servers.** By default the three nodes are
  directories on one machine. The placement/replication/repair logic is
  real; the physical separation is not. The S3 driver makes each node a
  real bucket, but is untested without credentials (see above).
- **Metadata is a JSON file by default** (atomic writes + in-process write
  queue). Correct for a single server process; a multi-instance deployment
  needs the DynamoDB/MongoDB swap described above.
- **Chunks pass through the API server** (server-mediated upload), not
  presigned URLs direct-to-storage. Simpler and works identically on the
  local driver; presigned URLs are the production optimisation — see
  `LEARN.md` for the trade-off.
- **Download assembles the file in memory** (bounded by quota) after
  verifying every chunk, so failures return a clean error instead of a
  truncated file. The route sets `Content-Length`, though Next.js's Node
  adapter strips that header on route-handler responses and uses chunked
  transfer encoding instead (verified in Next 15.5 source and by test).
- **Whole-file hashing in the browser** loads the file into memory once;
  fine at the 100 MB quota scale, not for multi-GB files.
- No virus scanning, no per-chunk encryption, no multi-region anything.
  It is a learning-grade distributed system, not a product.
