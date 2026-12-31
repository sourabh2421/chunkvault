import { withAuth } from "@/lib/api";
import { json } from "@/lib/http";
import { healthReport } from "@/lib/service";

export async function GET() {
  return withAuth(async () => json(await healthReport()));
}
