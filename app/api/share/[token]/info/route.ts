import { handlePublic } from "@/lib/api";
import { json } from "@/lib/http";
import { resolveShare } from "@/lib/service";

type Ctx = { params: Promise<{ token: string }> };

export async function GET(_req: Request, ctx: Ctx) {
  const { token } = await ctx.params;
  return handlePublic(async () => {
    const { share, file } = await resolveShare(token);
    return json({
      name: file.name,
      size: file.size,
      mimeType: file.mimeType,
      expiresAt: share.expiresAt,
      downloadCount: share.downloadCount,
    });
  });
}
