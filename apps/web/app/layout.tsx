import type { Metadata } from "next";
import "./globals.css";
import { WalletProvider } from "@/lib/wallet";
import { Nav } from "@/components/Nav";

export const metadata: Metadata = {
  title: "SIDERIQ: Stellar testnet",
  description: "Omnichain trading and fully collateralized RWA protection on Stellar. Testnet build.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen font-sans antialiased">
        <WalletProvider>
          <div className="border-b border-gold/30 bg-gold/10 px-4 py-1.5 text-center text-xs text-gold">
            Stellar TESTNET build. TESTUSD and TGOLD are test tokens with no value; TGOLD is priced from Reflector's public testnet XAU/USD feed. Not an offer of any financial product.
          </div>
          <Nav />
          <main className="mx-auto max-w-7xl px-4 py-8">{children}</main>
          <footer className="mx-auto max-w-7xl px-4 pb-10 text-xs text-mute">
            SIDERIQ is hackathon software. Account authorization uses ML-DSA-65 (FIPS 204); this does not make the whole system
            post-quantum secure (transactions are still fee-paid and sequenced by Ed25519 accounts, and the network itself is not
            post-quantum). See docs/LIMITATIONS.md.
          </footer>
        </WalletProvider>
      </body>
    </html>
  );
}
