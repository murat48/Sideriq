"use client";
import { useState } from "react";
import { Address, Operation, scValToNative, xdr } from "@stellar/stellar-sdk";
import { generateKeyPair, signPayload, verifyPayload } from "@sideriq/sdk";
import { Addr, Badge, Button, Card, Field, Input, PageHeader, Stat, TxStatus, useAsync, useTx } from "@/components/ui";
import { D, SMART_ACCOUNT_WASM_HASH } from "@/lib/config";
import { f7, safeP7 } from "@/lib/format";
import { addr, balance, hex, i128, invoke, read, submit, sym, tryRead, unhex, u64 } from "@/lib/stellar";
import { storeSmart, useWallet } from "@/lib/wallet";

const S7 = 10_000_000n;

/** Soroban maps must be sorted by key; all keys here are contract addresses. */
function addrMap(entries: [string, xdr.ScVal][]): xdr.ScVal {
  const raw = (a: string) => hex(Address.fromString(a).toBuffer());
  return xdr.ScVal.scvMap(
    entries
      .sort(([a], [b]) => (raw(a) < raw(b) ? -1 : 1))
      .map(([k, v]) => new xdr.ScMapEntry({ key: addr(k), val: v })),
  );
}
const symVec = (...s: string[]) => xdr.ScVal.scvVec(s.map(sym));
const spendLimit = (perTx: bigint, perDay: bigint) =>
  xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: sym("per_day"), val: i128(perDay) }),
    new xdr.ScMapEntry({ key: sym("per_tx"), val: i128(perTx) }),
  ]);

/** Default trading policy for a user smart account. */
function defaultPolicy(): xdr.ScVal {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: sym("calls"),
      val: addrMap([
        [D.order_engine, symVec("cancel", "create_order", "protected_buy")],
        [D.options_market, symVec("cancel_offer", "claim_to", "create_offer", "fill_offer")],
      ]),
    }),
    new xdr.ScMapEntry({ key: sym("recipients"), val: xdr.ScVal.scvVec([addr(D.order_engine), addr(D.options_market)]) }),
    new xdr.ScMapEntry({
      key: sym("spend"),
      val: addrMap([
        [D.testusd, spendLimit(2_000n * S7, 5_000n * S7)],
        [D.tgold, spendLimit(1n * S7, 2n * S7)],
      ]),
    }),
  ]);
}

interface Policy {
  calls: Record<string, string[]>;
  spend: Record<string, { per_tx: bigint; per_day: bigint }>;
  recipients: string[];
}

