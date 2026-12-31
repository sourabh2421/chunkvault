# ChunkVault — Learn It & Interview Q&A

You asked to build first and learn after. This file is the learning map:
every answer points at the real file/function in this repo, so you can open
the code and verify each claim. Read it with the code side by side.

**The one-sentence pitch:** "I built a distributed file storage system:
files are split into content-addressed chunks, deduplicated by hash, placed
on storage nodes by consistent hashing, replicated twice, resumable on
upload, hash-verified on download, and automatically repaired when a node
fails."

**The honest framing (important):** never say "I built S3" or "files are on
multiple servers" for the local version. Say: "the distributed logic —
chunking, placement, replication, repair — is mine; locally the nodes are
directories simulating servers, and the same code points each node at a
real S3-compatible bucket via env vars." Interviewers respect that sentence
and punish the inflated one.

---

## Q1. Why chunk files at all? Why not store the whole file?

Four reasons, all visible in this code:
1. **Resume** — if upload dies at 90%, only missing chunks re-upload
   (`initUpload` in `lib/service.ts` returns `missingChunks`).
2. **Dedup at chunk granularity** — two files sharing 90% content share 90%
   of chunks; whole-file dedup would miss that.
3. **Parallelism + bounded memory** — chunks upload 3-at-a-time from the
   dashboard (`uploadFile` in `app/dashboard/DashboardClient.tsx`); neither
   side needs the whole file in one request.
4. **Repair granularity** — a lost replica is re-copied per chunk, not per
   file (`repair` in `lib/service.ts`).

Trade-off: chunk size. Smaller chunks = better dedup/resume, more metadata
and requests. 1 MB here (`CHUNK_SIZE_BYTES`, `lib/config.ts`); S3 multipart
uses 5 MB+ parts, IPFS uses 256 KB blocks. Same idea, different tuning.

## Q2. What is content addressing, and why name chunks by hash?

A chunk's name is `SHA-256(its bytes)` (`sha256Hex` in `lib/ring.ts`,
browser side in `DashboardClient.tsx`). That one decision gives:
- **Dedup for free** — same content ⇒ same name ⇒ already stored
  (`isPresent` in `lib/service.ts`).
- **Integrity for free** — on upload the server rejects bytes whose hash
  doesn't match the declared name (`putChunk`); on download every chunk is
  re-hashed and a corrupt replica is skipped (`readFileBytes`).
- **Idempotency** — re-uploading a chunk writes the same name with the same
  bytes; harmless by construction.

## Q3. How does consistent hashing placement work here?

`placeChunk` in `lib/ring.ts`: each node owns 128 points ("virtual nodes")
on a SHA-256 ring. Hash the chunk name, walk clockwise, take the first 2
distinct healthy nodes. Virtual nodes smooth the distribution (one point
per node would give very uneven loads).

Why not `hash % 3`? Because adding/removing a node changes the modulus and
remaps almost every chunk. On a ring, a node joining/leaving only remaps
keys near its points — roughly `1/N` of the data. That's the interview
answer; the follow-up ("what if a node is down at upload time?") is:
placement only considers healthy nodes (`healthyNodes` in
`lib/service.ts`), and repair tops replication back up later.

## Q4. Replication factor 2 — why, and what does it buy?

Every chunk lives on 2 distinct nodes (`REPLICATION_FACTOR`,
`lib/config.ts`). It buys: **any single node failure loses zero files** —
download falls back to the surviving replica (proven by the E2E test:
kill a node, download still byte-identical). Cost: 2× storage. Factor 3
(the S3/GFS style) survives 2 failures at 3× cost. Erasure coding is the
cheaper alternative at scale (e.g. 10+4 Reed-Solomon ≈ 1.4× overhead) —
name it as the "what I'd do next", don't claim you built it.

## Q5. How do dedup and refcounting interact with delete?

`Chunk.refCount` (`lib/db.ts`) counts READY files referencing the chunk.
Uploading a duplicate file increments refCounts without transferring bytes
(instant-complete path in `initUpload`). Delete decrements; only at zero —
and only if no in-progress upload references it — are replicas physically
removed (`deleteFile` + `collectOrphanChunks` in `lib/service.ts`).
Without refcounts, deleting one copy of a duplicated file would corrupt
the other. The E2E test checks exactly this.

Quota note: quota charges **logical** bytes (file sizes), not physical
chunk bytes, so dedup doesn't let a user store unlimited distinct files —
but also doesn't reward them for duplicates. Real products differ; be
ready to defend either choice.

## Q6. Metadata vs bytes — why separate them?

Metadata (`lib/db.ts`): users, files as ordered chunk-hash lists, chunk
locations + refCounts, shares, node state. Bytes (`lib/storage.ts`):
anonymous hash-named blobs on nodes. Separation means: listing files never
touches storage nodes; nodes can be added/replaced without schema changes;
the metadata store is small and queryable while bytes are large and dumb.
This is exactly the DynamoDB (metadata) + S3 (bytes) split from the reel —
except here both layers are behind interfaces you own. README has the
DynamoDB single-table design (PK/SK per entity) this maps to.

