import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import {
  createPublicClient,
  getAddress,
  http,
  parseAbi,
  zeroAddress,
} from 'viem';
import { baseSepolia } from 'viem/chains';

const abi = parseAbi([
  'function owner() view returns (address)',
  'function brain() view returns (address)',
  'function oracle() view returns (address)',
  'function setBrain(address newBrain)',
  'function setOracle(address newOracle)',
]);

function checkedAddress(value: string | undefined, label: string) {
  if (!value) throw new Error(`Missing ${label}`);
  const address = getAddress(value);
  if (address === zeroAddress)
    throw new Error(`${label} cannot be the zero address`);
  return address;
}

async function main() {
  const [target, flag, ...extra] = process.argv.slice(2);
  if (!target || (flag !== undefined && flag !== '--apply') || extra.length) {
    throw new Error(
      'Usage: tsx scripts/set-brain.ts <brain-address> [--apply]',
    );
  }

  const brain = checkedAddress(target, 'Brain address');
  const env = parseEnv(
    readFileSync(new URL('../../../.env', import.meta.url), 'utf8'),
  );
  const rpc =
    process.env.BASE_SEPOLIA_RPC_URL ||
    env.BASE_SEPOLIA_RPC_URL ||
    'https://sepolia.base.org';
  const contracts = [
    {
      address: checkedAddress(
        env.HERMIT_TREASURY_ADDRESS,
        'HERMIT_TREASURY_ADDRESS',
      ),
      read: 'brain',
      update: 'setBrain',
    },
    {
      address: checkedAddress(
        env.MIRRORED_VENUE_ADDRESS,
        'MIRRORED_VENUE_ADDRESS',
      ),
      read: 'oracle',
      update: 'setOracle',
    },
  ] as const;
  const client = createPublicClient({
    chain: baseSepolia,
    transport: http(rpc),
  });
  if ((await client.getChainId()) !== baseSepolia.id)
    throw new Error('Expected a Base Sepolia RPC');

  const plan = await Promise.all(
    contracts.map(async ({ address, read, update }) => {
      const contract = { address, abi } as const;
      const [owner, current] = await Promise.all([
        client.readContract({ ...contract, functionName: 'owner' }),
        client.readContract({ ...contract, functionName: read }),
      ]);
      return { ...contract, owner, current, read, functionName: update };
    }),
  );
  const pending = plan.filter((step) => step.current !== brain);
  for (const { address, functionName, current, owner } of plan) {
    console.log(
      `${functionName} on ${address}: ${current} → ${brain} (owner ${owner})`,
    );
  }
  if (!pending.length) {
    console.log('Both roles already point to the requested Brain.');
    return;
  }

  for (const { address, functionName, owner } of pending) {
    await client.simulateContract({
      address,
      abi,
      account: owner,
      functionName,
      args: [brain],
    });
  }
  if (flag !== '--apply') {
    console.log('Base Sepolia dry run passed.');
    return;
  }

  process.env.BASE_SEPOLIA_RPC_URL = rpc;
  const { default: hre } = await import('hardhat');
  const connection = await hre.network.getOrCreate('baseSepolia');
  const [wallet] = await connection.viem.getWalletClients();
  if (!wallet?.account) {
    throw new Error('Hardhat did not load a Base Sepolia signer');
  }
  const signer = getAddress(wallet.account.address);
  const unauthorized = pending.find(
    ({ owner }) => getAddress(owner) !== signer,
  );
  if (unauthorized) {
    throw new Error(
      `Hardhat loaded signer ${signer}. ${unauthorized.functionName} on ${unauthorized.address} requires owner ${unauthorized.owner}.`,
    );
  }

  for (const { address, functionName } of pending) {
    const hash = await wallet.writeContract({
      address,
      abi,
      functionName,
      args: [brain],
    });
    console.log(`Submitted ${functionName}: ${hash}`);
    const receipt = await client.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success')
      throw new Error(`${functionName} reverted: ${hash}`);
  }

  const roles = await Promise.all(
    contracts.map(({ address, read }) =>
      client.readContract({ address, abi, functionName: read }),
    ),
  );
  if (roles.some((role) => role !== brain))
    throw new Error('Role readback failed');
  console.log(`Verified both roles on Base Sepolia: ${brain}`);
}

await main();
