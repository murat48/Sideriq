import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Serves the public, non-secret deployment records from /deployments so the
 * UI reflects deployments and evidence made after the app was built.
 * Only these fixed file names are readable.
 */
const FILES: Record<string, string> = {
  testnet: "testnet.json",
  evidence: "testnet-evidence.json",
  arbitrum: "arbitrum-sepolia.json",
  crosschain: "crosschain-evidence.json",
};

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const key = new URL(req.url).searchParams.get("file") ?? "";
  const name = FILES[key];
  if (!name) return Response.json({ error: "unknown file" }, { status: 400 });
  try {
    const raw = await readFile(join(process.cwd(), "..", "..", "deployments", name), "utf8");
    return new Response(raw, { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } catch {
    return Response.json(null);
  }
}
