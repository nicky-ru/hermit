import {
  ERC8004_IDENTITY,
  ERC8004_REPUTATION,
  identityRegistryAbi,
  reputationRegistryAbi,
} from '@hermit/base-stocks';
import {
  createWalletClient,
  encodeFunctionData,
  type Hex,
  http,
  keccak256,
  stringToHex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';
import { ApiError } from './checkout.js';
import type { Store } from './store.js';
import { transactionJournal } from './transactions.js';
import type { createPaymentWallets } from './x402-facilitator.js';

export function makeFeedbackSender({
  key,
  rpc,
  client,
  store,
}: {
  key: Hex;
  rpc: string;
  client: ReturnType<typeof createPaymentWallets>['basePublic'];
  store: Store;
}) {
  const account = privateKeyToAccount(key);
  const wallet = createWalletClient({
    account,
    chain: baseSepolia,
    transport: http(rpc, { timeout: 8_000, retryCount: 0 }),
  });
  const journal = transactionJournal(store, wallet, client);

  return async ({
    paymentId,
    payer,
    agentId,
    value,
    endpoint,
    uri,
    registrationUri,
    json,
  }: {
    paymentId: string;
    payer: string;
    agentId: bigint;
    value: number;
    endpoint: string;
    uri: string;
    registrationUri: string;
    json: string;
  }) => {
    if (payer.toLowerCase() !== account.address.toLowerCase())
      throw new ApiError(403, 'Only the demo payer can use one-click feedback');
    const saved = await store.feedbackSubmission(paymentId);
    if (saved) {
      const receipt = await client
        .getTransactionReceipt({ hash: saved.hash })
        .catch(() => undefined);
      if (receipt?.status === 'success') return saved.hash;
      throw new ApiError(
        503,
        'Legacy feedback requires transaction reconciliation',
      );
    }
    const operation = `feedback:${paymentId}`;
    const signed = await store.signedTransaction(operation);
    if (signed) return journal.broadcast(signed);

    const tokenUri = await client.readContract({
      address: ERC8004_IDENTITY,
      abi: identityRegistryAbi,
      functionName: 'tokenURI',
      args: [agentId],
    });
    if (tokenUri !== registrationUri)
      throw new ApiError(
        503,
        'Agent registration URI does not match this deployment',
      );
    const args = [
      agentId,
      BigInt(value),
      0,
      'starred',
      '',
      endpoint,
      uri,
      keccak256(stringToHex(json)),
    ] as const;
    await client.simulateContract({
      address: ERC8004_REPUTATION,
      abi: reputationRegistryAbi,
      account,
      functionName: 'giveFeedback',
      args,
    });
    return journal.send(operation, {
      to: ERC8004_REPUTATION,
      data: encodeFunctionData({
        abi: reputationRegistryAbi,
        functionName: 'giveFeedback',
        args,
      }),
    });
  };
}
