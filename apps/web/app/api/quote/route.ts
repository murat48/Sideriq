/**
 * Guaranteed prices for a date the user picks. The demo writer's quote bot
 * (scripts/ts/quote-bot.ts, TESTNET) prices them and opens the offer; it holds the
 * writer's key, this server only passes the request on. If the bot is not running,
 * the app falls back to the offers already on chain.
 */
export const dynamic = "force-dynamic";

const BOT = `http://127.0.0.1:${process.env.QUOTE_PORT ?? 3199}`;

async function pass(url: string, init?: RequestInit) {
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000), cache: "no-store" });
    return Response.json(await r.json(), { status: r.status });
  } catch {
    return Response.json({ error: "The quote service is not running." }, { status: 503 });
  }
}

export const GET = (req: Request) => pass(BOT + "/" + new URL(req.url).search);
export async function POST(req: Request) {
  if (!req.headers.get("content-type")?.startsWith("application/json")) return Response.json({ error: "not allowed" }, { status: 405 });
  return pass(BOT, { method: "POST", headers: { "content-type": "application/json" }, body: (await req.text()).slice(0, 2000) });
}