export default function Security() {
  const w = useWallet();
  const tx = useTx();
  const [fund, setFund] = useState("2500");

  const target = w.smart?.account ?? D.smart_account_demo;
  const info = useAsync(async () => {
    const [signer, version, policy, recovery, usd, spent] = await Promise.all([
      read<Uint8Array>(target, "signer"),
      read<number>(target, "signer_version"),
      read<Policy>(target, "policy"),
      read<[Uint8Array | null, bigint, { new_signer: Uint8Array; executable_at: bigint } | null]>(target, "recovery"),
      balance(D.testusd, target),
      tryRead<bigint>(target, "spent_today", [addr(D.testusd)]),
    ]);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", signer as BufferSource));
    return { signerHash: hex(digest), signerLen: signer.length, version, policy, recovery, usd, spent: spent ?? 0n };
  }, [target]);

  async function create() {
    if (!w.address) return;
    const kp = generateKeyPair();
    const salt = new Uint8Array(32);
    crypto.getRandomValues(salt);
    const r = await tx.run((st) =>
      submit({
        source: w.address!,
        sign: w.sign,
        onStatus: st,
        op: () =>
          Operation.createCustomContract({
            address: Address.fromString(w.address!),
            wasmHash: Buffer.from(unhex(SMART_ACCOUNT_WASM_HASH)),
            salt: Buffer.from(salt),
            constructorArgs: [xdr.ScVal.scvBytes(Buffer.from(kp.publicKey)), defaultPolicy()],
          }),
      }),
    );
    if (r) {
      const account = typeof r.value === "string" ? r.value : scValToNative(r.value as xdr.ScVal);
      w.setSmart(storeSmart(account, kp.publicKey, kp.secretKey));
      w.setActAs("smart");
    }
  }

  async function fundIt() {
    const a = safeP7(fund);
    if (!w.address || !w.smart || !a) return;
    await tx.run((st) => invoke({ source: w.address!, sign: w.sign, contract: D.testusd, method: "transfer", args: [addr(w.address!), addr(w.smart!.account), i128(a)], onStatus: st }));
    info.refresh();
  }

  async function setRecovery() {
    if (!w.address || !w.smart) return;
    const rk = generateKeyPair();
    const r = await tx.run((st) =>
      invoke({
        source: w.address!,
        sign: w.sign,
        contract: w.smart!.account,
        method: "set_recovery",
        args: [xdr.ScVal.scvBytes(Buffer.from(rk.publicKey)), u64(86_400)],
        smart: { account: w.smart!.account, secretKey: w.smart!.secretKey },
        onStatus: st,
      }),
    );
    if (r) {
      localStorage.setItem("sideriq.testnet.recoveryKey.v1", JSON.stringify({ account: w.smart.account, publicKey: hex(rk.publicKey), secretKey: hex(rk.secretKey) }));
      info.refresh();
    }
  }

  const d = info.data;
  return (
    <>
      <PageHeader
        title="Security: ML-DSA smart account"
        sub="A Soroban custom account whose owner key is ML-DSA-65 (FIPS 204), verified on-chain with the Protocol 30 host function. Every authorization is also checked against a trading policy: allow-listed contract calls, allow-listed recipients, per-transaction and per-day spend limits."
      />

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title={w.smart ? "Your smart account" : "Demo smart account (read-only)"} className="lg:col-span-2" right={<Addr a={target} n={8} />}>
          {info.error && <p className="text-sm text-rose-300">{info.error}</p>}
          {d && (
            <>
              <div className="grid gap-3 sm:grid-cols-4">
                <Stat label="Signer" value="ML-DSA-65" sub={`${d.signerLen}-byte public key`} />
                <Stat label="Signer version" value={d.version} sub="increments on rotation/recovery" />
                <Stat label="TESTUSD balance" value={f7(d.usd)} />
                <Stat label="Spent today" value={f7(d.spent)} sub="TESTUSD, policy-tracked" />
              </div>
              <p className="mt-3 break-all font-mono text-xs text-mute">sha256(public key) = {d.signerHash}</p>
              <h3 className="mt-5 text-xs uppercase tracking-wider text-mute">Policy: allowed calls</h3>
              <ul className="mt-1 space-y-1 text-sm">
                {Object.entries(d.policy.calls).map(([c, fns]) => (
                  <li key={c}>
                    <Addr a={c} /> <span className="text-mute">{label(c)}</span>: <span className="font-mono">{fns.join(", ")}</span>
                  </li>
                ))}
              </ul>
              <h3 className="mt-4 text-xs uppercase tracking-wider text-mute">Policy: token spend limits</h3>
              <ul className="mt-1 space-y-1 text-sm">
                {Object.entries(d.policy.spend).map(([t, l]) => (
                  <li key={t}>
                    <Addr a={t} /> <span className="text-mute">{label(t)}</span>: {f7(l.per_tx, 0)} per tx · {f7(l.per_day, 0)} per day
                  </li>
                ))}
              </ul>
              <h3 className="mt-4 text-xs uppercase tracking-wider text-mute">Policy: transfer recipients</h3>
              <p className="mt-1 text-sm">{d.policy.recipients.map((r) => <span key={r} className="mr-3"><Addr a={r} /> <span className="text-mute">{label(r)}</span></span>)}</p>
              <h3 className="mt-4 text-xs uppercase tracking-wider text-mute">Recovery</h3>
              <p className="mt-1 text-sm">
                {d.recovery[0] ? (
                  <>Recovery key set (ML-DSA-65), timelock {Number(d.recovery[1]) / 3600}h. {d.recovery[2] ? <Badge tone="warn">recovery pending</Badge> : <Badge tone="ok">no pending recovery</Badge>}</>
                ) : (
                  <span className="text-mute">No recovery key configured.</span>
                )}
              </p>
            </>
          )}
        </Card>

        <Card title="Your ML-DSA account">
          {!w.smart ? (
            <>
              <p className="text-sm text-mute">
                Generates an ML-DSA-65 key pair in this browser, then deploys a smart account (constructor: public key + default trading policy).
                Your connected wallet pays the deployment fee; it never holds the ML-DSA key.
              </p>
              <div className="mt-4">
                <Button onClick={create} disabled={!w.address || tx.busy}>{w.address ? "Create smart account" : "Connect a wallet first"}</Button>
              </div>
            </>
          ) : (
            <>
              <p className="text-sm">
                <Addr a={w.smart.account} n={10} />
              </p>
              <p className="mt-2 text-xs text-amber-300">
                The ML-DSA secret key is stored in this browser&apos;s localStorage. That is acceptable for a testnet demo only.
              </p>
              <div className="mt-4 space-y-3">
                <Field label="Fund from your wallet (TESTUSD)">
                  <div className="flex gap-2">
                    <Input value={fund} onChange={(e) => setFund(e.target.value)} />
                    <Button kind="ghost" onClick={fundIt} disabled={tx.busy}>Send</Button>
                  </div>
                </Field>
                <Button kind="ghost" onClick={setRecovery} disabled={tx.busy}>Set ML-DSA recovery key (24h timelock)</Button>
                <div className="flex gap-2">
                  <Button kind="ghost" onClick={() => w.setActAs(w.actAs === "smart" ? "wallet" : "smart")}>
                    Acting as: {w.actAs === "smart" ? "smart account" : (w.walletName ?? "wallet")}
                  </Button>
                  <Button kind="danger" onClick={() => confirm("Forget this smart account key in this browser? Funds in it become inaccessible.") && w.setSmart(null)}>Forget</Button>
                </div>
              </div>
            </>
          )}
          <TxStatus s={tx} />
        </Card>
      </div>

      <Playground />

      <Card title="What is and is not post-quantum here" className="mt-4">
        <ul className="list-disc space-y-1 pl-5 text-sm text-mute">
          <li><span className="text-white">Is:</span> authorization of the smart account&apos;s actions (ML-DSA-65 signature over the Soroban auth payload, verified on-chain).</li>
          <li><span className="text-white">Is not:</span> the fee-paying/sequencing transaction source (Ed25519), validator consensus, RPC/TLS transport, LayerZero DVNs, or EVM accounts.</li>
          <li>Policy limits bound the damage of a compromised session even with a valid signature. A validly signed transfer to a non-allow-listed recipient was rejected on testnet (see Activity → evidence).</li>
        </ul>
      </Card>
    </>
  );
}

