import { handlePublic } from "@/lib/api";
import {
  downloadHeaders,
  readFileBytes,
  recordShareDownload,
  resolveShare,
} from "@/lib/service";

type Ctx = { params: Promise<{ token: string }> };

/** Public download via share token. No login; token + expiry are the gate. */
export async function GET(_req: Request, ctx: Ctx) {
  const { token } = await ctx.params;
  return handlePublic(async () => {
    const { share, file } = await resolveShare(token);
    const bytes = await readFileBytes(file);
    await recordShareDownload(share.id);
    return new Response(new Uint8Array(bytes), {
      headers: downloadHeaders(file),
    });
  });
}
