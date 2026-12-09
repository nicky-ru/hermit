import ignitionViem from '@nomicfoundation/hardhat-ignition-viem';
import nodeTest from '@nomicfoundation/hardhat-node-test-runner';
import viem from '@nomicfoundation/hardhat-viem';
import { defineConfig } from 'hardhat/config';

const compiler = {
  version: '0.8.29',
  settings: {
    optimizer: { enabled: true, runs: 200 },
    evmVersion: 'paris',
  },
};

const deployerAccounts = process.env.DEPLOYER_PRIVATE_KEY
  ? [process.env.DEPLOYER_PRIVATE_KEY]
  : [];

export default defineConfig({
  plugins: [viem, nodeTest, ignitionViem],
  solidity: {
    profiles: {
      default: compiler,
      production: compiler,
    },
  },
  test: {
    solidity: {
      isolate: true,
      fuzz: { runs: 256 },
      invariant: { runs: 128, depth: 15 },
    },
  },
  networks: {
    baseSepolia: {
      type: 'http',
      chainId: 84532,
      url: process.env.BASE_SEPOLIA_RPC_URL ?? 'https://sepolia.base.org',
      accounts: deployerAccounts,
    },
    unichainSepolia: {
      type: 'http',
      chainId: 1301,
      url:
        process.env.UNICHAIN_SEPOLIA_RPC_URL ?? 'https://sepolia.unichain.org',
      accounts: deployerAccounts,
    },
    reactiveLasna: {
      type: 'http',
      chainId: 5318007,
      url: process.env.REACTIVE_LASNA_RPC_URL ?? 'https://lasna-rpc.rnk.dev/',
      accounts: deployerAccounts,
      ignition: { maxPriorityFeePerGas: 1n },
    },
  },
});
