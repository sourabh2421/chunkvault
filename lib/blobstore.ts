import { del, get, head, put } from "@vercel/blob";

/**
 * Private Vercel Blob backing store.
 *
 * Why this exists: on Vercel, each serverless instance has its own ephemeral
 * /tmp filesystem. Metadata or chunks written to local disk by one instance
 * are invisible to the next instance — an account created in one request can
 * "not exist" in the next, which looks like login silently bouncing back to
 * the login page. When BLOB_READ_WRITE_TOKEN is set (Vercel adds it when a
 * Blob store is connected to the project), metadata and chunk bytes live in
 * one shared private Blob store instead, so every instance sees the same
 * data and it survives redeploys.
 */

export function blobEnabled(): boolean {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

export async function blobPut(
  pathname: string,
  body: Buffer | string,
  contentType = "application/octet-stream",
): Promise<void> {
  await put(pathname, body, {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType,
  });
}

/** Consistent read: bypass CDN cache so a just-written value is visible. */
export async function blobGet(pathname: string): Promise<Buffer | null> {
  try {
    const result = await get(pathname, {
      access: "private",
      useCache: false,
    });
    if (!result || result.statusCode !== 200 || !result.stream) return null;
    return Buffer.from(await new Response(result.stream).arrayBuffer());
  } catch {
    return null;
  }
}

export async function blobDelete(pathname: string): Promise<void> {
  try {
    await del(pathname);
  } catch {
    // Already gone is fine — delete is idempotent here.
  }
}

export async function blobExists(pathname: string): Promise<boolean> {
  try {
    await head(pathname);
    return true;
  } catch {
    return false;
  }
}
