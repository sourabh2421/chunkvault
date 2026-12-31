import { withAuth } from "@/lib/api";
import { json } from "@/lib/http";
import { deleteFile, uploadStatus } from "@/lib/service";

type Ctx = { params: Promise<{ id: string }> };

/** Upload status: which chunk indexes are still missing (resume support). */
export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return withAuth(async (user) => json(await uploadStatus(user, id)));
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return withAuth(async (user) => json(await deleteFile(user, id)));
}
