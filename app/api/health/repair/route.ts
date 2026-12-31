import { withAuth } from "@/lib/api";
import { json } from "@/lib/http";
import { repair } from "@/lib/service";

export async function POST() {
  return withAuth(async () => json(await repair()));
}
