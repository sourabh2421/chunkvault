import { createHash } from "node:crypto";
import type { NodeId } from "./config";

/**
 * Consistent hashing ring with virtual nodes.
 *
 * Each physical node owns many points ("virtual nodes") on a hash ring.
 * To place a chunk we hash its content address, walk clockwise from that
 * point, and take the first N distinct physical nodes — those hold the
 * replicas. Adding/removing a node only remaps the keys near its points,
 * unlike `hash % numNodes` which remaps almost everything.
 */

const VIRTUAL_NODES_PER_NODE = 128;

function ringHash(value: string): string {
  // Fixed-length hex, so lexicographic order == numeric order.
  return createHash("sha256").update(value).digest("hex");
}

interface RingPoint {
  point: string;
  node: NodeId;
}

function buildRing(nodes: NodeId[]): RingPoint[] {
  const points: RingPoint[] = [];
  for (const node of nodes) {
    for (let i = 0; i < VIRTUAL_NODES_PER_NODE; i++) {
      points.push({ point: ringHash(`${node}#${i}`), node });
    }
  }
  points.sort((a, b) => (a.point < b.point ? -1 : 1));
  return points;
}

/**
 * Choose up to `count` distinct nodes for `key`, preferring ring order.
 * Only nodes in `healthy` are eligible, so placement skips down nodes.
 */
export function placeChunk(
  key: string,
  healthy: NodeId[],
  count: number,
): NodeId[] {
  if (healthy.length === 0 || count <= 0) return [];
  const ring = buildRing(healthy);
  const start = ringHash(key);
  let idx = ring.findIndex((p) => p.point >= start);
  if (idx === -1) idx = 0; // wrap around the ring
  const chosen: NodeId[] = [];
  for (let step = 0; step < ring.length && chosen.length < count; step++) {
    const node = ring[(idx + step) % ring.length].node;
    if (!chosen.includes(node)) chosen.push(node);
  }
  return chosen;
}

export function sha256Hex(bytes: Buffer | Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export const HASH_RE = /^[0-9a-f]{64}$/;
