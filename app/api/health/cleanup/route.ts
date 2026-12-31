import { withAuth } from "@/lib/api";
import { json } from "@/lib/http";
import { cleanup } from "@/lib/service";

/** Remove incomplete uploads older than 24h (body may override maxAgeHours). */
export async function POST(req: Request) {
  return withAuth(async () => {
    const body = await req.json().catch(() => ({}));
    const maxAgeHours =
      typeof body?.maxAgeHours === "number" ? body.maxAgeHours : 24;
    return json(await cleanup(maxAgeHours));
  });
}
