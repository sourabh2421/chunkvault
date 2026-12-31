import { withAuth } from "@/lib/api";
import { json } from "@/lib/http";
import { createShare } from "@/lib/service";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return withAuth(async (user) => {
    const body = await req.json().catch(() => ({}));
    const share = await createShare(
      user,
      id,
      typeof body?.expiresInDays === "number" ? body.expiresInDays : 7,
      typeof body?.expiresInSeconds === "number"
        ? body.expiresInSeconds
        : undefined,
    );
    return json(
      {
        token: share.token,
        url: `/share/${share.token}`,
        expiresAt: share.expiresAt,
      },
      201,
    );
  });
}
