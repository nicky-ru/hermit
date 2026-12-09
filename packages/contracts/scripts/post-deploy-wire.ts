import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTidepoolConfig } from '@hermit/base-stocks';
import {
  type Account,
  type Address,
  type Chain,
  erc20Abi,
  formatEther,
  formatUnits,
  getAddress,
  type Hex,
  isAddress,
  keccak256,
  type PublicClient,
  parseEther,
  parseUnits,
  type Transport,
  toBytes,
  type WalletClient,
  zeroAddress,
} from 'viem';

const COINBASE_STOCKS_URL =
  'https://api.coinbase.com/v1/tokenized-stocks?limit=100';
const BASE_MAINNET_RPC_URL = 'https://mainnet.base.org';
const MAX_STOCK_PAGES = 15;
const WAD = 10n ** 18n;
const ONE_DAY_SECONDS = 24n * 60n * 60n;
const BOOTSTRAP_WEIGHTS_BPS = [2500, 2500, 2000, 2000] as const;
const TRACKED_TICKERS = ['NVDAc', 'AAPLc', 'METAc', 'GOOGLc'] as const;

const triggerAdapterAbi = [
  {
    type: 'function',
    name: 'investAutomator',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'address' }],
  },
  {
    type: 'function',
    name: 'setInvestAutomator',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'newInvestAutomator', type: 'address' }],
    outputs: [],
  },
] as const;

const venueAbi = [
  {
    type: 'function',
    name: 'syncPrices',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'assets', type: 'address[]' },
      { name: 'prices6Dec_', type: 'uint256[]' },
      { name: 'multipliers18Dec', type: 'uint256[]' },
      { name: 'mainnetBlock', type: 'uint64' },
    ],
    outputs: [],
  },
] as const;

const treasuryAbi = [
  {
    type: 'function',
    name: 'commitWeights',
    stateMutability: 'nonpayable',
    inputs: [
      {
        name: 'target',
        type: 'tuple',
        components: [
          { name: 'assets', type: 'address[]' },
          { name: 'weightsBps', type: 'uint16[]' },
          { name: 'referencePrices', type: 'uint256[]' },
          { name: 'thesisHash', type: 'bytes32' },
          { name: 'dataSnapshotHash', type: 'bytes32' },
          { name: 'mainnetBlockNumber', type: 'uint64' },
          { name: 'isMarketOpen', type: 'bool' },
          { name: 'expiresAt', type: 'uint64' },
          { name: 'epoch', type: 'uint64' },
        ],
      },
    ],
    outputs: [],
  },
] as const;

interface CliOptions {
  dryRun: boolean;
  skipPrices: boolean;
  adapterEth: string;
  automatorReact: string;
  venueUsdc: string;
}

interface DeployedAddresses {
  usdc: Address;
  nvdac: Address;
  aaplc: Address;
  metac: Address;
  googlc: Address;
  venue: Address;
  treasury: Address;
  triggerAdapter: Address;
  investAutomator: Address;
}

interface StepOutcome {
  status: 'executed' | 'skipped';
  detail: string;
  txHash?: Hex;
}

interface HardhatClients {
  basePublic: PublicClient;
  baseWallet: WalletClient<Transport, Chain, Account>;
  lasnaPublic: PublicClient;
  lasnaWallet: WalletClient<Transport, Chain, Account>;
}

function readFlagValue(argv: readonly string[], index: number): string {
  const flag = argv[index] ?? 'flag';
  const next = argv[index + 1];
  if (!next || next.startsWith('--')) {
    throw new Error(`${flag} requires a value`);
  }
  return next;
}

function parseCliOptions(argv: readonly string[]): CliOptions {
  const opts: CliOptions = {
    dryRun: false,
    skipPrices: false,
    adapterEth: '0.02',
    automatorReact: '2',
    venueUsdc: '5',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--skip-prices') {
      opts.skipPrices = true;
    } else if (arg === '--adapter-eth') {
      opts.adapterEth = readFlagValue(argv, i);
      i += 1;
    } else if (arg === '--automator-react') {
      opts.automatorReact = readFlagValue(argv, i);
      i += 1;
    } else if (arg === '--venue-usdc') {
      opts.venueUsdc = readFlagValue(argv, i);
      i += 1;
    }
  }

  return opts;
}

function normalizeAddress(raw: string | undefined, label: string): Address {
  if (!raw || !isAddress(raw)) {
    throw new Error(`Missing or invalid address for ${label}`);
  }
  const checked = getAddress(raw);
  if (checked === zeroAddress) {
    throw new Error(`${label} cannot be the zero address`);
  }
  return checked;
}

