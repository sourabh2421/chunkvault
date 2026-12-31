import { config } from "@/lib/config";
import { json } from "@/lib/http";

/** Public client config: the browser needs the chunk size before hashing. */
export async function GET() {
  return json({
    chunkSize: config.chunkSize,
    quotaBytes: config.quotaBytes,
    replicationFactor: config.replicationFactor,
  });
}
