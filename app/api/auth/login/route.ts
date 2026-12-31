import { readDb } from "@/lib/db";
import { createSession, publicUser, verifyPassword } from "@/lib/auth";
import { error, json } from "@/lib/http";

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const email = String(body?.email ?? "").trim().toLowerCase();
  const password = String(body?.password ?? "");
  const user = await readDb((db) => db.users.find((u) => u.email === email));
  // Same message either way: do not reveal whether the email exists.
  if (!user || !(await verifyPassword(password, user))) {
    return error("invalid email or password", 401);
  }
  await createSession(user.id);
  return json({ user: publicUser(user) });
}