function readDeploymentJson(relativePath: string): Record<string, string> {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const fullPath = resolve(currentDir, relativePath);
  const raw = readFileSync(fullPath, 'utf8');
  return JSON.parse(raw) as Record<string, string>;
}

function resolveDeployedAddresses(): DeployedAddresses {
  const baseMap = readDeploymentJson(
    '../ignition/deployments/chain-84532/deployed_addresses.json',
  );
  const lasnaMap = readDeploymentJson(
    '../ignition/deployments/chain-5318007/deployed_addresses.json',
  );
  const profileName = process.env.TIDEPOOL_PROFILE || undefined;
  const tidepool = loadTidepoolConfig(profileName);

  return {
    usdc: tidepool.baseSepolia.usdc,
    nvdac: normalizeAddress(
      baseMap['BaseSepoliaCore#NVDAc'],
      'BaseSepoliaCore#NVDAc',
    ),
    aaplc: normalizeAddress(
      baseMap['BaseSepoliaCore#AAPLc'],
      'BaseSepoliaCore#AAPLc',
    ),
    metac: normalizeAddress(
      baseMap['BaseSepoliaCore#METAc'],
      'BaseSepoliaCore#METAc',
    ),
    googlc: normalizeAddress(
      baseMap['BaseSepoliaCore#GOOGLc'],
      'BaseSepoliaCore#GOOGLc',
    ),
    venue: normalizeAddress(
      process.env.MIRRORED_VENUE_ADDRESS ??
        baseMap['BaseSepoliaCore#MirroredB20Venue'],
      'MirroredB20Venue',
    ),
    treasury: normalizeAddress(
      process.env.HERMIT_TREASURY_ADDRESS ??
        baseMap['BaseSepoliaCore#HermitTreasury'],
      'HermitTreasury',
    ),
    triggerAdapter: normalizeAddress(
      process.env.REACTIVE_TRIGGER_ADAPTER_ADDRESS ??
        baseMap['BaseSepoliaCore#ReactiveTriggerAdapter'],
      'ReactiveTriggerAdapter',
    ),
    investAutomator: normalizeAddress(
      process.env.INVEST_AUTOMATOR_ADDRESS ??
        lasnaMap['LasnaAutomator#InvestAutomator'],
      'InvestAutomator',
    ),
  };
}

function formatEnvLines(addresses: DeployedAddresses): string[] {
  return [
    `HERMIT_TREASURY_ADDRESS=${addresses.treasury}`,
    `REACTIVE_TRIGGER_ADAPTER_ADDRESS=${addresses.triggerAdapter}`,
    `INVEST_AUTOMATOR_ADDRESS=${addresses.investAutomator}`,
    `MIRRORED_VENUE_ADDRESS=${addresses.venue}`,
  ];
}

function extractStockItems(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) {
    return payload as Record<string, unknown>[];
  }
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.tokens)) {
      return obj.tokens as Record<string, unknown>[];
    }
    if (Array.isArray(obj.data)) {
      return obj.data as Record<string, unknown>[];
    }
    if (Array.isArray(obj.assets)) {
      return obj.assets as Record<string, unknown>[];
    }
  }
  throw new Error(
    'Unexpected response shape from Coinbase tokenized-stocks API',
  );
}

function extractNextPageToken(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') {
    return undefined;
  }
  const token = (payload as Record<string, unknown>).next_page_token;
  return typeof token === 'string' && token.length > 0 ? token : undefined;
}

function scaleDecimalString(
  raw: unknown,
  decimals: number,
  label: string,
): bigint {
  if (raw === undefined || raw === null) {
    throw new Error(`Missing numeric value for ${label}`);
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(`Invalid positive number for ${label}: ${String(raw)}`);
  }
  const str = typeof raw === 'string' ? raw.trim() : num.toFixed(decimals);
  const normalized =
    str.includes('e') || str.includes('E') ? num.toFixed(decimals) : str;
  const [whole = '0', frac = ''] = normalized.split('.');
  const clamped = `${whole}.${frac.slice(0, decimals).padEnd(decimals, '0')}`;
  const scaled = parseUnits(clamped, decimals);
  if (scaled <= 0n) {
    throw new Error(`Scaled value must be positive for ${label}`);
  }
  return scaled;
}

async function fetchCoinbaseTrackedRecords(): Promise<
  Map<string, Record<string, unknown>>
