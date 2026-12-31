import { currentUser, publicUser } from "@/lib/auth";
import { error, json } from "@/lib/http";

export async function GET() {
  const user = await currentUser();
  if (!user) return error("not signed in", 401);
  return json({ user: publicUser(user) });
}
