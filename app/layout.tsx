import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "ChunkVault — Distributed File Storage",
  description:
    "Files split into content-addressed chunks, deduplicated, replicated across storage nodes, and repaired automatically when a node fails.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <Link href="/" className="brand">
            Chunk<span>Vault</span>
          </Link>
          <nav className="topnav">
            <Link href="/dashboard">Dashboard</Link>
            <Link href="/login" className="btn btn-ghost btn-small">
              Sign in
            </Link>
            <Link href="/register" className="btn btn-primary btn-small">
              Create account
            </Link>
          </nav>
        </header>
        <main className="page">{children}</main>
        <footer className="footer">
          ChunkVault — chunking, deduplication, consistent-hash placement,
          replication and repair, built from scratch.
        </footer>
      </body>
    </html>
  );
}
