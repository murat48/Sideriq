import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { WalletProvider } from "@/lib/wallet";
import { EvmWalletProvider } from "@/lib/evm";
import { ProductProvider } from "@/lib/products";
import { Nav } from "@/components/Nav";

const archivo = localFont({
  src: "./fonts/archivo.woff2",
  variable: "--font-archivo",
  weight: "100 900",
  declarations: [{ prop: "font-stretch", value: "62% 125%" }],
});

export const metadata: Metadata = {
  title: "SIDERIQ: Stellar testnet",
  description: "Omnichain trading and fully collateralized RWA protection on Stellar. Testnet build.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={archivo.variable}>
      <body className="min-h-screen font-sans antialiased">
        <EvmWalletProvider>
          <WalletProvider>
          <ProductProvider>
          <div className="bg-well px-4 py-1.5 text-center text-xs text-mute">
            Testnet demo: TESTUSD, TGOLD, TSILVER and TEUR are test tokens with no value. Not a financial product.
          </div>
          <Nav />
          <main className="mx-auto max-w-6xl px-4 py-9 sm:px-6 sm:py-12">{children}</main>
          <footer className="mx-auto max-w-6xl px-4 pb-10 text-xs leading-5 text-mute sm:px-6">
            SIDERIQ is unaudited hackathon software on Stellar testnet. The contracts use gold and euro prices from the Reflector testnet oracle and silver from gold-api.com; the Buy page shows gold and euro prices from Reflector on mainnet. ML-DSA-65
            protects smart-account authorization only; it does not make the whole system post-quantum secure. See docs/LIMITATIONS.md.
          </footer>
          </ProductProvider>
          </WalletProvider>
        </EvmWalletProvider>
      </body>
    </html>
  );
}
