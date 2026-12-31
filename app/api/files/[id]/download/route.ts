import { withAuth } from "@/lib/api";
import { error } from "@/lib/http";
import {
  downloadHeaders,
  getOwnedFile,
  readFileBytes,
} from "@/lib/service";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return withAuth(async (user) => {
    const file = await getOwnedFile(user, id);
    if (file.status !== "READY") {
      return error(`file is ${file.status}, not READY`, 409);
    }
    const bytes = await readFileBytes(file);
    return new Response(new Uint8Array(bytes), {
      headers: downloadHeaders(file),
    });
  });
}
