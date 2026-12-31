import Link from "next/link";

const steps = [
  {
    step: "Step 1 — Chunk",
    title: "Files are split, then hashed",
    body: "Your browser slices a file into 1 MB chunks and computes a SHA-256 hash for every chunk. The hash becomes the chunk's name — content addressing. Identical content always has the same name, which gives deduplication and integrity checks for free.",
  },
  {
    step: "Step 2 — Place",
    title: "Consistent hashing picks the nodes",
    body: "A hash ring with virtual nodes decides which storage nodes hold each chunk. Every chunk is replicated to 2 distinct nodes, so no single node failure can lose your file.",
  },
  {
    step: "Step 3 — Resume",
    title: "Uploads survive interruptions",
    body: "The server tracks which chunks it already has. Re-select the same file after a network drop and only the missing chunks upload. If every chunk already exists, the upload completes instantly.",
  },
  {
    step: "Step 4 — Repair",
    title: "Node failure is a non-event",
    body: "Downloads verify every chunk's hash and fall back to the next replica automatically. A repair pass copies under-replicated chunks back up to full redundancy.",
  },
];

export default function LandingPage() {
  return (
    <>
      <section className="hero">
        <span className="eyebrow">Distributed file storage</span>
        <h1>
          Your files, split into chunks. <span className="accent">Stored everywhere.</span> Lost nowhere.
        </h1>
        <p className="lede">
          ChunkVault is a distributed file storage system built from scratch:
          content-addressed chunks, deduplication, consistent-hash placement,
          replication across storage nodes, resumable uploads, expiring share
          links, and automatic repair when a node goes down.
        </p>
        <div className="hero-actions">
          <Link href="/register" className="btn btn-primary">
            Create a free account
          </Link>
          <Link href="/login" className="btn btn-ghost">
            Sign in
          </Link>
        </div>
      </section>

      <section className="grid" aria-label="How it works">
        {steps.map((s) => (
          <article className="card" key={s.step}>
            <div className="step">{s.step}</div>
            <h3>{s.title}</h3>
            <p>{s.body}</p>
          </article>
        ))}
      </section>

      <section className="section">
        <h2>Metadata is separate from bytes</h2>
        <p>
          A metadata store records which chunks make up a file and which nodes
          hold them — the same split real systems use between a metadata
          database (DynamoDB in the classic design) and object storage (S3).
          ChunkVault runs fully locally with simulated storage nodes by
          default, and the same code can point each node at a real
          S3-compatible bucket (AWS S3 or Cloudflare R2) through environment
          variables.
        </p>
        <div className="hero-actions">
          <Link href="/register" className="btn btn-primary">
            Try it — upload a file
          </Link>
        </div>
      </section>
    </>
  );
}
