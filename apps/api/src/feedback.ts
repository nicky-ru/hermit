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
  let tail = Promise.resolve();

  async function broadcast(
    signed: NonNullable<ReturnType<Store['feedbackSubmission']>>,
  ) {
    try {
      await wallet.sendRawTransaction({
        serializedTransaction: signed.serialized,
      });
    } catch {
      // A duplicate or an ambiguous broadcast can already be visible to the node.
      const observed = await client
        .getTransaction({ hash: signed.hash })
        .catch(() => null);
      if (!observed)
        throw new ApiError(
          503,
          'Feedback broadcast is pending. Retry the same rating.',
        );
    }
    return signed.hash;
  }

  function submit({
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
  }) {
    if (payer.toLowerCase() !== account.address.toLowerCase())
      throw new ApiError(403, 'Only the demo payer can use one-click feedback');
    const job = tail.then(async () => {
      const saved = store.feedbackSubmission(paymentId);
      if (saved) return broadcast(saved);
      const latest = store.latestFeedbackSubmission();
      const pendingNonce = () =>
        client.getTransactionCount({
          address: account.address,
          blockTag: 'pending',
        });
      let nonce = await pendingNonce();
      if (latest && nonce <= latest.nonce) {
        await broadcast(latest);
        nonce = await pendingNonce();
        if (nonce <= latest.nonce)
          throw new ApiError(
            503,
            'Earlier feedback is pending on Base Sepolia',
          );
      }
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
      const transaction = await wallet.prepareTransactionRequest({
        to: ERC8004_REPUTATION,
        nonce,
        data: encodeFunctionData({
          abi: reputationRegistryAbi,
          functionName: 'giveFeedback',
          args,
        }),
      });
      const serialized = await wallet.signTransaction(transaction);
      const hash = keccak256(serialized);
      const signed = { hash, serialized, nonce };
      store.saveFeedbackSubmission(paymentId, signed);
      return broadcast(signed);
    });
    tail = job.then(
      () => undefined,
      () => undefined,
    );
    return job;
  }

  return submit;
}
