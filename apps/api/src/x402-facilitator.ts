import { x402Client } from '@x402/core/client';
import { x402Facilitator } from '@x402/core/facilitator';
import { x402ResourceServer } from '@x402/core/server';
import type { Network } from '@x402/core/types';
import { toFacilitatorEvmSigner } from '@x402/evm';
import { ExactEvmScheme as ClientExact } from '@x402/evm/exact/client';
import { ExactEvmScheme as FacilitatorExact } from '@x402/evm/exact/facilitator';
import { ExactEvmScheme as ServerExact } from '@x402/evm/exact/server';
import {
  type Address,
  createPublicClient,
  createWalletClient,
  type Hex,
  http,
} from 'viem';
import { nonceManager, privateKeyToAccount } from 'viem/accounts';
import { baseSepolia, unichainSepolia } from 'viem/chains';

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
  const account = privateKeyToAccount(input.key, { nonceManager });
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
}) {
  const { wallets } = input;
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

  for (const { network, wallet, reader } of rails) {
    const signer = toFacilitatorEvmSigner(
      {
        address: wallets.account.address,
        readContract: reader.readContract,
        verifyTypedData: (args) =>
          reader.verifyTypedData(
            args as Parameters<typeof reader.verifyTypedData>[0],
          ),
        getCode: reader.getCode,
        writeContract: wallet.writeContract,
        sendTransaction: wallet.sendTransaction,
        waitForTransactionReceipt: reader.waitForTransactionReceipt,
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
    buyer,
    requirements,
    reader: (network: Network) =>
      rails.find((rail) => rail.network === network)?.reader,
  };
}

export type Payments = Pick<
  Awaited<ReturnType<typeof createX402>>,
  'server' | 'buyer' | 'requirements' | 'reader'
>;
