import { withAuth } from "@/lib/api";
import { readDb } from "@/lib/db";
import { json } from "@/lib/http";
import { publicFile } from "@/lib/service";

export async function GET() {
  return withAuth(async (user) => {
    const files = await readDb((db) =>
      db.files
        .filter((f) => f.ownerId === user.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(publicFile),
    );
    return json({ files });
  });
}
