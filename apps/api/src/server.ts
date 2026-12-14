import { randomUUID } from 'node:crypto';
import {
  createModel,
  PROVIDER_KEY_NAMES,
  strategySpecSchema,
} from '@hermit/agent-core';
import {
  createAerodromeReader,
  createExecutionQuotes,
  createExternalEvidence,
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
import { isAuthorizedCronRequest } from '../maintain.js';
import { createApp } from './app.js';
import { createCheckout } from './checkout.js';
import { type ApiEnv, parseApiEnv, writesAllowed } from './env.js';
import { makeFeedbackSender } from './feedback.js';
import { openPostgres } from './postgres.js';
import { matchesRegistrationUri } from './registration.js';
import { createResearch } from './research.js';
import { openStore } from './store.js';
import { transactionJournal } from './transactions.js';
import { createTreasury, indexReactiveHistory } from './treasury.js';
import { createUnichainExecution } from './unichain-execution.js';
import { createPaymentWallets, createX402 } from './x402-facilitator.js';

export async function createRuntime(
  env: ApiEnv,
  options: {
    requireUnichainUpdate?: boolean;
    requireUnichainToolCall?: boolean;
  } = {},
) {
  const spec = strategySpecSchema.parse(strategyJson);
  const treasuryAddress = getAddress(env.HERMIT_TREASURY_ADDRESS);
  const unichainVault = getAddress(env.UNI_VAULT_ADDRESS);
  const venue = getAddress(env.MIRRORED_VENUE_ADDRESS);
  const tidepool = loadTidepoolConfig(env.TIDEPOOL_PROFILE);
  const wallets = createPaymentWallets({
    key: env.BRAIN_PRIVATE_KEY as Hex,
    baseRpc: env.BASE_SEPOLIA_RPC_URL,
    unichainRpc: env.UNICHAIN_SEPOLIA_RPC_URL,
  });
  const store = env.DATABASE_URL
    ? await openPostgres(env.DATABASE_URL, env.HERMIT_DB_SCOPE)
    : openStore(env.SQLITE_PATH);
  const writesEnabled = writesAllowed(env);
  const metadataUrl = env.ERC8004_METADATA_ORIGIN ?? env.PUBLIC_BASE_URL;
  const timing = (event: Record<string, unknown>) =>
    console.info('Hermit timing', event);
  try {
    const payments = await createX402({
      store,
      wallets,
      timing,
      base: { usdc: tidepool.baseSepolia.usdc, recipient: treasuryAddress },
      unichain: {
        usdc: tidepool.unichainSepolia.usdc,
        recipient: unichainVault,
      },
      ...(writesEnabled && env.DEMO_BUYER_PRIVATE_KEY
        ? { demoBuyerKey: env.DEMO_BUYER_PRIVATE_KEY as Hex }
        : {}),
    });

    const treasury = createTreasury({
      wallets,
      treasury: treasuryAddress,
      venue,
      tidepool,
      transactions: transactionJournal(store, wallets.base, wallets.basePublic),
      builderCode: env.BASE_BUILDER_CODE,
      store,
      ...(env.BASE_PROOF_START_BLOCK !== undefined
        ? { proofStartBlock: BigInt(env.BASE_PROOF_START_BLOCK) }
        : {}),
    });
    const baseMainnet = createPublicClient({
      chain: base,
      transport: http(env.BASE_MAINNET_RPC_URL, {
        timeout: 8000,
        retryCount: 1,
      }),
    });
    const aerodrome = createAerodromeReader(baseMainnet);
    const providerKey = env[PROVIDER_KEY_NAMES[env.HERMIT_LLM_PROVIDER]];
    const model =
      writesEnabled && providerKey
        ? createModel(
            env.HERMIT_LLM_PROVIDER,
            env.HERMIT_LLM_MODEL,
            providerKey,
          )
        : undefined;
    const externalEvidence = createExternalEvidence({
      ...(env.MASSIVE_API_KEY ? { massiveApiKey: env.MASSIVE_API_KEY } : {}),
      quotes: env.HERMIT_MASSIVE_QUOTES === '1',
      news: env.HERMIT_BENZINGA_NEWS === '1',
      earnings: env.HERMIT_BENZINGA_EARNINGS === '1',
      ...(env.HERMIT_SEC_USER_AGENT
        ? { secUserAgent: env.HERMIT_SEC_USER_AGENT }
        : {}),
    });
    const research = createResearch({
      spec,
      timing,
      externalEvidence,
      ...(externalEvidence.news ? { news: externalEvidence.news } : {}),
      ...(model ? { model } : {}),
      aerodrome,
      executionQuotes: createExecutionQuotes(baseMainnet),
      store,
      treasury,
      ...(options.requireUnichainToolCall
        ? { requiredTool: 'inspectPoolDepth' }
        : {}),
      proofUrl: new URL('/api/proof', env.PUBLIC_BASE_URL).href,
    });
    const identityId = env.ERC8004_AGENT_ID;
    const automator = env.INVEST_AUTOMATOR_ADDRESS
      ? getAddress(env.INVEST_AUTOMATOR_ADDRESS)
      : undefined;
    const checkout = createCheckout({
      research,
      payments,
      store,
      timing,
      requireUnichainUpdate:
        options.requireUnichainUpdate === true ||
        options.requireUnichainToolCall === true,
      requireUnichainToolCall: options.requireUnichainToolCall ?? false,
      unichainExecution: createUnichainExecution({
        store,
        profile: tidepool,
        treasury: treasuryAddress,
        vault: unichainVault,
        base: wallets.basePublic,
        rpc: env.REACTIVE_LASNA_RPC_URL,
        ...(automator ? { automator } : {}),
        ...(writesEnabled && env.TIDEPOOL_SWEEP_PRIVATE_KEY
          ? { key: env.TIDEPOOL_SWEEP_PRIVATE_KEY as Hex }
          : {}),
      }),
    });
    const app = await createApp({
      checkout,
      timing,
      writesEnabled,
      metadataUrl,
      feedbackUrl: env.ERC8004_FEEDBACK_ORIGIN ?? env.PUBLIC_BASE_URL,
      vercelIngress:
        env.VERCEL_ENV === 'preview' || env.VERCEL_ENV === 'production',
      publicUrl: env.PUBLIC_BASE_URL,
      basket: spec.basket,
      research,
      payments,
      store,
      ...(writesEnabled && env.DEMO_BUYER_PRIVATE_KEY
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
                !matchesRegistrationUri(
                  tokenUri,
                  env.PUBLIC_BASE_URL,
                  metadataUrl,
                )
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
    const feedbackJournal =
      env.DEMO_BUYER_PRIVATE_KEY &&
      transactionJournal(
        store,
        createPaymentWallets({
          key: env.DEMO_BUYER_PRIVATE_KEY as Hex,
          baseRpc: env.BASE_SEPOLIA_RPC_URL,
          unichainRpc: env.UNICHAIN_SEPOLIA_RPC_URL,
        }).base,
        wallets.basePublic,
      );
    const maintain = async () => {
      if (env.HERMIT_MAINTENANCE_ENABLED === '0') return;
      const owner = randomUUID();
      if (!(await store.claim('maintenance', owner, 120))) return;
      try {
        const results = await Promise.allSettled([
          store.pruneExpiredAuthorizations(Math.floor(Date.now() / 1000)),
          research.grade(),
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
          ...(writesEnabled
            ? [
                checkout.maintain(),
                payments.drain(),
                feedbackJournal ? feedbackJournal.drain() : undefined,
              ]
            : []),
        ]);
        if (results.some((result) => result.status === 'rejected'))
          throw new Error('A maintenance task did not finish');
      } finally {
        await store.release('maintenance', owner);
      }
    };
    app.post('/api/internal/maintain', async (req, res) => {
      if (!isAuthorizedCronRequest(req.get('authorization'), env.CRON_SECRET)) {
        res
          .set('Cache-Control', 'no-store')
          .status(401)
          .json({ error: 'Unauthorized' });
        return;
      }
      try {
        await maintain();
        res.set('Cache-Control', 'no-store').status(200).json({ ok: true });
      } catch {
        res
          .set('Cache-Control', 'no-store')
          .status(500)
          .json({ error: 'Maintenance failed' });
      }
    });
    return {
      app,
      prepareUnichainDemo: checkout.prepareUnichainDemo,
      maintain,
      close: () => store.close(),
    };
  } catch (error) {
    await store.close();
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
