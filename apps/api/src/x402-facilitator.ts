import { AsyncLocalStorage } from 'node:async_hooks';
import { x402Client } from '@x402/core/client';
import { x402Facilitator } from '@x402/core/facilitator';
import { x402ResourceServer } from '@x402/core/server';
import type {
  Network,
  PaymentPayload,
  PaymentRequirements,
} from '@x402/core/types';
import { toFacilitatorEvmSigner } from '@x402/evm';
import { ExactEvmScheme as ClientExact } from '@x402/evm/exact/client';
import { ExactEvmScheme as FacilitatorExact } from '@x402/evm/exact/facilitator';
import { ExactEvmScheme as ServerExact } from '@x402/evm/exact/server';
import {
  type Address,
  concatHex,
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  type Hex,
  http,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia, unichainSepolia } from 'viem/chains';

import type { Store } from './store.js';
import { transactionJournal } from './transactions.js';

export const baseNetwork = 'eip155:84532';
export const unichainNetwork = 'eip155:1301';
export const networks = {
  'base-sepolia': baseNetwork,
  'unichain-sepolia': unichainNetwork,
} as const;

export function createPaymentWallets(input: {
  key: Hex;
  baseRpc: string;
  unichainRpc: string;
}) {
  const account = privateKeyToAccount(input.key);
  const makeWallet = (
    chain: typeof baseSepolia | typeof unichainSepolia,
    url: string,
  ) =>
    createWalletClient({
      account,
      chain,
      transport: http(url, { timeout: 8000 }),
    });
  return {
    account,
    base: makeWallet(baseSepolia, input.baseRpc),
    unichain: makeWallet(unichainSepolia, input.unichainRpc),
    basePublic: createPublicClient({
      chain: baseSepolia,
      transport: http(input.baseRpc),
    }),
    unichainPublic: createPublicClient({
      chain: unichainSepolia,
      transport: http(input.unichainRpc),
    }),
  };
}

export async function createX402(input: {
  wallets: ReturnType<typeof createPaymentWallets>;
  base: { usdc: Address; recipient: Address };
  unichain: { usdc: Address; recipient: Address };
  demoBuyerKey?: Hex;
  store?: Store;
  timing?: (event: Record<string, unknown>) => void;
}) {
  const { wallets, store } = input;
  const paymentContext = new AsyncLocalStorage<string>();
  const facilitator = new x402Facilitator();
  const rails = [
    {
      network: baseNetwork,
      ...input.base,
      wallet: wallets.base,
      reader: wallets.basePublic,
    },
    {
      network: unichainNetwork,
      ...input.unichain,
      wallet: wallets.unichain,
      reader: wallets.unichainPublic,
    },
  ] as const;

  const journals = rails.map(
    ({ wallet, reader }) => store && transactionJournal(store, wallet, reader),
  );
  for (const [index, { network, wallet, reader }] of rails.entries()) {
    const journal = journals[index];
    function operation(step: string) {
      const id = paymentContext.getStore();
      if (!id) throw new Error('Missing durable settlement operation');
      return `payment:${id}:${step}`;
    }
    async function timed<T>(stage: string, run: () => Promise<T>) {
      const start = performance.now();
      const id = paymentContext.getStore();
      try {
        return await run();
      } finally {
        input.timing?.({
          stage,
          id,
          network,
          elapsedMs: performance.now() - start,
        });
      }
    }
    const signer = toFacilitatorEvmSigner(
      {
        address: wallets.account.address,
        readContract: reader.readContract,
        verifyTypedData: (args) =>
          reader.verifyTypedData(
            args as Parameters<typeof reader.verifyTypedData>[0],
          ),
        getCode: reader.getCode,
        writeContract: (request) =>
          timed('settlement_send', () => {
            if (!journal) return wallet.writeContract(request);
            const data = encodeFunctionData(request);
            return journal.send(operation('settle'), {
              to: request.address,
              data: request.dataSuffix
                ? concatHex([data, request.dataSuffix])
                : data,
            });
          }),
        sendTransaction: journal
          ? (request) => {
              if (!request.to || !request.data)
                throw new Error('Invalid deployment request');
              return journal.send(operation('deploy'), {
                to: request.to,
                data: request.data,
              });
            }
          : wallet.sendTransaction,
        waitForTransactionReceipt: (request) =>
          timed('settlement_receipt_wait', () =>
            reader.waitForTransactionReceipt(request),
          ),
      },
      { confirmationTimeoutMs: 30_000 },
    );
    facilitator.register(network, new FacilitatorExact(signer));
  }

  const server = new x402ResourceServer({
    getSupported: async () => {
      const supported = facilitator.getSupported();
      return {
        ...supported,
        kinds: supported.kinds.flatMap((kind) => {
          const rail = rails.find(({ network }) => network === kind.network);
          return rail ? [{ ...kind, network: rail.network }] : [];
        }),
      };
    },
    verify: facilitator.verify.bind(facilitator),
    settle: facilitator.settle.bind(facilitator),
  });

  const buyerAccount = input.demoBuyerKey
    ? privateKeyToAccount(input.demoBuyerKey)
    : undefined;
  const buyer = buyerAccount
    ? x402Client.fromConfig({
        schemes: rails.map(({ network }) => ({
          network,
          client: new ClientExact(buyerAccount),
        })),
        spendControls: {
          maxAmountPerPayment: '$0.25',
          allowedAssets: rails.map(({ network, usdc }) => ({
            network,
            asset: usdc,
            maxAmountPerPayment: '250000',
          })),
        },
      })
    : undefined;
  for (const { network } of rails) server.register(network, new ServerExact());
  await server.initialize();

  async function requirements(amount: string) {
    return server.buildPaymentRequirementsFromOptions(
      rails.map(({ network, usdc, recipient }) => ({
        scheme: 'exact',
        network,
        payTo: recipient,
        maxTimeoutSeconds: 180,
        price: {
          amount,
          asset: usdc,
          extra: { name: 'USDC', version: '2', assetTransferMethod: 'eip3009' },
        },
      })),
      undefined,
    );
  }

  return {
    server,
    settle: (payload: PaymentPayload, terms: PaymentRequirements, id: string) =>
      paymentContext.run(id, () => server.settlePayment(payload, terms)),
    async drain() {
      const results = await Promise.allSettled(
        journals.map((journal) => journal?.drain()),
      );
      if (results.some((result) => result.status === 'rejected'))
        throw new Error('Payment transaction recovery is pending');
    },
    buyer,
    requirements,
    reader: (network: Network) =>
      rails.find((rail) => rail.network === network)?.reader,
  };
}

export type Payments = Pick<
  Awaited<ReturnType<typeof createX402>>,
  'server' | 'buyer' | 'requirements' | 'reader'
> & { settle?: Awaited<ReturnType<typeof createX402>>['settle'] };
