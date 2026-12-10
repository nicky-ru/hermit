import {
  deriveTidepoolMerchantId,
  loadTidepoolConfig,
  pooledRouterAbi,
  type TidepoolProfile,
  treasuryMandatesAbi,
} from '@hermit/base-stocks';
import {
  type Account,
  type Address,
  type Chain,
  createPublicClient,
  createWalletClient,
  defineChain,
  getAddress,
  type Hex,
  http,
  isAddress,
  type PublicClient,
  type Transport,
  type WalletClient,
  zeroAddress,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const DEFAULT_UNICHAIN_SEPOLIA_RPC = 'https://sepolia.unichain.org';
const DEFAULT_REACTIVE_LASNA_RPC = 'https://lasna-rpc.rnk.dev/';
const DRY_RUN_PLACEHOLDER_TREASURY =
  '0x000000000000000000000000000000000000dEaD' as const;
const DRY_RUN_PLACEHOLDER_OWNER =
  '0x000000000000000000000000000000000000bEEF' as const;
const THIRTY_DAYS_SECONDS = 30n * 24n * 60n * 60n;

// Locked demo policy: $0.10 floor / $0.20 threshold / $0.20 lot / $0.19 minNet / $0.01 maxFee (6-dec USDC)
const POLICY_AMOUNTS = {
  operatingFloor: 100_000n,
  accumulationThreshold: 200_000n,
  grossLot: 200_000n,
  minimumNet: 190_000n,
  maximumFee: 10_000n,
} as const;

interface CliOptions {
  dryRun: boolean;
  viaApi: boolean;
  profileName: string | undefined;
  expectedRevision: bigint;
}

interface NetworkClients {
  accountAddress: Address;
  simulateCreateVault: (pooledRouter: Address) => Promise<Address>;
  sendCreateVault: (pooledRouter: Address) => Promise<Hex>;
  sendSetPolicy: (params: {
    treasuryMandates: Address;
    merchantId: Hex;
    expectedRevision: bigint;
    rule: ReturnType<typeof buildSourceRule>;
  }) => Promise<Hex>;
}

function parseNonZeroAddress(raw: string | undefined, name: string): Address {
  if (!raw || !isAddress(raw)) {
    throw new Error(`${name} must be a valid 20-byte EVM address`);
  }
  const normalized = getAddress(raw);
  if (normalized === zeroAddress) {
    throw new Error(`${name} cannot be the zero address`);
  }
  return normalized;
}

function parsePrivateKey(raw: string, name: string): Hex {
  if (!/^0x[0-9a-fA-F]{64}$/.test(raw)) {
    throw new Error(`${name} must be a 32-byte 0x-prefixed hex private key`);
  }
  return raw as Hex;
}

function parseUrl(
  raw: string | undefined,
  fallback: string,
  name: string,
): string {
  const candidate = raw && raw.length > 0 ? raw : fallback;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Unsupported protocol');
    }
    return candidate;
  } catch {
    throw new Error(`${name} must be a valid HTTP(S) URL`);
  }
}

function parseCliFlags(argv: readonly string[]): CliOptions {
  let dryRun = false;
  let viaApi = false;
  let profileName = process.env.TIDEPOOL_PROFILE || undefined;
  let expectedRevision = 0n;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--via-api') {
      viaApi = true;
    } else if (arg === '--profile') {
      const next = argv[i + 1];
      if (!next) {
        throw new Error('--profile requires a value');
      }
      profileName = next;
      i += 1;
    } else if (arg === '--revision') {
      const next = argv[i + 1];
      if (!next) {
        throw new Error('--revision requires a numeric value');
      }
      expectedRevision = BigInt(next);
      i += 1;
    }
  }

  return { dryRun, viaApi, profileName, expectedRevision };
}

