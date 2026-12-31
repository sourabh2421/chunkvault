import { withAuth } from "@/lib/api";
import { error, json } from "@/lib/http";
import { initUpload } from "@/lib/service";

export async function POST(req: Request) {
  return withAuth(async (user) => {
    const body = await req.json().catch(() => null);
    if (!body) return error("JSON body required");
    const result = await initUpload(user, {
      name: body.name,
      size: body.size,
      mimeType: body.mimeType,
      fileHash: body.fileHash,
      chunkHashes: body.chunkHashes,
    });
    return json(result);
  });
}
