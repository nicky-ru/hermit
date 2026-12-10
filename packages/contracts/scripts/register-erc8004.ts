import { loadEnvFile } from 'node:process';
import { ERC8004_IDENTITY, identityRegistryAbi } from '@hermit/base-stocks';
import { createPublicClient, http, parseEventLogs } from 'viem';
import { baseSepolia } from 'viem/chains';

const argv = process.argv.slice(2);
const apply = argv.includes('--apply');
const verify = argv.find((arg) => /^--verify=\d+$/.test(arg))?.slice(9);
if (argv.length > 1 || (argv.length && !apply && verify === undefined))
  throw new Error(
    'Usage: tsx scripts/register-erc8004.ts [--apply | --verify=AGENT_ID]',
  );

try {
  loadEnvFile(new URL('../../../.env', import.meta.url));
} catch (error) {
  if (
    !(error instanceof Error) ||
    !('code' in error) ||
    error.code !== 'ENOENT'
  )
    throw error;
}

const publicUrl = new URL(
  process.env.ERC8004_METADATA_ORIGIN || process.env.PUBLIC_BASE_URL || '',
);
if (
  publicUrl.protocol !== 'https:' ||
  publicUrl.username ||
  publicUrl.password ||
  publicUrl.pathname !== '/' ||
  publicUrl.search ||
  publicUrl.hash
)
  throw new Error(
    'ERC8004_METADATA_ORIGIN or PUBLIC_BASE_URL must be the stable HTTPS metadata origin',
  );
const uri = new URL('/.well-known/agent-registration.json', publicUrl).href;
const response = await fetch(uri, {
  redirect: 'error',
  signal: AbortSignal.timeout(12_000),
});
if (!response.ok)
  throw new Error(
    `Public registration metadata returned HTTP ${response.status}`,
  );
const metadata = (await response.json()) as {
  type?: string;
  name?: string;
  image?: string;
  registrations?: { agentId: number; agentRegistry: string }[];
};
if (
  metadata.type !== 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1' ||
  metadata.name !== 'Hermit' ||
  !metadata.image
)
  throw new Error('Registration URI must serve Hermit ERC-8004 metadata');
const image = await fetch(metadata.image, {
  redirect: 'error',
  signal: AbortSignal.timeout(12_000),
});
if (!image.ok || !image.headers.get('content-type')?.startsWith('image/'))
  throw new Error('The registration profile image is unavailable');
await image.body?.cancel();

const client = createPublicClient({
  chain: baseSepolia,
  transport: http(process.env.BASE_SEPOLIA_RPC_URL),
});
if ((await client.getChainId()) !== baseSepolia.id)
  throw new Error('Expected a Base Sepolia RPC');
const registry = {
  address: ERC8004_IDENTITY,
  abi: identityRegistryAbi,
} as const;
const existing = verify ?? (process.env.ERC8004_AGENT_ID || undefined);
if (existing !== undefined) {
  const agentId = BigInt(existing);
  const [tokenUri, owner] = await Promise.all([
    client.readContract({
      ...registry,
      functionName: 'tokenURI',
      args: [agentId],
    }),
    client.readContract({
      ...registry,
      functionName: 'ownerOf',
      args: [agentId],
    }),
  ]);
  const advertised = metadata.registrations?.some(
    (item) =>
      BigInt(item.agentId) === agentId &&
      item.agentRegistry.toLowerCase() ===
        `eip155:84532:${ERC8004_IDENTITY.toLowerCase()}`,
  );
  if (tokenUri !== uri || !advertised)
    throw new Error(
      'On-chain tokenURI and public metadata must agree on the agent ID',
    );
  console.log(
    `Verified agent #${agentId} owned by ${owner}\nhttps://testnet.8004scan.io/agents/base-sepolia/${agentId}`,
  );
} else {
  if (metadata.registrations?.length)
    throw new Error(
      'Profile already advertises a registration. Use --verify=AGENT_ID.',
    );
  if (!apply) {
    console.log(
      `Public metadata and Base Sepolia verified. Registration target: ${uri}`,
    );
  } else {
    const { default: hre } = await import('hardhat');
    const connection = await hre.network.getOrCreate('baseSepolia');
    const [wallet] = await connection.viem.getWalletClients();
    if (!wallet?.account)
      throw new Error('Hardhat did not load the keystore signer');
    const { request } = await client.simulateContract({
      ...registry,
      account: wallet.account,
      functionName: 'register',
      args: [uri],
    });
    const hash = await wallet.writeContract(request);
    console.log(`Registration broadcast: ${hash}`);
    const receipt = await client.waitForTransactionReceipt({
      hash,
      timeout: 60_000,
    });
    const entry = parseEventLogs({
      abi: identityRegistryAbi,
      eventName: 'Registered',
      logs: receipt.logs.filter(
        (log) => log.address.toLowerCase() === ERC8004_IDENTITY.toLowerCase(),
      ),
    }).find(
      ({ args }) =>
        args.agentURI === uri &&
        args.owner.toLowerCase() === wallet.account.address.toLowerCase(),
    );
    if (receipt.status !== 'success' || !entry)
      throw new Error(
        'Registration event unavailable. Inspect the broadcast hash before retrying.',
      );
    console.log(
      `Set ERC8004_AGENT_ID=${entry.args.agentId} on the API host and restart it.\nhttps://testnet.8004scan.io/agents/base-sepolia/${entry.args.agentId}`,
    );
  }
}
