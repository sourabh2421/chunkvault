import { withAuth } from "@/lib/api";
import { json } from "@/lib/http";
import { publicFile, tryComplete } from "@/lib/service";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return withAuth(async (user) => {
    const { file, missing } = await tryComplete(user, id);
    return json(
      { file: publicFile(file), missingChunks: missing },
      missing.length > 0 ? 409 : 200,
    );
  });
}
