"use client";
/**
 * The RWA test instruments the app trades. All are AssetClass::Rwa test tokens
 * with no value, listed in the registry by scripts/deploy-testnet.sh (TGOLD) and
 * scripts/add-instruments-v3.sh (TSILVER, TEUR) and scripts/add-bond.sh (TBOND). Gold, silver and bond prices are
 * public market prices posted on chain by scripts/ts/price-relay.ts (see README "Prices"). Only deployed ones are shown.
 */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { D } from "./config";

export interface Product {
  id: string; // registry instrument id = token symbol
  token: string; // SAC
  asset: string; // CODE:ISSUER
  name: string; // "Gold"
  noun: string; // "gold", used in sentences
  unit: string; // what 1 token tracks: "oz", "EUR"
  qtyDp: number; // decimals shown for quantities
  priceDp: number; // decimals shown for its price
  fixture: boolean; // price comes from a FIXTURE oracle (deployer-set), not market data
  source: string;
  blurb: string;
  tint: string; // metal colour on light surfaces
  glow: string; // the same on the dark outcome panel
}

const ALL: Product[] = [
  {
    id: "TGOLD",
    token: D.tgold,
    asset: D.tgold_asset,
    name: "Gold",
    noun: "gold",
    unit: "oz",
    qtyDp: 4,
    priceDp: 2,
    fixture: false,
    source: "Reflector and gold-api.com XAU/USD",
    tint: "#b07d12",
    glow: "#e8b740",
    blurb: "1 TGOLD tracks 1 troy ounce of gold (test token, no backing).",
  },
  {
    id: "TSILVER",
    token: D.tsilver,
    asset: D.tsilver_asset,
    name: "Silver",
    noun: "silver",
    unit: "oz",
    qtyDp: 3,
    priceDp: 2,
    fixture: false,
    source: "gold-api.com XAG/USD",
    tint: "#7b8a96",
    glow: "#cfdae2",
    blurb: "1 TSILVER tracks 1 troy ounce of silver (test token, no backing).",
  },
  {
    id: "TEUR",
    token: D.teur,
    asset: D.teur_asset,
    name: "Euro fund",
    noun: "the euro fund",
    unit: "EUR",
    qtyDp: 2,
    priceDp: 4,
    fixture: false,
    source: "Reflector EUR/USD",
    tint: "#3f66b8",
    glow: "#94b4ff",
    blurb: "1 TEUR tracks 1 euro, like a euro money-market fund share (test token, not a fund share, no yield).",
  },
  {
    id: "TBOND",
    token: D.tbond,
    asset: D.tbond_asset,
    name: "US bond token",
    noun: "the US bond token",
    unit: "TBOND",
    qtyDp: 2,
    priceDp: 4,
    fixture: false,
    source: "Reflector USTRY/USDC",
    tint: "#2f7d64",
    glow: "#7fd8b8",
    blurb: "1 TBOND follows the price of USTRY, a US Treasury token on Stellar (test token, not a bond, pays no interest).",
  },
  {
    // scripts/add-demo-gold.sh; the price is computed by scripts/ts/sim-price.ts
    id: "TGOLDSIM",
    token: D.tgoldsim,
    asset: D.tgoldsim_asset,
    name: "Demo gold",
    noun: "demo gold",
    unit: "oz",
    qtyDp: 4,
    priceDp: 2,
    fixture: true,
    source: "FIXTURE: simulated price",
    tint: "#9a5b3c",
    glow: "#e0a184",
    blurb: "Its price is simulated and moves about 8% up and down every 10 minutes, to show a whole plan quickly. Not market data. The contracts are the same.",
  },
];

/** Everything deployed, the FIXTURE product included. */
export const PRODUCTS = ALL.filter((p) => !!p.token && !!p.asset);
/** Products with real market prices. */
export const REAL_PRODUCTS = PRODUCTS.filter((p) => !p.fixture);
export const productById = (id: string) => PRODUCTS.find((p) => p.id === id);
export const productByToken = (token: string) => PRODUCTS.find((p) => p.token === token);

const KEY = "sideriq.product";
const Ctx = createContext<{ product: Product; setProduct(id: string): void } | null>(null);

/** The product picked on any page is remembered and shared by all pages. */
export function ProductProvider({ children }: { children: ReactNode }) {
  const [id, setId] = useState(PRODUCTS[0].id);
  useEffect(() => {
    const saved = localStorage.getItem(KEY);
    if (saved && productById(saved)) setId(saved);
  }, []);
  const setProduct = useCallback((next: string) => {
    if (!productById(next)) return;
    setId(next);
    localStorage.setItem(KEY, next);
  }, []);
  return <Ctx.Provider value={{ product: productById(id) ?? PRODUCTS[0], setProduct }}>{children}</Ctx.Provider>;
}

/** `real`: pages that have nothing for the FIXTURE product show the first real one instead. */
export function useProduct(real = false) {
  const c = useContext(Ctx);
  if (!c) throw new Error("useProduct outside ProductProvider");
  return real && c.product.fixture ? { ...c, product: REAL_PRODUCTS[0] } : c;
}

/** A small cast bar in the product's metal colour. */
export function Ingot({ color, className = "mr-2 h-2.5 w-4" }: { color: string; className?: string }) {
  return (
    <svg viewBox="0 0 16 10" aria-hidden className={`inline-block shrink-0 ${className}`}>
      <path d="M3.2 0h9.6L16 10H0z" fill={color} />
    </svg>
  );
}

/** Segmented product picker. `fixtures` adds the product with a simulated price. */
export function ProductPicker({ className = "", fixtures = false }: { className?: string; fixtures?: boolean }) {
  const { product, setProduct } = useProduct(!fixtures);
  const shown = fixtures ? PRODUCTS : REAL_PRODUCTS;
  if (PRODUCTS.length < 2) return null;
  return (
    <div className={`inline-flex flex-wrap gap-1 rounded-lg bg-well p-1 ${className}`} role="radiogroup" aria-label="Product">
      {shown.map((p) => (
        <button
          key={p.id}
          role="radio"
          aria-checked={p.id === product.id}
          onClick={() => setProduct(p.id)}
          title={p.blurb}
          className={`inline-flex items-center rounded-md px-3 py-1.5 text-sm font-medium ${p.id === product.id ? "bg-field text-fg" : "text-mute hover:text-fg"}`}
        >
          <Ingot color={p.tint} />
          {p.name}
          {p.fixture && (
            <>
              {" "}
              <FixtureBadge />
            </>
          )}
        </button>
      ))}
    </div>
  );
}

/** Marks a price that is a FIXTURE (set by the SIDERIQ deployer key for testing), not market data. */
export function FixtureBadge() {
  return (
    <span
      title="Simulated price for testing, set by a SIDERIQ key. Not market data."
      className="ml-1 inline-block rounded border border-warn/50 px-1 align-middle text-[10px] font-medium leading-4 tracking-wide text-warn"
    >
      FIXTURE PRICE
    </span>
  );
}
