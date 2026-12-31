import { randomUUID } from "node:crypto";
import { config } from "@/lib/config";
import { withDb } from "@/lib/db";
import { createSession, hashPassword, publicUser } from "@/lib/auth";
import { error, json } from "@/lib/http";

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const email = String(body?.email ?? "").trim().toLowerCase();
  const password = String(body?.password ?? "");
  const name = String(body?.name ?? "").trim() || email.split("@")[0];
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return error("a valid email is required");
  }
  if (password.length < 8) {
    return error("password must be at least 8 characters");
  }
  const { hash, salt } = await hashPassword(password);
  try {
    const user = await withDb((db) => {
      if (db.users.some((u) => u.email === email)) {
        throw new Error("email already registered");
      }
      const created = {
        id: randomUUID(),
        email,
        name,
        passwordHash: hash,
        salt,
        quotaBytes: config.quotaBytes,
        usedBytes: 0,
        createdAt: new Date().toISOString(),
      };
      db.users.push(created);
      return created;
    });
    await createSession(user.id);
    return json({ user: publicUser(user) }, 201);
  } catch (e) {
    return error(e instanceof Error ? e.message : "registration failed", 409);
  }
}
