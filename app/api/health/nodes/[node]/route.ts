import { withAuth } from "@/lib/api";
import type { NodeId } from "@/lib/config";
import { json } from "@/lib/http";
import { healthReport, setNodeState } from "@/lib/service";

type Ctx = { params: Promise<{ node: string }> };

/**
 * Simulate a storage-node failure/recovery. Behind login on purpose:
 * this is an operator control, never exposed on the public landing page.
 * Body: { "up": false } — or omit to toggle.
 */
export async function POST(req: Request, ctx: Ctx) {
  const { node } = await ctx.params;
  return withAuth(async () => {
    const body = await req.json().catch(() => ({}));
    let up: boolean;
    if (typeof body?.up === "boolean") {
      up = body.up;
    } else {
      const report = await healthReport();
      const current = report.nodes.find((n) => n.id === node);
      up = !(current?.up ?? true);
    }
    return json(await setNodeState(node as NodeId, up));
  });
}
