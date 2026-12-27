import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { WalletProvider } from "@/lib/wallet";
import { EvmWalletDialog } from "@/components/EvmWalletDialog";
import { EvmWalletProvider } from "@/lib/evm";
import { ProductProvider } from "@/lib/products";
import { WalletSetup } from "@/components/WalletSetup";
import { Nav } from "@/components/Nav";
import { Analytics } from "@vercel/analytics/next";

const archivo = localFont({
  src: "./fonts/archivo.woff2",
  variable: "--font-archivo",
  weight: "100 900",
  declarations: [{ prop: "font-stretch", value: "62% 125%" }],
});

export const metadata: Metadata = {
  title: "SIDERIQ: Stellar testnet",
  description: "Buy gold every day, protect it with a price floor if you want, and rotate into a bond token at your target. Stellar testnet build.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={archivo.variable}>
      <body className="min-h-screen font-sans antialiased">
        <EvmWalletProvider>
          <WalletProvider>
          <ProductProvider>
          <div className="bg-well px-4 py-1.5 text-center text-xs text-mute">
            Testnet demo: TESTUSD, TGOLD, TSILVER, TEUR, TBOND and TGOLDSIM are test tokens with no value. <strong className="font-semibold">TESTUSD stands in for USDT0</strong>, which exists only on mainnet; it is not USDT0. Not a financial product.
          </div>
          <Nav />
          <WalletSetup />
          <EvmWalletDialog />
          <main className="mx-auto max-w-6xl px-4 py-9 sm:px-6 sm:py-12">{children}</main>
          <footer className="mx-auto max-w-6xl px-4 pb-10 text-xs leading-5 text-mute sm:px-6">
            SIDERIQ is unaudited hackathon software on Stellar testnet. Prices are real market prices from Reflector and gold-api.com, except demo gold, whose price is simulated; the gold, silver and bond prices reach the testnet contracts through a relay run by SIDERIQ. ML-DSA-65
            protects smart-account authorization only; it does not make the whole system post-quantum secure. See docs/LIMITATIONS.md.
          </footer>
          </ProductProvider>
          </WalletProvider>
        </EvmWalletProvider>
        <Analytics />
      </body>
    </html>
  );
}
