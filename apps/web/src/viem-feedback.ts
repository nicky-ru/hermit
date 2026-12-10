import { createClient, type Hex, http } from 'viem';
import { waitForTransactionReceipt } from 'viem/actions';
import { baseSepolia } from 'viem/chains';

const client = createClient({
  chain: baseSepolia,
  transport: http(undefined, { timeout: 6_000, retryCount: 1 }),
});

export const waitForFeedback = (hash: Hex) =>
  waitForTransactionReceipt(client, { hash, timeout: 30_000 });
