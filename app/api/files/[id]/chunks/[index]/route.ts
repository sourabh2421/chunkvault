import { withAuth } from "@/lib/api";
import { json } from "@/lib/http";
import { putChunk } from "@/lib/service";

type Ctx = { params: Promise<{ id: string; index: string }> };

/** Upload one chunk as the raw request body. Hash-verified server-side. */
export async function PUT(req: Request, ctx: Ctx) {
  const { id, index } = await ctx.params;
  return withAuth(async (user) => {
    const bytes = Buffer.from(await req.arrayBuffer());
    const result = await putChunk(user, id, Number.parseInt(index, 10), bytes);
    return json(result);
  });
}
