import type { Metadata } from "next";
import "./globals.css";
import { WalletProvider } from "@/lib/wallet";
import { EvmWalletProvider } from "@/lib/evm";
import { ProductProvider } from "@/lib/products";
import { Nav } from "@/components/Nav";

export const metadata: Metadata = {
  title: "SIDERIQ: Stellar testnet",
  description: "Omnichain trading and fully collateralized RWA protection on Stellar. Testnet build.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen font-sans antialiased">
        <EvmWalletProvider>
          <WalletProvider>
          <ProductProvider>
          <div className="border-b border-gold/30 bg-gold/10 px-4 py-1.5 text-center text-xs text-gold">
            Testnet demo: TESTUSD, TGOLD, TSILVER and TEUR are test tokens with no value. Not a financial product.
          </div>
          <Nav />
          <main className="mx-auto max-w-7xl px-4 py-8">{children}</main>
          <footer className="mx-auto max-w-7xl px-4 pb-10 text-xs text-mute">
            SIDERIQ is unaudited hackathon software on Stellar testnet. Gold and euro prices come from the Reflector testnet oracle, silver from gold-api.com. ML-DSA-65
            protects smart-account authorization only; it does not make the whole system post-quantum secure. See docs/LIMITATIONS.md.
          </footer>
          </ProductProvider>
          </WalletProvider>
        </EvmWalletProvider>
      </body>
    </html>
  );
}