function buildSourceRule(
  profile: TidepoolProfile,
  uniVault: Address,
  hermitTreasury: Address,
  expiresAt: bigint,
) {
  return {
    poolId: profile.poolId,
    sourceChainId: BigInt(profile.unichainSepolia.chainId),
    sourceVault: uniVault,
    destinationChainId: BigInt(profile.baseSepolia.chainId),
    destinationRecipient: hermitTreasury,
    operatorRecipient: profile.operator,
    accumulationThreshold: POLICY_AMOUNTS.accumulationThreshold,
    operatingFloor: POLICY_AMOUNTS.operatingFloor,
    grossLot: POLICY_AMOUNTS.grossLot,
    minimumNet: POLICY_AMOUNTS.minimumNet,
    maximumFee: POLICY_AMOUNTS.maximumFee,
    expiresAt,
  };
}

function createTidepoolChain(
  id: number,
  name: string,
  symbol: string,
  rpcUrl: string,
): Chain {
  return defineChain({
    id,
    name,
    nativeCurrency: { name: symbol, symbol, decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
}

function runDryRun(profile: TidepoolProfile, options: CliOptions): void {
  const treasury = process.env.HERMIT_TREASURY_ADDRESS
    ? parseNonZeroAddress(
        process.env.HERMIT_TREASURY_ADDRESS,
        'HERMIT_TREASURY_ADDRESS',
      )
    : DRY_RUN_PLACEHOLDER_TREASURY;
  const merchantId = deriveTidepoolMerchantId(
    profile.deploymentId,
    DRY_RUN_PLACEHOLDER_OWNER,
  );
  const expiresAt = BigInt(Math.floor(Date.now() / 1000)) + THIRTY_DAYS_SECONDS;
  const rule = buildSourceRule(
    profile,
    profile.unichainSepolia.poolVault,
    treasury,
    expiresAt,
  );

  const summary = {
    mode: options.viaApi ? 'dry-run-via-api' : 'dry-run-onchain',
    profile: profile.release,
    deploymentId: profile.deploymentId,
    derivedExampleMerchantId: merchantId,
    tx1_unichainCreateVault: {
      chainId: profile.unichainSepolia.chainId,
      pooledRouter: profile.unichainSepolia.pooledRouter,
      function: 'createMerchantVault()',
    },
    tx2_lasnaSetPolicy: {
      chainId: profile.reactiveLasna.chainId,
      treasuryMandates: profile.reactiveLasna.treasuryMandates,
      maxPriorityFeePerGas: '1',
      expectedRevision: options.expectedRevision.toString(),
      rule: {
        ...rule,
        sourceChainId: rule.sourceChainId.toString(),
        destinationChainId: rule.destinationChainId.toString(),
        accumulationThreshold: rule.accumulationThreshold.toString(),
        operatingFloor: rule.operatingFloor.toString(),
        grossLot: rule.grossLot.toString(),
        minimumNet: rule.minimumNet.toString(),
        maximumFee: rule.maximumFee.toString(),
        expiresAt: rule.expiresAt.toString(),
      },
    },
  };

  console.log(JSON.stringify(summary, null, 2));
}

async function runViaApi(
  profile: TidepoolProfile,
  hermitTreasury: Address,
  ownerAddress: Address,
): Promise<void> {
  if (!process.env.TIDEPOOL_MERCHANT_API_URL) {
    throw new Error(
      'TIDEPOOL_MERCHANT_API_URL is required when running with --via-api',
    );
  }
  const apiUrl = parseUrl(
    process.env.TIDEPOOL_MERCHANT_API_URL,
    '',
    'TIDEPOOL_MERCHANT_API_URL',
  );

  const merchantId = deriveTidepoolMerchantId(
    profile.deploymentId,
    ownerAddress,
  );
  const response = await fetch(`${apiUrl.replace(/\/$/, '')}/onboard`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      profile: profile.release,
      merchantId,
      owner: ownerAddress,
      sourceChainId: profile.unichainSepolia.chainId,
      destinationChainId: profile.baseSepolia.chainId,
      destinationRecipient: hermitTreasury,
      policy: {
        operatingFloor: POLICY_AMOUNTS.operatingFloor.toString(),
        accumulationThreshold: POLICY_AMOUNTS.accumulationThreshold.toString(),
        grossLot: POLICY_AMOUNTS.grossLot.toString(),
        minimumNet: POLICY_AMOUNTS.minimumNet.toString(),
        maximumFee: POLICY_AMOUNTS.maximumFee.toString(),
      },
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `Tidepool merchant-api onboarding failed (${response.status}): ${body}`,
    );
  }

  const payload = await response.json();
  console.log(JSON.stringify(payload, null, 2));
}

function buildNetworkClients(params: {
  unichainPublic: PublicClient;
  unichainWallet: WalletClient<Transport, Chain, Account>;
  lasnaPublic: PublicClient;
  lasnaWallet: WalletClient<Transport, Chain, Account>;
}): NetworkClients {
  const { unichainPublic, unichainWallet, lasnaPublic, lasnaWallet } = params;
  const unichainAccount = unichainWallet.account;

  return {
    accountAddress: unichainAccount.address,
    async simulateCreateVault(pooledRouter) {
      const { result } = await unichainPublic.simulateContract({
        account: unichainAccount,
        address: pooledRouter,
        abi: pooledRouterAbi,
        functionName: 'createMerchantVault',
      });
      return result;
    },
    async sendCreateVault(pooledRouter) {
      const { request } = await unichainPublic.simulateContract({
        account: unichainAccount,
        address: pooledRouter,
        abi: pooledRouterAbi,
        functionName: 'createMerchantVault',
      });
      const hash = await unichainWallet.writeContract(request);
      await unichainPublic.waitForTransactionReceipt({ hash });
      return hash;
    },
    async sendSetPolicy({
      treasuryMandates,
      merchantId,
      expectedRevision,
      rule,
    }) {
      const fees = await lasnaPublic.estimateFeesPerGas();
      const maxFeePerGas = fees.maxFeePerGas ?? 1_000_000_000n;
      const hash = await lasnaWallet.writeContract({
        account: lasnaWallet.account,
        chain: lasnaWallet.chain,
        address: treasuryMandates,
        abi: treasuryMandatesAbi,
        functionName: 'setPolicy',
        args: [merchantId, expectedRevision, [rule]],
        maxPriorityFeePerGas: 1n,
        maxFeePerGas,
      });
      await lasnaPublic.waitForTransactionReceipt({ hash });
      return hash;
    },
  };
}

function createDirectViemClients(
  profile: TidepoolProfile,
  rawPrivateKey: string,
): NetworkClients {
  const account = privateKeyToAccount(
    parsePrivateKey(rawPrivateKey, 'DEPLOYER_PRIVATE_KEY'),
  );
  const unichainRpcUrl = parseUrl(
    process.env.UNICHAIN_SEPOLIA_RPC_URL,
    DEFAULT_UNICHAIN_SEPOLIA_RPC,
    'UNICHAIN_SEPOLIA_RPC_URL',
  );
  const lasnaRpcUrl = parseUrl(
    process.env.REACTIVE_LASNA_RPC_URL,
    DEFAULT_REACTIVE_LASNA_RPC,
    'REACTIVE_LASNA_RPC_URL',
  );

  const unichain = createTidepoolChain(
    profile.unichainSepolia.chainId,
    'Unichain Sepolia',
    'ETH',
    unichainRpcUrl,
  );
  const lasna = createTidepoolChain(
    profile.reactiveLasna.chainId,
    'Reactive Lasna',
    'REACT',
    lasnaRpcUrl,
  );

  return buildNetworkClients({
    unichainPublic: createPublicClient({
      chain: unichain,
      transport: http(unichainRpcUrl),
    }),
    unichainWallet: createWalletClient({
      account,
      chain: unichain,
      transport: http(unichainRpcUrl),
    }),
    lasnaPublic: createPublicClient({
      chain: lasna,
      transport: http(lasnaRpcUrl),
    }),
    lasnaWallet: createWalletClient({
      account,
      chain: lasna,
      transport: http(lasnaRpcUrl),
    }),
  });
}

async function createHardhatKeystoreClients(): Promise<NetworkClients> {
  const { default: hre } = await import('hardhat');
  const unichainConn = await hre.network.getOrCreate('unichainSepolia');
  const lasnaConn = await hre.network.getOrCreate('reactiveLasna');

  const unichainPublic = await unichainConn.viem.getPublicClient();
  const [unichainWallet] = await unichainConn.viem.getWalletClients();
  if (!unichainWallet?.account) {
    throw new Error(
      'Missing Unichain Sepolia wallet account; set DEPLOYER_PRIVATE_KEY via Hardhat Keystore',
    );
  }

  const lasnaPublic = await lasnaConn.viem.getPublicClient();
  const [lasnaWallet] = await lasnaConn.viem.getWalletClients();
  if (!lasnaWallet?.account) {
    throw new Error(
      'Missing Reactive Lasna wallet account; set DEPLOYER_PRIVATE_KEY via Hardhat Keystore',
    );
  }

  return buildNetworkClients({
    unichainPublic: unichainPublic as unknown as PublicClient,
    unichainWallet: unichainWallet as unknown as WalletClient<
      Transport,
      Chain,
      Account
    >,
    lasnaPublic: lasnaPublic as unknown as PublicClient,
    lasnaWallet: lasnaWallet as unknown as WalletClient<
      Transport,
      Chain,
      Account
    >,
  });
}

async function runOnChainOnboarding(
  profile: TidepoolProfile,
  options: CliOptions,
): Promise<void> {
  const hermitTreasuryAddress = parseNonZeroAddress(
    process.env.HERMIT_TREASURY_ADDRESS,
    'HERMIT_TREASURY_ADDRESS',
  );
  const clients = process.env.DEPLOYER_PRIVATE_KEY
    ? createDirectViemClients(profile, process.env.DEPLOYER_PRIVATE_KEY)
    : await createHardhatKeystoreClients();

  if (options.viaApi) {
    await runViaApi(profile, hermitTreasuryAddress, clients.accountAddress);
    return;
  }

  const uniVault = await clients.simulateCreateVault(
    profile.unichainSepolia.pooledRouter,
  );
  const createVaultHash = await clients.sendCreateVault(
    profile.unichainSepolia.pooledRouter,
  );

  const merchantId = deriveTidepoolMerchantId(
    profile.deploymentId,
    clients.accountAddress,
  );
  const expiresAt = BigInt(Math.floor(Date.now() / 1000)) + THIRTY_DAYS_SECONDS;
  const rule = buildSourceRule(
    profile,
    uniVault,
    hermitTreasuryAddress,
    expiresAt,
  );

  const setPolicyHash = await clients.sendSetPolicy({
    treasuryMandates: profile.reactiveLasna.treasuryMandates,
    merchantId,
    expectedRevision: options.expectedRevision,
    rule,
  });

  console.log(
    JSON.stringify(
      {
        profile: profile.release,
        merchantId,
        uniVault,
        createVaultTx: createVaultHash,
        setPolicyTx: setPolicyHash,
        destinationRecipient: hermitTreasuryAddress,
      },
      null,
      2,
    ),
  );
}

async function main(): Promise<void> {
  const options = parseCliFlags(process.argv.slice(2));
  const profile = loadTidepoolConfig(options.profileName);

  if (options.dryRun) {
    runDryRun(profile, options);
    return;
  }

  await runOnChainOnboarding(profile, options);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`onboard-tidepool failed: ${message}`);
  process.exitCode = 1;
});
