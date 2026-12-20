import { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-ethers";
import "@nomicfoundation/hardhat-chai-matchers";

// Never commit keys. EVM_DEPLOYER_KEY is read from the environment only.
const key = process.env.EVM_DEPLOYER_KEY;

const config: HardhatUserConfig = {
  solidity: { version: "0.8.24", settings: { optimizer: { enabled: true, runs: 200 }, viaIR: true, evmVersion: "cancun" } },
  paths: { sources: "./src", tests: "./test", artifacts: "./artifacts", cache: "./cache" },
  networks: {
    arbitrumSepolia: {
      url: process.env.EVM_RPC_URL ?? "https://sepolia-rollup.arbitrum.io/rpc",
      chainId: 421614,
      accounts: key ? [key] : [],
    },
  },
};
export default config;
