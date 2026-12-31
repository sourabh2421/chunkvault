/**
 * ChunkVault end-to-end integration test.
 *
 * Usage:
 *   npm run build && npm start        (in one terminal)
 *   BASE_URL=http://localhost:3000 npm run test:e2e
 *
 * Verifies the full distributed-storage story against a running server:
 * register -> chunked upload -> complete -> list -> byte-identical download
 * -> dedup instant-complete -> share link -> node failure download ->
 * repair -> resume -> delete frees chunks -> expired share rejected.
 */
import { createHash, randomBytes } from "node:crypto";

const BASE = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");

let passed = 0;
let failed = 0;
function check(name, condition, detail = "") {
  if (condition) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

// Minimal cookie jar for the session cookie.
let cookie = "";
async function api(path, options = {}, { auth = true } = {}) {
  const headers = { ...(options.headers || {}) };
  if (auth && cookie) headers.Cookie = cookie;
  const res = await fetch(`${BASE}${path}`, { ...options, headers });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie && auth) cookie = setCookie.split(";")[0];
  return res;
}
async function apiJson(path, options, opts) {
  const res = await api(path, options, opts);
  const data = await res.json().catch(() => ({}));
  return { res, data };
}

async function uploadContent(name, content, chunkSize) {
  const chunkHashes = [];
  for (let i = 0; i < content.length; i += chunkSize) {
    chunkHashes.push(sha256(content.subarray(i, i + chunkSize)));
  }
  const init = await apiJson("/api/files/init", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name,
      size: content.length,
      mimeType: "application/octet-stream",
      fileHash: sha256(content),
      chunkHashes,
    }),
  });
  return { ...init, chunkHashes };
}

async function putChunk(uploadId, index, content, chunkSize) {
  const slice = content.subarray(index * chunkSize, (index + 1) * chunkSize);
  return apiJson(`/api/files/${uploadId}/chunks/${index}`, {
    method: "PUT",
    body: slice,
  });
}

async function downloadAndCompare(path, expected, opts) {
  const res = await api(path, {}, opts);
  if (!res.ok) return { ok: false, status: res.status };
  const buf = Buffer.from(await res.arrayBuffer());
  return {
    ok: buf.length === expected.length && sha256(buf) === sha256(expected),
    status: res.status,
    headers: res.headers,
  };
}