> {
  const found = new Map<string, Record<string, unknown>>();
  const targetTickers = new Set(TRACKED_TICKERS.map((t) => t.toLowerCase()));
  let pageToken: string | undefined;

  for (let page = 0; page < MAX_STOCK_PAGES; page += 1) {
    const url = pageToken
      ? `${COINBASE_STOCKS_URL}&page_token=${encodeURIComponent(pageToken)}`
      : COINBASE_STOCKS_URL;
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Coinbase API failed with HTTP ${response.status}`);
    }

    const payload = await response.json();
    for (const item of extractStockItems(payload)) {
      const sym = String(item.symbol ?? item.ticker ?? '').toLowerCase();
      if (targetTickers.has(sym) && !found.has(sym)) {
        found.set(sym, item);
      }
    }

    if (found.size === targetTickers.size) {
      break;
    }
    pageToken = extractNextPageToken(payload);
    if (!pageToken) {
      break;
    }
  }

  return found;
}

async function fetchBaseMainnetBlock(): Promise<bigint> {
  const rpcRes = await fetch(BASE_MAINNET_RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'eth_blockNumber',
      params: [],
    }),
  });
  if (!rpcRes.ok) {
    throw new Error(`Base Mainnet RPC failed with HTTP ${rpcRes.status}`);
  }

  const rpcJson = (await rpcRes.json()) as { result?: string };
  if (!rpcJson.result) {
    throw new Error('Base Mainnet eth_blockNumber returned no result');
  }
  return BigInt(rpcJson.result);
}

async function fetchLiveMarketSnapshot(): Promise<{
  mainnetBlock: bigint;
  prices6Dec: bigint[];
  multipliers18Dec: bigint[];
}> {
  const [trackedMap, mainnetBlock] = await Promise.all([
    fetchCoinbaseTrackedRecords(),
    fetchBaseMainnetBlock(),
  ]);

  const prices6Dec: bigint[] = [];
  const multipliers18Dec: bigint[] = [];

  for (const ticker of TRACKED_TICKERS) {
    const item = trackedMap.get(ticker.toLowerCase());
    if (!item) {
      throw new Error(
        `Ticker ${ticker} missing from Coinbase tokenized-stocks API`,
      );
    }
    const rawPrice = item.nav_price ?? item.navPrice ?? item.price;
    prices6Dec.push(scaleDecimalString(rawPrice, 6, `${ticker}.nav_price`));
    const rawMult = item.multiplier;
    multipliers18Dec.push(
      rawMult !== undefined && rawMult !== null
        ? scaleDecimalString(rawMult, 18, `${ticker}.multiplier`)
        : WAD,
    );
  }

  return { mainnetBlock, prices6Dec, multipliers18Dec };
}

async function connectHardhatClients(): Promise<HardhatClients> {
  const { default: hre } = await import('hardhat');
  const baseConn = await hre.network.getOrCreate('baseSepolia');
  const lasnaConn = await hre.network.getOrCreate('reactiveLasna');

  const basePublic = await baseConn.viem.getPublicClient();
  const [baseWallet] = await baseConn.viem.getWalletClients();
  if (!baseWallet?.account) {
    throw new Error(
      'Missing Base Sepolia wallet account; set DEPLOYER_PRIVATE_KEY via Hardhat Keystore',
    );
  }

  const lasnaPublic = await lasnaConn.viem.getPublicClient();
  const [lasnaWallet] = await lasnaConn.viem.getWalletClients();
  if (!lasnaWallet?.account) {
    throw new Error(
      'Missing Reactive Lasna wallet account; set DEPLOYER_PRIVATE_KEY via Hardhat Keystore',
    );
  }

  return {
    basePublic: basePublic as unknown as PublicClient,
    baseWallet: baseWallet as unknown as WalletClient<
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
  };
}

async function wireTriggerAdapter(
  clients: HardhatClients,
  addresses: DeployedAddresses,
): Promise<StepOutcome> {
  const current = await clients.basePublic.readContract({
    address: addresses.triggerAdapter,
    abi: triggerAdapterAbi,
    functionName: 'investAutomator',
  });
  if (getAddress(current) === addresses.investAutomator) {
    return {
      status: 'skipped',
      detail: `investAutomator already set to ${addresses.investAutomator}`,
    };
  }

  const hash = await clients.baseWallet.writeContract({
    account: clients.baseWallet.account,
    chain: clients.baseWallet.chain,
    address: addresses.triggerAdapter,
    abi: triggerAdapterAbi,
    functionName: 'setInvestAutomator',
    args: [addresses.investAutomator],
  });
  await clients.basePublic.waitForTransactionReceipt({ hash });
  return {
    status: 'executed',
    detail: `setInvestAutomator(${addresses.investAutomator})`,
    txHash: hash,
  };
}

async function topUpNativeBalance(params: {
  publicClient: PublicClient;
  walletClient: WalletClient<Transport, Chain, Account>;
  targetAddress: Address;
  targetWei: bigint;
  symbol: string;
  useLasnaPriorityFee: boolean;
}): Promise<StepOutcome> {
  const current = await params.publicClient.getBalance({
    address: params.targetAddress,
  });
  if (current >= params.targetWei) {
    return {
      status: 'skipped',
      detail: `balance ${formatEther(current)} ${params.symbol} >= target ${formatEther(params.targetWei)}`,
    };
  }

  const diff = params.targetWei - current;
  let hash: Hex;
  if (params.useLasnaPriorityFee) {
    const fees = await params.publicClient.estimateFeesPerGas();
    hash = await params.walletClient.sendTransaction({
      account: params.walletClient.account,
      chain: params.walletClient.chain,
      to: params.targetAddress,
      value: diff,
      maxPriorityFeePerGas: 1n,
      maxFeePerGas: fees.maxFeePerGas ?? 1_000_000_000n,
    });
  } else {
    hash = await params.walletClient.sendTransaction({
      account: params.walletClient.account,
      chain: params.walletClient.chain,
      to: params.targetAddress,
      value: diff,
    });
  }

  await params.publicClient.waitForTransactionReceipt({ hash });
  return {
    status: 'executed',
    detail: `sent ${formatEther(diff)} ${params.symbol} to ${params.targetAddress}`,
    txHash: hash,
  };
}

async function seedVenueUsdc(
  clients: HardhatClients,
  addresses: DeployedAddresses,
  targetUsdc: bigint,
): Promise<StepOutcome> {
  const current = await clients.basePublic.readContract({
    address: addresses.usdc,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [addresses.venue],
  });
  if (current >= targetUsdc) {
    return {
      status: 'skipped',
      detail: `venue USDC ${formatUnits(current, 6)} >= target ${formatUnits(targetUsdc, 6)}`,
    };
  }

  const diff = targetUsdc - current;
  const deployer = clients.baseWallet.account.address;
  const deployerBalance = await clients.basePublic.readContract({
    address: addresses.usdc,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [deployer],
  });
  if (deployerBalance < diff) {
    throw new Error(
      `Insufficient Base Sepolia USDC on deployer ${deployer}: need ${formatUnits(diff, 6)} USDC, have ${formatUnits(deployerBalance, 6)} USDC`,
    );
  }

  const hash = await clients.baseWallet.writeContract({
    account: clients.baseWallet.account,
    chain: clients.baseWallet.chain,
    address: addresses.usdc,
    abi: erc20Abi,
    functionName: 'transfer',
    args: [addresses.venue, diff],
  });
  await clients.basePublic.waitForTransactionReceipt({ hash });
  return {
    status: 'executed',
    detail: `transferred ${formatUnits(diff, 6)} USDC to venue`,
    txHash: hash,
  };
}

async function syncAndCommitWeights(
  clients: HardhatClients,
  addresses: DeployedAddresses,
): Promise<{ syncPrices: StepOutcome; commitWeights: StepOutcome }> {
  const { mainnetBlock, prices6Dec, multipliers18Dec } =
    await fetchLiveMarketSnapshot();
  const assets = [
    addresses.nvdac,
    addresses.aaplc,
    addresses.metac,
    addresses.googlc,
  ];

  const syncHash = await clients.baseWallet.writeContract({
    account: clients.baseWallet.account,
    chain: clients.baseWallet.chain,
    address: addresses.venue,
    abi: venueAbi,
    functionName: 'syncPrices',
    args: [assets, prices6Dec, multipliers18Dec, mainnetBlock],
  });
  await clients.basePublic.waitForTransactionReceipt({ hash: syncHash });

  const thesisHash = keccak256(toBytes('hermit-day1-bootstrap-equal-weight'));
  const dataSnapshotHash = keccak256(
    toBytes(
      JSON.stringify({
        mainnetBlock: mainnetBlock.toString(),
        prices6Dec: prices6Dec.map(String),
      }),
    ),
  );
  const expiresAt = BigInt(Math.floor(Date.now() / 1000)) + ONE_DAY_SECONDS;

  const commitHash = await clients.baseWallet.writeContract({
    account: clients.baseWallet.account,
    chain: clients.baseWallet.chain,
    address: addresses.treasury,
    abi: treasuryAbi,
    functionName: 'commitWeights',
    args: [
      {
        assets,
        weightsBps: [...BOOTSTRAP_WEIGHTS_BPS],
        referencePrices: prices6Dec,
        thesisHash,
        dataSnapshotHash,
        mainnetBlockNumber: mainnetBlock,
        isMarketOpen: true,
        expiresAt,
        epoch: 0n,
      },
    ],
  });
  await clients.basePublic.waitForTransactionReceipt({ hash: commitHash });

  return {
    syncPrices: {
      status: 'executed',
      detail: `synced 4 B20 prices at Base Mainnet block ${mainnetBlock.toString()}`,
      txHash: syncHash,
    },
    commitWeights: {
      status: 'executed',
      detail: 'committed bootstrap weights [2500, 2500, 2000, 2000] bps',
      txHash: commitHash,
    },
  };
}

function runDryRun(addresses: DeployedAddresses, options: CliOptions): void {
  const envLines = formatEnvLines(addresses);
  const summary = {
    mode: 'dry-run',
    addresses,
    plannedSteps: [
      `1. Base Sepolia: ReactiveTriggerAdapter(${addresses.triggerAdapter}).setInvestAutomator(${addresses.investAutomator})`,
      `2. Base Sepolia: Top up ReactiveTriggerAdapter(${addresses.triggerAdapter}) to ${options.adapterEth} ETH`,
      `3. Reactive Lasna: Top up InvestAutomator(${addresses.investAutomator}) to ${options.automatorReact} REACT`,
      `4. Base Sepolia: Seed MirroredB20Venue(${addresses.venue}) to ${options.venueUsdc} USDC`,
      options.skipPrices
        ? '5. Skipped (--skip-prices): syncPrices + commitWeights'
        : '5. Base Sepolia: Fetch Coinbase B20 NAV/multipliers + Base Mainnet block, call syncPrices() & commitWeights([2500,2500,2000,2000])',
    ],
    envSnippet: envLines,
    nextCommand: `HERMIT_TREASURY_ADDRESS=${addresses.treasury} pnpm --filter @hermit/contracts onboard:tidepool`,
  };
  console.log(JSON.stringify(summary, null, 2));
}

async function main(): Promise<void> {
  const options = parseCliOptions(process.argv.slice(2));
  const addresses = resolveDeployedAddresses();

  if (options.dryRun) {
    runDryRun(addresses, options);
    return;
  }

  const adapterTargetWei = parseEther(options.adapterEth);
  const automatorTargetWei = parseEther(options.automatorReact);
  const venueTargetUsdc = parseUnits(options.venueUsdc, 6);

  const clients = await connectHardhatClients();
  const wireOutcome = await wireTriggerAdapter(clients, addresses);
  const adapterEthOutcome = await topUpNativeBalance({
    publicClient: clients.basePublic,
    walletClient: clients.baseWallet,
    targetAddress: addresses.triggerAdapter,
    targetWei: adapterTargetWei,
    symbol: 'ETH',
    useLasnaPriorityFee: false,
  });
  const automatorReactOutcome = await topUpNativeBalance({
    publicClient: clients.lasnaPublic,
    walletClient: clients.lasnaWallet,
    targetAddress: addresses.investAutomator,
    targetWei: automatorTargetWei,
    symbol: 'REACT',
    useLasnaPriorityFee: true,
  });
  const venueUsdcOutcome = await seedVenueUsdc(
    clients,
    addresses,
    venueTargetUsdc,
  );
  const priceOutcomes = options.skipPrices
    ? {
        syncPrices: { status: 'skipped', detail: '--skip-prices' },
        commitWeights: { status: 'skipped', detail: '--skip-prices' },
      }
    : await syncAndCommitWeights(clients, addresses);

  console.log(
    JSON.stringify(
      {
        mode: 'live',
        deployer: clients.baseWallet.account.address,
        addresses,
        steps: {
          wireTriggerAdapter: wireOutcome,
          topUpAdapterEth: adapterEthOutcome,
          topUpAutomatorReact: automatorReactOutcome,
          seedVenueUsdc: venueUsdcOutcome,
          syncPrices: priceOutcomes.syncPrices,
          commitWeights: priceOutcomes.commitWeights,
        },
        envSnippet: formatEnvLines(addresses),
        nextCommand: `HERMIT_TREASURY_ADDRESS=${addresses.treasury} pnpm --filter @hermit/contracts onboard:tidepool`,
      },
      null,
      2,
    ),
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`post-deploy-wire failed: ${message}`);
  process.exitCode = 1;
});
