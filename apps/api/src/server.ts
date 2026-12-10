import {
  createModel,
  PROVIDER_KEY_NAMES,
  strategySpecSchema,
} from '@hermit/agent-core';
import {
  createAerodromeReader,
  ERC8004_IDENTITY,
  ERC8004_REPUTATION,
  identityRegistryAbi,
  loadTidepoolConfig,
  reputationRegistryAbi,
} from '@hermit/base-stocks';
import strategyJson from '@hermit/base-stocks/strategy.default.json' with {
  type: 'json',
};
import { createPublicClient, getAddress, type Hex, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base } from 'viem/chains';
import { createApp } from './app.js';
import { type ApiEnv, parseApiEnv } from './env.js';
import { makeFeedbackSender } from './feedback.js';
import { createResearch } from './research.js';
import { openStore } from './store.js';
import { createTreasury, indexReactiveHistory } from './treasury.js';
import { createPaymentWallets, createX402 } from './x402-facilitator.js';

export async function createRuntime(env: ApiEnv) {
  const spec = strategySpecSchema.parse(strategyJson);
  const treasuryAddress = getAddress(env.HERMIT_TREASURY_ADDRESS);
  const venue = getAddress(env.MIRRORED_VENUE_ADDRESS);
  const tidepool = loadTidepoolConfig(env.TIDEPOOL_PROFILE);
  const wallets = createPaymentWallets({
    key: env.BRAIN_PRIVATE_KEY as Hex,
    baseRpc: env.BASE_SEPOLIA_RPC_URL,
    unichainRpc: env.UNICHAIN_SEPOLIA_RPC_URL,
  });
  const payments = await createX402({
    wallets,
    base: { usdc: tidepool.baseSepolia.usdc, recipient: treasuryAddress },
    unichain: {
      usdc: tidepool.unichainSepolia.usdc,
      recipient: getAddress(env.UNI_VAULT_ADDRESS),
    },
    ...(env.DEMO_BUYER_PRIVATE_KEY
      ? { demoBuyerKey: env.DEMO_BUYER_PRIVATE_KEY as Hex }
      : {}),
  });
  const store = openStore(env.SQLITE_PATH);
  try {
    const treasury = createTreasury({
      wallets,
      treasury: treasuryAddress,
      venue,
      tidepool,
      builderCode: env.BASE_BUILDER_CODE,
      store,
      ...(env.BASE_PROOF_START_BLOCK !== undefined
        ? { proofStartBlock: BigInt(env.BASE_PROOF_START_BLOCK) }
        : {}),
    });
    const aerodrome = createAerodromeReader(
      createPublicClient({
        chain: base,
        transport: http(env.BASE_MAINNET_RPC_URL, {
          timeout: 8000,
          retryCount: 1,
        }),
      }),
    );
    const model = createModel(
      env.HERMIT_LLM_PROVIDER,
      env.HERMIT_LLM_MODEL,
      env[PROVIDER_KEY_NAMES[env.HERMIT_LLM_PROVIDER]] ?? '',
    );
    const research = createResearch({
      spec,
      model,
      aerodrome,
      store,
      treasury,
      proofUrl: new URL('/api/proof', env.PUBLIC_BASE_URL).href,
    });
    const identityId = env.ERC8004_AGENT_ID;
    const app = await createApp({
      publicUrl: env.PUBLIC_BASE_URL,
      basket: spec.basket,
      research,
      payments,
      store,
      ...(env.DEMO_BUYER_PRIVATE_KEY
        ? {
            submitFeedback: makeFeedbackSender({
              key: env.DEMO_BUYER_PRIVATE_KEY as Hex,
              rpc: env.BASE_SEPOLIA_RPC_URL,
              client: wallets.basePublic,
              store,
            }),
          }
        : {}),
      ...(identityId === undefined
        ? {}
        : {
            agentId: identityId,
            async readIdentity() {
              const agentId = BigInt(identityId);
              const client = wallets.basePublic;
              const [agentWallet, tokenUri] = await client.multicall({
                allowFailure: false,
                contracts: [
                  {
                    address: ERC8004_IDENTITY,
                    abi: identityRegistryAbi,
                    functionName: 'getAgentWallet',
                    args: [agentId],
                  },
                  {
                    address: ERC8004_IDENTITY,
                    abi: identityRegistryAbi,
                    functionName: 'tokenURI',
                    args: [agentId],
                  },
                ],
              });
              if (
                tokenUri !==
                new URL(
                  '/.well-known/agent-registration.json',
                  env.PUBLIC_BASE_URL,
                ).href
              )
                return null;
              const buyer = env.DEMO_BUYER_PRIVATE_KEY;
              const addresses = buyer
                ? [privateKeyToAccount(buyer as Hex).address]
                : [];
              const summary = addresses.length
                ? await client
                    .readContract({
                      address: ERC8004_REPUTATION,
                      abi: reputationRegistryAbi,
                      functionName: 'getSummary',
                      args: [agentId, addresses, 'starred', ''],
                    })
                    .catch(() => null)
                : null;
              return {
                agentWallet,
                tokenUri,
                demoBuyerFeedback: summary && {
                  count: summary[0].toString(),
                  value: summary[1].toString(),
                  decimals: summary[2],
                },
              };
            },
          }),
    });
    let maintenance: Promise<unknown> = Promise.resolve();
    let running = false;
    const automator = env.INVEST_AUTOMATOR_ADDRESS
      ? getAddress(env.INVEST_AUTOMATOR_ADDRESS)
      : undefined;
    function maintain() {
      if (running) return;
      running = true;
      maintenance = Promise.allSettled([
        Promise.resolve().then(() =>
          store.pruneExpiredAuthorizations(Math.floor(Date.now() / 1000)),
        ),
        research.snapshot(),
        treasury.indexHistory(),
        ...(automator
          ? [
              indexReactiveHistory({
                rpc: env.REACTIVE_LASNA_RPC_URL,
                automator,
                store,
              }),
            ]
          : []),
      ]).finally(() => {
        running = false;
      });
    }
    maintain();
    const timer = setInterval(maintain, 60_000).unref();
    return {
      app,
      async close() {
        clearInterval(timer);
        await maintenance;
        store.close();
      },
    };
  } catch (error) {
    store.close();
    throw error;
  }
}

if (import.meta.main) {
  try {
    const env = parseApiEnv(process.env);
    const runtime = await createRuntime(env);
    const server = runtime.app.listen(env.PORT, '127.0.0.1', () => {
      console.info(`Hermit API listening on port ${env.PORT}`);
    });
    const stop = () =>
      server.close(() => {
        void runtime.close();
      });
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
  } catch {
    console.error(
      'Hermit API failed to start. Check the required environment variables and Tidepool profile.',
    );
    process.exitCode = 1;
  }
}
