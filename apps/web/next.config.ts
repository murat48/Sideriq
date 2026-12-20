import type { NextConfig } from "next";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const config: NextConfig = {
  reactStrictMode: true,
  // The SDK is consumed as TypeScript source from the monorepo.
  transpilePackages: ["@sideriq/sdk"],
  turbopack: { root },
  outputFileTracingRoot: root,
};
export default config;
