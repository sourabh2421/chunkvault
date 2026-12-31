"use client";

import Link from "next/link";
import { use, useEffect, useState } from "react";

interface ShareInfo {
  name: string;
  size: number;
  expiresAt: string;
  downloadCount: number;
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export default function SharePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = use(params);
  const [info, setInfo] = useState<ShareInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/share/${token}/info`)
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "share link unavailable");
        setInfo(data);
      })
      .catch((err) =>
        setError(err instanceof Error ? err.message : "share link unavailable"),
      );
  }, [token]);

  return (
    <div className="auth-wrap">
      <div className="card" style={{ textAlign: "center" }}>
        <span className="eyebrow">Shared via ChunkVault</span>
        {error ? (
          <>
            <h2 style={{ marginTop: 16 }}>Link unavailable</h2>
            <p className="muted">{error}. Ask the sender for a fresh link.</p>
          </>
        ) : info ? (
          <>
            <h2 style={{ marginTop: 16, overflowWrap: "anywhere" }}>{info.name}</h2>
            <p className="muted">
              {formatBytes(info.size)} · link expires{" "}
              {new Date(info.expiresAt).toLocaleDateString()} · downloaded{" "}
              {info.downloadCount} time{info.downloadCount === 1 ? "" : "s"}
            </p>
            <a
              className="btn btn-primary"
              href={`/api/share/${token}`}
              style={{ marginTop: 12 }}
            >
              Download file
            </a>
          </>
        ) : (
          <p className="muted" style={{ marginTop: 16 }}>
            Loading shared file...
          </p>
        )}
        <p className="muted small" style={{ marginTop: 20 }}>
          Stored as replicated chunks across storage nodes.{" "}
          <Link href="/register" style={{ color: "var(--accent-2)" }}>
            Create your own vault
          </Link>
        </p>
      </div>
    </div>
  );
}
