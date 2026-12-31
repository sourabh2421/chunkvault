"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

interface UserInfo {
  id: string;
  email: string;
  name: string;
  quotaBytes: number;
  usedBytes: number;
}

interface FileInfo {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  chunkCount: number;
  status: "UPLOADING" | "READY" | "FAILED";
  createdAt: string;
}

interface Health {
  driver: string;
  replicationFactor: number;
  nodes: { id: string; up: boolean; chunkCount: number; bytes: number }[];
  totalChunks: number;
  underReplicatedCount: number;
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export default function DashboardClient({
  initialUser,
}: {
  initialUser: UserInfo;
}) {
  const router = useRouter();
  const [user, setUser] = useState<UserInfo>(initialUser);
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [upload, setUpload] = useState<{
    name: string;
    percent: number;
    note: string;
  } | null>(null);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    const [meRes, filesRes, healthRes] = await Promise.all([
      fetch("/api/auth/me"),
      fetch("/api/files"),
      fetch("/api/health"),
    ]);
    if (meRes.status === 401) {
      router.push("/login");
      return;
    }
    if (meRes.ok) setUser((await meRes.json()).user);
    if (filesRes.ok) setFiles((await filesRes.json()).files);
    if (healthRes.ok) setHealth(await healthRes.json());
  }, [router]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function uploadFile(file: File) {
    setError(null);
    setNotice(null);
    setShareUrl(null);
    try {
      const cfg = await (await fetch("/api/config")).json();
      const chunkSize: number = cfg.chunkSize;
      const chunkCount =
        file.size === 0 ? 0 : Math.ceil(file.size / chunkSize);
      setUpload({ name: file.name, percent: 0, note: "Hashing chunks..." });

      const chunkHashes: string[] = [];
      for (let i = 0; i < chunkCount; i++) {
        const slice = file.slice(i * chunkSize, (i + 1) * chunkSize);
        chunkHashes.push(await sha256Hex(await slice.arrayBuffer()));
      }
      const fileHash = await sha256Hex(await file.arrayBuffer());

      const initRes = await fetch("/api/files/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: file.name,
          size: file.size,
          mimeType: file.type || "application/octet-stream",
          fileHash,
          chunkHashes,
        }),
      });
      const init = await initRes.json();
      if (!initRes.ok) throw new Error(init.error || "upload init failed");

      if (init.instantComplete) {
        setUpload(null);
        setNotice(
          `"${file.name}" was already fully stored (deduplication) — upload completed instantly, 0 chunks transferred.`,
        );
        await refresh();
        return;
      }

      const missing: number[] = init.missingChunks;
      const alreadyHave = chunkCount - missing.length;
      let doneBytes = alreadyHave * chunkSize;
      const note = init.resumed
        ? `Resuming: ${alreadyHave} of ${chunkCount} chunks were already stored.`
        : alreadyHave > 0
          ? `${alreadyHave} of ${chunkCount} chunks deduplicated.`
          : `Uploading ${chunkCount} chunk${chunkCount === 1 ? "" : "s"}...`;
      setUpload({
        name: file.name,
        percent: file.size ? Math.min(100, (doneBytes / file.size) * 100) : 100,
        note,
      });

      // Upload missing chunks with limited parallelism.
      const queue = [...missing];
      const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
        while (queue.length > 0) {
          const index = queue.shift()!;
          const slice = file.slice(index * chunkSize, (index + 1) * chunkSize);
          const res = await fetch(
            `/api/files/${init.uploadId}/chunks/${index}`,
            { method: "PUT", body: slice },
          );
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `chunk ${index} failed`);
          doneBytes += slice.size;
          setUpload({
            name: file.name,
            percent: file.size ? Math.min(100, (doneBytes / file.size) * 100) : 100,
            note,
          });
        }
      });
      await Promise.all(workers);

      const completeRes = await fetch(`/api/files/${init.uploadId}/complete`, {
        method: "POST",
      });
      const complete = await completeRes.json();
      if (!completeRes.ok) {
        throw new Error(
          complete.error ||
            `upload incomplete, missing chunks: ${complete.missingChunks?.join(", ")}`,
        );
      }
      setUpload(null);
      setNotice(`"${file.name}" stored and replicated.`);
      await refresh();
    } catch (err) {
      setUpload(null);
      setError(
        `${err instanceof Error ? err.message : "upload failed"} ` +
          "Re-select the same file to resume — stored chunks will be skipped.",
      );
      await refresh();
    }
  }

  async function deleteFile(id: string, name: string) {
    if (!window.confirm(`Delete "${name}"? Shared links will stop working.`)) return;
    const res = await fetch(`/api/files/${id}`, { method: "DELETE" });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data.error || "delete failed");
      return;
    }
    setNotice(`"${name}" deleted.`);
    await refresh();
  }

  async function shareFile(id: string) {
    const res = await fetch(`/api/files/${id}/share`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expiresInDays: 7 }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || "share failed");
      return;
    }
    setShareUrl(`${window.location.origin}${data.url}`);
    setNotice("Share link created — it expires in 7 days.");
  }

  async function toggleNode(nodeId: string, up: boolean) {
    await fetch(`/api/health/nodes/${nodeId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ up: !up }),
    });
    setNotice(
      up
        ? `${nodeId} taken down (simulated failure). Downloads should still work from replicas.`
        : `${nodeId} is back up.`,
    );
    await refresh();
  }

  async function runRepair() {
    const res = await fetch("/api/health/repair", { method: "POST" });
    const data = await res.json();
    setNotice(
      data.repairedCount > 0
        ? `Repair restored replication for ${data.repairedCount} chunk(s).`
        : "Repair ran — nothing was under-replicated (or no healthy node to copy to).",
    );
    await refresh();
  }

  async function runCleanup() {
    const res = await fetch("/api/health/cleanup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ maxAgeHours: 24 }),
    });
    const data = await res.json();
    setNotice(
      `Cleanup removed ${data.removedUploads} stale upload(s) and ${data.chunksRemoved} orphan chunk(s).`,
    );
    await refresh();
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/");
    router.refresh();
  }

  const quotaPercent = user.quotaBytes
    ? Math.min(100, (user.usedBytes / user.quotaBytes) * 100)
    : 0;

  return (
    <div className="stack">
      <div className="dashboard-head">
        <div>
          <h2 style={{ marginBottom: 4 }}>Your vault</h2>
          <div className="muted">
            {user.name} · {user.email}
          </div>
        </div>
        <button className="btn btn-ghost btn-small" onClick={logout}>
          Sign out
        </button>
      </div>

      {error && <div className="form-error">{error}</div>}
      {notice && (
        <div
          className="card"
          style={{ borderColor: "rgba(62,207,142,0.4)", padding: "14px 18px" }}
        >
          {notice}
          {shareUrl && (
            <div className="share-link">
              <input readOnly value={shareUrl} onFocus={(e) => e.target.select()} />
              <button
                className="btn btn-primary btn-small"
                onClick={() => navigator.clipboard?.writeText(shareUrl)}
              >
                Copy link
              </button>
            </div>
          )}
        </div>
      )}

      <section className="card">
        <h3>Storage</h3>
        <div className="muted">
          {formatBytes(user.usedBytes)} of {formatBytes(user.quotaBytes)} used
        </div>
        <div className="meter" aria-label="Storage used">
          <div style={{ width: `${quotaPercent}%` }} />
        </div>
      </section>

      <section
        className={`upload-box${dragging ? " dragging" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const file = e.dataTransfer.files?.[0];
          if (file) void uploadFile(file);
        }}
      >
        <h3>Upload a file</h3>
        <p className="muted">
          Drag and drop, or pick a file. It is split into chunks in your
          browser, deduplicated by hash, and replicated across storage nodes.
          Interrupted? Re-select the same file — stored chunks are skipped.
        </p>
        <input
          ref={fileInput}
          type="file"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void uploadFile(file);
            e.target.value = "";
          }}
        />
        <button
          className="btn btn-primary"
          onClick={() => fileInput.current?.click()}
          disabled={Boolean(upload)}
        >
          Choose file
        </button>
        {upload && (
          <div style={{ marginTop: 18, textAlign: "left" }}>
            <div>
              <strong>{upload.name}</strong>{" "}
              <span className="muted">
                {upload.percent.toFixed(0)}% — {upload.note}
              </span>
            </div>
            <div className="progress">
              <div style={{ width: `${upload.percent}%` }} />
            </div>
          </div>
        )}
      </section>

      <section>
        <h3 style={{ marginBottom: 12 }}>Files</h3>
        {files.length === 0 ? (
          <div className="card muted">
            No files yet. Upload your first file above — try uploading the
            same file twice to see deduplication make the second one instant.
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Size</th>
                  <th>Chunks</th>
                  <th>Status</th>
                  <th>Uploaded</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {files.map((f) => (
                  <tr key={f.id}>
                    <td className="file-name">{f.name}</td>
                    <td>{formatBytes(f.size)}</td>
                    <td>{f.chunkCount}</td>
                    <td>
                      <span
                        className={`pill pill-${f.status.toLowerCase()}`}
                      >
                        {f.status}
                      </span>
                    </td>
                    <td className="muted">
                      {new Date(f.createdAt).toLocaleDateString()}
                    </td>
                    <td>
                      <div className="row-actions">
                        {f.status === "READY" && (
                          <>
                            <a
                              className="btn btn-ghost btn-small"
                              href={`/api/files/${f.id}/download`}
                            >
                              Download
                            </a>
                            <button
                              className="btn btn-ghost btn-small"
                              onClick={() => shareFile(f.id)}
                            >
                              Share
                            </button>
                          </>
                        )}
                        <button
                          className="btn btn-danger btn-small"
                          onClick={() => deleteFile(f.id, f.name)}
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <h3>Storage health</h3>
        {health ? (
          <>
            <p className="muted">
              Driver: {health.driver} · Replication factor:{" "}
              {health.replicationFactor} · Total chunks: {health.totalChunks}{" "}
              · Under-replicated: {health.underReplicatedCount}
            </p>
            <div className="node-grid">
              {health.nodes.map((node) => (
                <div className="node-card" key={node.id}>
                  <div className="node-head">
                    <strong>
                      <span className={`dot ${node.up ? "dot-up" : "dot-down"}`} />
                      {node.id}
                    </strong>
                    <span className="muted small">{node.up ? "up" : "down"}</span>
                  </div>
                  <div className="muted small" style={{ margin: "8px 0 12px" }}>
                    {node.chunkCount} chunk copies · {formatBytes(node.bytes)}
                  </div>
                  <button
                    className="btn btn-ghost btn-small"
                    onClick={() => toggleNode(node.id, node.up)}
                  >
                    {node.up ? "Simulate failure" : "Bring back up"}
                  </button>
                </div>
              ))}
            </div>
            <div className="row-actions">
              <button className="btn btn-primary btn-small" onClick={runRepair}>
                Run repair
              </button>
              <button className="btn btn-ghost btn-small" onClick={runCleanup}>
                Clean stale uploads
              </button>
            </div>
            <p className="muted small" style={{ marginTop: 12 }}>
              Try it: take a node down, download a file (it serves from the
              surviving replica), then run repair to restore full replication.
            </p>
          </>
        ) : (
          <p className="muted">Loading node status...</p>
        )}
      </section>
    </div>
  );
}