function label(c: string) {
  return (
    { [D.order_engine]: "order engine", [D.options_market]: "options market", [D.testusd]: "TESTUSD", [D.tgold]: "TGOLD" } as Record<string, string>
  )[c] ?? "";
}

/** Local sign / verify demo: nothing is sent anywhere. */
function Playground() {
  const [state, setState] = useState<{ ok: boolean; tampered: boolean; sig: number; pk: number; ms: number } | null>(null);
  function run() {
    const t0 = performance.now();
    const kp = generateKeyPair();
    const payload = new Uint8Array(32);
    crypto.getRandomValues(payload);
    const acct = D.smart_account_demo;
    const sig = signPayload(kp.secretKey, payload, acct);
    const ok = verifyPayload(kp.publicKey, payload, acct, sig);
    const bad = sig.slice();
    bad[7] ^= 1;
    const tampered = verifyPayload(kp.publicKey, payload, acct, bad);
    setState({ ok, tampered, sig: sig.length, pk: kp.publicKey.length, ms: Math.round(performance.now() - t0) });
  }
  return (
    <Card title="ML-DSA-65 in your browser" className="mt-4" right={<Button kind="ghost" onClick={run}>Generate, sign & verify</Button>}>
      <p className="text-sm text-mute">
        Signs a random 32-byte authorization payload bound to the account address, under context <span className="font-mono">SIDERIQ/smart-account/auth/v1</span>,
        then verifies it and a one-bit-tampered copy. Uses the same SDK code path as real transactions. Nothing leaves the page.
      </p>
      {state && (
        <div className="mt-3 grid gap-3 sm:grid-cols-4">
          <Stat label="Public key" value={`${state.pk} B`} />
          <Stat label="Signature" value={`${state.sig} B`} />
          <Stat label="Valid signature" value={state.ok ? "verifies ✓" : "FAILED"} />
          <Stat label="Tampered signature" value={state.tampered ? "VERIFIED?!" : "rejected ✓"} sub={`${state.ms} ms total`} />
        </div>
      )}
    </Card>
  );
}
