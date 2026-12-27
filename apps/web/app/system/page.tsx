"use client";
import Link from "next/link";
import { Addr, Badge, Card, PageHeader, Stat, useAsync } from "@/components/ui";
import { D, LZ } from "@/lib/config";
import { f7, rel, ts } from "@/lib/format";
import { allOffers, ammReserves, engineSolvency, feedPrices, instruments, isFixtureFeed, isRelayFeed, marketCounts, marketSolvency, marketTotals, spotPrice } from "@/lib/protocol";

export default function SystemPage() {
  const inst = useAsync(async () => {
    const list = await instruments();
    return Promise.all(
      list.map(async (i) => ({
        i,
        spot: await spotPrice(i.id).catch((e: Error) => e.message),
        feeds: await feedPrices(i),
      })),
    );
  }, [], 30_000);
  const mk = useAsync(async () => {
    const [counts, totals, solv, offers, amm, eng] = await Promise.all([
      marketCounts(),
      marketTotals(),
      marketSolvency(),
      allOffers(),
      ammReserves(),
      engineSolvency(D.testusd),
    ]);
    const open = offers.filter((o) => o.status[0] === "Open" && Number(o.valid_until) > Date.now() / 1000);
    return { counts, totals, solv, open, amm, eng };
  }, [], 30_000);

  return (
    <>
      <PageHeader
        title="System & evidence"
        sub="For reviewers: live state read directly from the SIDERIQ contracts on Stellar testnet (no indexer, no cached numbers), the oracle guard, and every deployed contract."
      />
      <p className="mb-5 flex flex-wrap gap-x-5 gap-y-1 text-sm font-medium">
        <Link href="/activity" className="text-accent hover:underline">Test transactions and contract events</Link>
        <Link href="/trade" className="text-accent hover:underline">Spot trading with every setting</Link>
      </p>

      <div className="grid gap-4 md:grid-cols-4">
        <Stat label="Options collateral locked" value={mk.data ? f7(mk.data.totals.offer_collateral + mk.data.totals.position_collateral) : "…"} sub="TESTUSD, fully collateralized" />
        <Stat
          label="Market solvency"
          value={mk.data ? (mk.data.solv[0] >= mk.data.solv[1] ? "OK" : "DEFICIT") : "…"}
          sub={mk.data ? `balance ${f7(mk.data.solv[0])} ≥ liabilities ${f7(mk.data.solv[1])}` : ""}
        />
        <Stat label="Open option offers" value={mk.data ? mk.data.open.length : "…"} sub={mk.data ? `${mk.data.counts.offers} offers / ${mk.data.counts.positions} positions all-time` : ""} />
        <Stat label="TEST AMM reserves" value={mk.data?.amm ? `${f7(mk.data.amm[0], 0)} / ${f7(mk.data.amm[1], 2)}` : "…"} sub="TESTUSD / TGOLD (test venue)" />
      </div>

      <div className="mt-8 grid gap-4 lg:grid-cols-3 lg:items-start">
        <Card title="Instruments & oracle guard" className="lg:col-span-2">
          {inst.error && <p className="text-sm text-bad">{inst.error}</p>}
          {inst.data?.map(({ i, spot, feeds }) => (
            <div key={i.id} className="mb-10 space-y-4 last:mb-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="display text-xl text-fg">{i.id}</span>
                <Badge tone={i.class[0] === "Rwa" ? "fixture" : "mute"}>{i.class[0] === "Rwa" ? "RWA (test)" : "crypto: spot only"}</Badge>
                {i.options_enabled && <Badge tone="ok">options enabled</Badge>}
                {i.spot_enabled && <Badge tone="ok">spot enabled</Badge>}
              </div>
              <p className="text-sm text-mute">
                {i.underlying} · issuer: {i.issuer} · {i.restrictions}
              </p>
              <div className="grid gap-3 sm:grid-cols-3">
                <Stat
                  label="Guarded reference price"
                  value={typeof spot === "string" ? <span className="text-base text-bad">rejected</span> : f7(spot.price)}
                  sub={typeof spot === "string" ? spot : `median of ≥${i.oracle.min_sources} fresh feeds, ${ts(spot.timestamp)}`}
                />
                <Stat label="Max deviation" value={`${i.oracle.max_dev_bps} bps`} sub="feeds further from median are discarded" />
                <Stat label="Expiry observation window" value={`${Number(i.oracle.obs_window) / 60} min`} sub="settles on the last record ≤ expiry" />
              </div>
              <table>
                <thead>
                  <tr>
                    <th>Feed</th>
                    <th>Oracle</th>
                    <th className="num">Last price</th>
                    <th className="num">Age</th>
                    <th className="num">Max age</th>
                  </tr>
                </thead>
                <tbody>
                  {feeds.map(({ feed, last }) => (
                    <tr key={feed.oracle}>
                      <td>
                        {feed.label} {isFixtureFeed(feed.label) ? <Badge tone="fixture">fixture</Badge> : isRelayFeed(feed.label) ? <Badge tone="testnet">relayed</Badge> : <Badge tone="ok">live oracle</Badge>}
                      </td>
                      <td>
                        <Addr a={feed.oracle} />
                      </td>
                      <td className="num">{last ? f7(last.price / 10n ** BigInt(feed.decimals - 7)) : "—"}</td>
                      <td className="num">{last ? rel(last.timestamp) : "—"}</td>
                      <td className="num">{Number(feed.max_age) / 60}m</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-xs text-mute">
                {feeds.some(({ feed }) => isFixtureFeed(feed.label))
                  ? "FIXTURE feeds are run by the deployer key: their prices are demo inputs, not market data."
                  : feeds.some(({ feed }) => isRelayFeed(feed.label))
                    ? "A public market price, posted on this testnet every 5 minutes by one SIDERIQ key. Sources and limits: see README, Prices."
                  : "This price comes from Reflector's public testnet FX oracle (SEP-40). Reflector publishes on weekdays only, so the guard rejects the price over weekends and option expiries are set on weekdays."}{" "}
                The guard logic (freshness, deviation, quorum, asset identity) runs on-chain on every read.
              </p>
            </div>
          ))}
        </Card>

        <Card title="Deployment">
          <dl className="space-y-2 text-sm">
            {(
              [
                ["Registry", D.registry],
                ["Options market", D.options_market],
                ["Shared gains", D.gain_share],
                ["Shared gains (second version)", D.gain_share_v2],
                ["Shared gains (first version)", D.gain_share_v1],
                ["Order engine", D.order_engine],
                ["Auto-buy plans", D.auto_buy],
                ["Switch orders", D.auto_switch],
                ["Auto-buy, third version", D.auto_buy_v3],
                ["Auto-buy, second version", D.auto_buy_v2],
                ["Switch orders, second version", D.auto_switch_v2],
                ["Auto-buy, first version (no fee)", D.auto_buy_v1],
                ["Switch orders, first version (no fee)", D.auto_switch_v1],
                ["TEST AMM", D.test_amm],
                ["Soroswap adapter", D.soroswap_adapter],
                ["Aquarius adapter", D.aquarius_adapter],
                ["LayerZero gateway", D.gateway],
                ["TESTUSD OFT (LayerZero)", D.testusd_oft],
                ["LZ EndpointV2", D.lz_endpoint],
                ["TESTUSD (SAC)", D.testusd],
                ["TGOLD (SAC)", D.tgold],
                ["TSILVER (SAC)", D.tsilver],
                ["TEUR (SAC)", D.teur],
                ["TBOND (SAC)", D.tbond],
                ["TGOLDSIM (SAC, FIXTURE)", D.tgoldsim],
                ["EVM account factory", D.evm_account_factory],
              ] as const
            ).filter(([, v]) => !!v).map(([k, v]) => (
              <div key={k} className="flex justify-between gap-2">
                <dt className="text-mute">{k}</dt>
                <dd>
                  <Addr a={v} />
                </dd>
              </div>
            ))}
            <div className="flex justify-between gap-2">
              <dt className="text-mute">LayerZero EIDs</dt>
              <dd className="font-mono text-accent">
                {LZ.stellar.eid} ↔ {LZ.arbitrumSepolia.eid}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-mute">Engine escrow (TESTUSD)</dt>
              <dd className="font-mono">{mk.data ? `${f7(mk.data.eng[0])} / owed ${f7(mk.data.eng[1])}` : "…"}</dd>
            </div>
          </dl>
          <div className="mt-5 grid grid-cols-2 gap-2 text-sm">
            <Link className="rounded-md border border-line px-3 py-2 text-accent hover:border-accent/60" href="/protected">
              Protected Order →
            </Link>
            <Link className="rounded-md border border-line px-3 py-2 text-accent hover:border-accent/60" href="/options">
              Option offers →
            </Link>
            <Link className="rounded-md border border-line px-3 py-2 text-accent hover:border-accent/60" href="/security">
              ML-DSA account →
            </Link>
            <Link className="rounded-md border border-line px-3 py-2 text-accent hover:border-accent/60" href="/activity">
              Evidence →
            </Link>
          </div>
        </Card>
      </div>
    </>
  );
}
