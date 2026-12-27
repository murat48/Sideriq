"use client";
import { scValToNative } from "@stellar/stellar-sdk";
import { Badge, Button, Card, Empty, PageHeader, TxLink, useAsync } from "@/components/ui";
import { D } from "@/lib/config";
import { server } from "@/lib/stellar";

const NAMES: Record<string, string> = {
  [D.options_market]: "options",
  [D.order_engine]: "engine",
  [D.auto_switch]: "switch orders",
  [D.gain_share]: "shared gains",
  [D.gain_share_v1]: "shared gains (earlier version)",
  [D.gain_share_v2]: "shared gains (earlier version)",
  [D.gateway]: "gateway",
  [D.registry]: "registry",
  [D.smart_account_demo]: "smart account",
};

function short(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x instanceof Uint8Array ? `0x${Buffer.from(x).toString("hex").slice(0, 16)}…` : x));
}

export default function Activity() {
  const events = useAsync(async () => {
    const latest = (await server.getLatestLedger()).sequence;
    const r = await server.getEvents({
      startLedger: Math.max(latest - 17_000, 1),
      filters: [{ type: "contract", contractIds: [D.options_market, D.order_engine, D.auto_switch, D.gateway, D.registry] }, { type: "contract", contractIds: [D.gain_share, D.gain_share_v1, D.gain_share_v2].filter(Boolean) }], // five contracts per filter at most
      limit: 200,
    });
    return r.events
      .map((e) => {
        const topics = e.topic.map((t) => {
          try {
            return scValToNative(t);
          } catch {
            return "?";
          }
        });
        let value: unknown = null;
        try {
          value = scValToNative(e.value);
        } catch {
          /* ignore */
        }
        return { id: e.id, ledger: e.ledger, at: e.ledgerClosedAt, contract: String(e.contractId), tx: e.txHash, name: String(topics[0]), topics: topics.slice(1), value };
      })
      .reverse();
  }, [], 30_000);

  const evidence = useAsync(async () => (await (await fetch("/api/deployments?file=evidence")).json()) as Record<string, unknown>[] | null, []);

  return (
    <>
      <PageHeader title="Activity & evidence" sub="Contract events from Stellar RPC (recent ~24h window) and the recorded testnet evidence for each demo step." />
      <Card title="Recorded testnet evidence" right={<a className="text-xs text-accent hover:underline" href="/api/deployments?file=evidence" target="_blank">raw JSON</a>}>
        {!evidence.data ? (
          <Empty>No evidence recorded yet.</Empty>
        ) : (
          <table>
            <thead>
              <tr>
                <th>When (UTC)</th>
                <th>Step</th>
                <th>Transaction</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {evidence.data
                .slice()
                .reverse()
                .map((e, i) => {
                  const { at, kind, tx, ...rest } = e as { at: string; kind: string; tx?: string };
                  return (
                    <tr key={i}>
                      <td className="whitespace-nowrap text-xs">{String(at).replace("T", " ").slice(0, 19)}</td>
                      <td>
                        <Badge tone={/reject/.test(kind) ? "warn" : "ok"}>{kind}</Badge>
                      </td>
                      <td>{tx ? <TxLink hash={tx} /> : "—"}</td>
                      <td className="max-w-xl break-all font-mono text-[11px] text-mute">{short(rest)}</td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        )}
      </Card>

      <Card title="On-chain events" className="mt-4" right={<Button kind="ghost" onClick={events.refresh}>Refresh</Button>}>
        {events.error && <p className="text-sm text-bad">{events.error}</p>}
        {events.data?.length === 0 && <Empty>No events in the RPC retention window.</Empty>}
        {events.data && events.data.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Ledger</th>
                <th>Contract</th>
                <th>Event</th>
                <th>Data</th>
                <th>Tx</th>
              </tr>
            </thead>
            <tbody>
              {events.data.map((e) => (
                <tr key={e.id}>
                  <td className="font-mono text-xs">{e.ledger}</td>
                  <td>
                    <Badge tone="testnet">{NAMES[e.contract] ?? e.contract.slice(0, 6)}</Badge>
                  </td>
                  <td className="font-mono text-xs text-fg">{e.name}</td>
                  <td className="max-w-xl break-all font-mono text-[11px] text-mute">{short(e.value ?? e.topics)}</td>
                  <td>
                    <TxLink hash={e.tx} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