async function main() {
  console.log(`ChunkVault E2E against ${BASE}\n`);

  const cfg = await apiJson("/api/config", {}, { auth: false });
  check("config endpoint responds", cfg.res.ok && cfg.data.chunkSize > 0);
  const chunkSize = cfg.data.chunkSize;

  // --- auth ---
  const email = `e2e-${Date.now()}-${randomBytes(3).toString("hex")}@example.com`;
  const reg = await apiJson("/api/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "E2E Tester", email, password: "test-password-123" }),
  });
  check("register creates account + session", reg.res.status === 201 && Boolean(cookie));

  const me = await apiJson("/api/auth/me");
  check("me returns the signed-in user", me.res.ok && me.data.user.email === email);

  // --- multi-chunk upload ---
  const content = Buffer.alloc(chunkSize * 2 + 12345);
  for (let i = 0; i < content.length; i++) content[i] = (i * 31 + 7) % 251;
  const chunkCount = Math.ceil(content.length / chunkSize);

  const init = await uploadContent("e2e-main.bin", content, chunkSize);
  check(
    "init returns all chunks missing for a new file",
    init.res.ok && init.data.missingChunks.length === chunkCount,
    JSON.stringify(init.data),
  );
  const uploadId = init.data.uploadId;

  // Wrong bytes for a chunk must be rejected by hash verification.
  const bad = await apiJson(`/api/files/${uploadId}/chunks/0`, {
    method: "PUT",
    body: Buffer.alloc(chunkSize, 99),
  });
  check("chunk with wrong hash is rejected", bad.res.status === 400);

  let allChunksOk = true;
  for (const index of init.data.missingChunks) {
    const put = await putChunk(uploadId, index, content, chunkSize);
    if (!put.res.ok || put.data.locations.length < 2) allChunksOk = false;
  }
  check("every chunk stored on 2 replica nodes", allChunksOk);

  // Idempotent re-PUT of an already-stored chunk.
  const reput = await putChunk(uploadId, 0, content, chunkSize);
  check("re-uploading a stored chunk is idempotent", reput.res.ok);

  const complete = await apiJson(`/api/files/${uploadId}/complete`, { method: "POST" });
  check(
    "complete marks file READY",
    complete.res.ok && complete.data.file.status === "READY",
  );

  const list = await apiJson("/api/files");
  check(
    "file appears in list as READY",
    list.data.files?.some((f) => f.id === uploadId && f.status === "READY"),
  );

  const dl = await downloadAndCompare(`/api/files/${uploadId}/download`, content);
  check("download is byte-identical (hash match)", dl.ok);
  // Note: the route sets Content-Length, but Next's Node adapter strips it
  // on route-handler responses (FORBIDDEN_HEADERS in next/dist/server/
  // send-response.js) and uses chunked transfer encoding instead. The body
  // length itself is verified byte-identical above.
  check(
    "download has Content-Disposition + type",
    (dl.headers?.get("content-disposition") || "").includes("e2e-main.bin") &&
      dl.headers?.get("content-type") === "application/octet-stream",
    `disposition=${dl.headers?.get("content-disposition")} type=${dl.headers?.get("content-type")}`,
  );

  // --- dedup ---
  const dedup = await uploadContent("e2e-copy.bin", content, chunkSize);
  check(
    "second upload of same content needs 0 chunks (dedup)",
    dedup.res.ok && dedup.data.missingChunks.length === 0,
  );
  check(
    "dedup upload instant-completes",
    dedup.data.instantComplete === true && dedup.data.file.status === "READY",
  );
  const copyId = dedup.data.uploadId;

  // --- sharing ---
  const share = await apiJson(`/api/files/${uploadId}/share`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expiresInDays: 7 }),
  });
  check("share link created", share.res.status === 201 && Boolean(share.data.token));
  const sharedDl = await downloadAndCompare(
    `/api/share/${share.data.token}`,
    content,
    { auth: false },
  );
  check("share link downloads without login, byte-identical", sharedDl.ok);

  const expired = await apiJson(`/api/files/${uploadId}/share`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expiresInSeconds: -10 }),
  });
  const expiredDl = await api(`/api/share/${expired.data.token}`, {}, { auth: false });
  check("expired share link is rejected", expiredDl.status === 410);

  const bogusDl = await api(`/api/share/not-a-real-token`, {}, { auth: false });
  check("invalid share token is rejected", bogusDl.status === 404);

  // --- node failure + repair ---
  const health1 = await apiJson("/api/health");
  check(
    "health shows 3 nodes up, fully replicated",
    health1.data.nodes?.length === 3 &&
      health1.data.nodes.every((n) => n.up) &&
      health1.data.underReplicatedCount === 0,
    JSON.stringify(health1.data.nodes),
  );
  const victim = health1.data.nodes.find((n) => n.chunkCount > 0)?.id;
  check("found a node holding chunks to kill", Boolean(victim));

  await apiJson(`/api/health/nodes/${victim}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ up: false }),
  });
  const dlDown = await downloadAndCompare(`/api/files/${uploadId}/download`, content);
  check(`download still works with ${victim} down`, dlDown.ok);

  const health2 = await apiJson("/api/health");
  check(
    "chunks on the dead node report under-replicated",
    health2.data.underReplicatedCount > 0,
  );

  const repair = await apiJson("/api/health/repair", { method: "POST" });
  check("repair restores replication", repair.data.repairedCount > 0, JSON.stringify(repair.data));

  const health3 = await apiJson("/api/health");
  check(
    "after repair nothing is under-replicated",
    health3.data.underReplicatedCount === 0,
    JSON.stringify(health3.data.underReplicated),
  );
  const dlAfterRepair = await downloadAndCompare(`/api/files/${uploadId}/download`, content);
  check("download still byte-identical after repair", dlAfterRepair.ok);

  await apiJson(`/api/health/nodes/${victim}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ up: true }),
  });

  // --- resume ---
  const resumeContent = Buffer.alloc(chunkSize + 5000, 42);
  const rInit = await uploadContent("e2e-resume.bin", resumeContent, chunkSize);
  const rId = rInit.data.uploadId;
  await putChunk(rId, 0, resumeContent, chunkSize);
  const rInit2 = await uploadContent("e2e-resume.bin", resumeContent, chunkSize);
  check(
    "re-init of same file resumes (only missing chunk reported)",
    rInit2.data.uploadId === rId &&
      rInit2.data.resumed === true &&
      JSON.stringify(rInit2.data.missingChunks) === JSON.stringify([1]),
    JSON.stringify(rInit2.data),
  );
  await putChunk(rId, 1, resumeContent, chunkSize);
  const rComplete = await apiJson(`/api/files/${rId}/complete`, { method: "POST" });
  check("resumed upload completes", rComplete.res.ok && rComplete.data.file.status === "READY");
  const rDl = await downloadAndCompare(`/api/files/${rId}/download`, resumeContent);
  check("resumed file downloads byte-identical", rDl.ok);

  // --- delete frees chunks + quota ---
  const before = await apiJson("/api/auth/me");
  await apiJson(`/api/files/${copyId}`, { method: "DELETE" });
  const healthMid = await apiJson("/api/health");
  check(
    "deleting the dedup copy keeps shared chunks (refCount)",
    healthMid.data.totalChunks >= chunkCount,
  );
  await apiJson(`/api/files/${uploadId}`, { method: "DELETE" });
  await apiJson(`/api/files/${rId}`, { method: "DELETE" });
  const healthEnd = await apiJson("/api/health");
  const myChunksLeft = (healthEnd.data.chunks || []).filter((c) =>
    init.chunkHashes.includes(c.hash),
  );
  check(
    "deleting all references physically frees chunks",
    myChunksLeft.length === 0,
    JSON.stringify(myChunksLeft),
  );
  const after = await apiJson("/api/auth/me");
  check(
    "quota freed after delete",
    after.data.user.usedBytes === 0 && before.data.user.usedBytes > 0,
    `before=${before.data.user.usedBytes} after=${after.data.user.usedBytes}`,
  );

  // --- cleanup endpoint ---
  const cleanup = await apiJson("/api/health/cleanup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ maxAgeHours: 24 }),
  });
  check("cleanup endpoint responds", cleanup.res.ok);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("E2E crashed:", err);
  process.exit(1);
});