## Q7. Server-mediated chunks vs presigned URLs — trade-off?

Here chunks pass through the Next.js API (`PUT /api/files/:id/chunks/:index`).
Pros: works identically on the local driver, server verifies hashes before
storing, one auth path. Cons: server bandwidth/CPU scales with file
traffic; the API tier becomes the bottleneck.

Production S3 design: API returns **presigned URLs**, browser uploads
directly to the bucket, API only coordinates metadata. Server bandwidth
→ ~zero. Costs: hash verification moves to after-the-fact checks, CORS and
expiry handling on URLs, and it only works with a real object store (no
local-directory mode). If asked "how would you scale uploads?", presigned
URLs + multipart is the answer.

## Q8. Walk me through a node failure.

1. Node marked down (`POST /api/health/nodes/:node`, login-gated —
   `setNodeState`). Its chunks still exist on disk/bucket but are treated
   as unreachable.
2. Downloads skip it: `liveLocations` filters to up nodes, hash-verify,
   fall back (`readFileBytes`). Users see nothing.
3. Health report shows under-replicated chunks (`healthReport`).
4. Repair copies each under-replicated chunk from a verified live replica
   to healthy nodes, ring-preference first, until factor 2 is restored
   (`repair`). If the dead node returns later, its old copies simply make
   some chunks over-replicated — harmless.
5. What if 2 nodes die before repair? Chunks whose both replicas are down
   are unavailable (503 on download) until a node returns or repair runs
   with a surviving source. That's the honest limit of factor 2.

## Q9. How does resume work? What makes it safe?

The upload record is the file record in `UPLOADING` state. Re-init with
the same owner + file hash + size reuses it (`initUpload`), and init
always returns only missing chunk indexes — so resume is just "init
again, upload what's missing". Safety comes from idempotency: chunk PUTs
are content-addressed and hash-verified, so re-sending a chunk can never
corrupt state. Stale `UPLOADING` records are garbage-collected by
`cleanup` (24 h) along with orphan chunks.

## Q10. Share-link security?

Token = 32 random bytes, base64url (`createShare`) — unguessable, not
sequential, not derived from the file id. Expiry checked on every resolve
(`resolveShare`, 410 when expired), download count tracked, deleting the
file kills its shares. Limits to admit: anyone with the link has access
(no password/per-user ACL), links can't be individually revoked in the UI
yet, and tokens travel in URLs (logs/history). Next steps: hashed tokens
at rest, revocation list, optional password.

## Q11. Auth choices?

Passwords: scrypt with per-user salt, timing-safe compare
(`lib/auth.ts`). Sessions: HMAC-signed, httpOnly, SameSite=Lax cookie —
signed, not encrypted; payload is just user id + expiry. Login error is
identical for unknown email vs wrong password (no account enumeration).
Admit: no rate limiting, no email verification, no MFA — name them before
the interviewer does.

## Q12. How would this scale to real S3 + DynamoDB?

Already structured for it:
- `STORAGE_DRIVER=s3` swaps directories for buckets (`S3Driver` in
  `lib/storage.ts`), one bucket per node, R2 or AWS. (Untested without
  credentials — say so.)
- `lib/db.ts` is the only metadata module; reimplement `withDb`/`readDb`
  over DynamoDB using the README table design. Conditional writes replace
  the in-process queue; refCount updates become atomic `ADD` operations.
- Then: presigned URLs (Q7), a background repair worker instead of a
  button (queue + cron), CDN in front of downloads, multipart for very
  large files.

## Q13. What breaks first at scale?

In order: (1) the JSON metadata file — single process, whole-file rewrite
per mutation; (2) server-mediated chunk bandwidth; (3) in-memory download
assembly (bounded by quota here); (4) whole-file hashing in the browser;
(5) repair/health scans are O(all chunks) with no pagination. Each has a
named fix in Q12. Knowing your own bottlenecks in order is a senior signal.

## Q14. Why is a file READY only after "complete"?

Because chunk presence in metadata isn't proof: `tryComplete` physically
checks every chunk has a readable live replica before marking READY,
charging quota and bumping refCounts. Partial uploads are never
downloadable or shareable. States: `UPLOADING -> READY | FAILED`
(`FileStatus` in `lib/db.ts`).

## Q15. Testing?

`scripts/e2e-test.mjs` — 31 checks against the running server covering the
whole story: hash rejection, replication, byte-identical download, dedup,
share expiry, node-kill download, repair, resume, refcount-safe delete,
quota freeing. Run it before any demo; if it's green, the demo works.

---

## 30-minute learning route

1. `lib/service.ts` top to bottom — the whole system is in this file.
2. `lib/ring.ts` (60 lines) — placement.
3. `lib/storage.ts` — driver interface; notice how small it is.
4. `lib/db.ts` — record shapes; compare with README's DynamoDB table.
5. Run the E2E test, then break things by hand: kill a node mid-demo,
   corrupt a chunk file under `.data/nodes/`, download, watch fallback.
