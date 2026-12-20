// Verifies that the gateway's mirrored engine types (soroban-sdk 25 crate)
// are wire-compatible with the order engine's types (soroban-sdk 30 crate).
// Soroban contract types encode by field/variant NAME, so names, order of
// tuple fields and field types must match; type names themselves may differ.
import { execFileSync } from "node:child_process";

const [engineWasm, gatewayWasm] = process.argv.slice(2);
const spec = (w) => JSON.parse(execFileSync("stellar", ["contract", "info", "interface", "--wasm", w, "--output", "json"], { encoding: "utf8" }));
const index = (s) => Object.fromEntries(s.filter((e) => /^udt_(struct|union)_v0$/.test(Object.keys(e)[0])).map((e) => { const k = Object.keys(e)[0]; return [e[k].name, { kind: k, ...e[k] }]; }));

const RENAME = { EngineOrder: "Order", EngineOrderStatus: "OrderStatus" };
const PAIRS = [["PayoffKind", "PayoffKind"], ["ProtectedTerms", "ProtectedTerms"], ["OrderKind", "OrderKind"], ["Order", "EngineOrder"], ["OrderStatus", "EngineOrderStatus"], ["ExecResult", "ExecResult"]];

const norm = (v) => JSON.stringify(v, (k, x) => (k === "doc" || k === "lib" ? undefined : k === "name" && typeof x === "string" && RENAME[x] ? RENAME[x] : x));
const strip = (t) => { const { name, ...rest } = t; return norm(rest); };

const E = index(spec(engineWasm));
const G = index(spec(gatewayWasm));
let bad = 0;
for (const [e, g] of PAIRS) {
  if (!E[e] || !G[g]) { console.error(`missing type: engine ${e}=${!!E[e]} gateway ${g}=${!!G[g]}`); bad++; continue; }
  if (strip(E[e]) !== strip(G[g])) { console.error(`MISMATCH ${e} <> ${g}\n engine:  ${strip(E[e])}\n gateway: ${strip(G[g])}`); bad++; }
  else console.log(`ok  ${e} == ${g}`);
}
process.exit(bad ? 1 : 0);
