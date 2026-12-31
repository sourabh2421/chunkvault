import { currentUser } from "./auth";
import type { User } from "./db";
import { error } from "./http";
import { ServiceError } from "./service";

/** Wrap a route handler: auth check + uniform error responses. */
export async function withAuth(
  fn: (user: User) => Promise<Response>,
): Promise<Response> {
  const user = await currentUser();
  if (!user) return error("not signed in", 401);
  try {
    return await fn(user);
  } catch (e) {
    if (e instanceof ServiceError) return error(e.message, e.status);
    console.error(e);
    return error("internal error", 500);
  }
}

export async function handlePublic(
  fn: () => Promise<Response>,
): Promise<Response> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ServiceError) return error(e.message, e.status);
    console.error(e);
    return error("internal error", 500);
  }
}
