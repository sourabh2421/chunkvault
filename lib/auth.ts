import { createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { cookies } from "next/headers";
import { config } from "./config";
import { readDb, type User } from "./db";

const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
) => Promise<Buffer>;

const COOKIE_NAME = "chunkvault_session";
const SESSION_DAYS = 7;

export async function hashPassword(
  password: string,
): Promise<{ hash: string; salt: string }> {
  const salt = randomBytes(16);
  const derived = await scryptAsync(password, salt, 64);
  return { hash: derived.toString("hex"), salt: salt.toString("hex") };
}

export async function verifyPassword(
  password: string,
  user: Pick<User, "passwordHash" | "salt">,
): Promise<boolean> {
  const derived = await scryptAsync(
    password,
    Buffer.from(user.salt, "hex"),
    64,
  );
  const expected = Buffer.from(user.passwordHash, "hex");
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

function sign(payload: string): string {
  return createHmac("sha256", config.sessionSecret)
    .update(payload)
    .digest("base64url");
}

/** Signed (not encrypted) session cookie: base64url(JSON).base64url(HMAC). */
export async function createSession(userId: string): Promise<void> {
  const payload = Buffer.from(
    JSON.stringify({
      uid: userId,
      exp: Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000,
    }),
  ).toString("base64url");
  const value = `${payload}.${sign(payload)}`;
  const jar = await cookies();
  jar.set(COOKIE_NAME, value, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_DAYS * 24 * 60 * 60,
    secure: process.env.NODE_ENV === "production",
  });
}

export async function destroySession(): Promise<void> {
  const jar = await cookies();
  jar.delete(COOKIE_NAME);
}

export async function currentUser(): Promise<User | null> {
  const jar = await cookies();
  const raw = jar.get(COOKIE_NAME)?.value;
  if (!raw) return null;
  const [payload, signature] = raw.split(".");
  if (!payload || !signature) return null;
  const expected = sign(payload);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (!data.uid || typeof data.exp !== "number" || data.exp < Date.now()) {
      return null;
    }
    return await readDb(
      (db) => db.users.find((u) => u.id === data.uid) ?? null,
    );
  } catch {
    return null;
  }
}

export function publicUser(user: User) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    // Raising QUOTA_BYTES raises existing accounts too, not just new ones.
    quotaBytes: Math.max(user.quotaBytes, config.quotaBytes),
    usedBytes: user.usedBytes,
  };
}
