import {
  erc20Abi,
  type Hex,
  isAddressEqual,
  parseAbi,
  parseAbiItem,
  parseEventLogs,
  type TransactionReceipt,
} from 'viem';
import type { CheckoutIntent } from './store.js';
import type { Payments } from './x402-facilitator.js';

const authorizationUsed = parseAbiItem(
  'event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)',
);
const authorizationAbi = parseAbi([
  'function authorizationState(address authorizer, bytes32 nonce) view returns (bool)',
]);
type Authorization = NonNullable<CheckoutIntent['authorization']>;
export type SettlementReader = NonNullable<ReturnType<Payments['reader']>>;

function confirmsTransfer(
  receipt: TransactionReceipt,
  { terms, from, nonce }: Authorization,
) {
  const logs = receipt.logs.filter((log) =>
    isAddressEqual(log.address, terms.asset as Hex),
  );
  const used = parseEventLogs({ abi: [authorizationUsed], logs }).some(
    ({ args }) =>
      isAddressEqual(args.authorizer, from as Hex) &&
      args.nonce.toLowerCase() === nonce.toLowerCase(),
  );
  const transferred = parseEventLogs({
    abi: erc20Abi,
    eventName: 'Transfer',
    logs,
  }).some(
    ({ args }) =>
      isAddressEqual(args.from, from as Hex) &&
      isAddressEqual(args.to, terms.payTo as Hex) &&
      args.value === BigInt(terms.amount),
  );
  return receipt.status === 'success' && used && transferred;
}

type Recovery =
  | { status: 'confirmed'; hash: Hex }
  | { status: 'pending'; scanFrom?: string }
  | { status: 'unused' }
  | { status: 'failed'; error: string };

export async function recoverSettlement(
  reader: SettlementReader,
  authorization: Authorization,
  scanFrom: string,
  hash?: Hex,
): Promise<Recovery> {
  try {
    if (hash) {
      const receipt = await reader
        .getTransactionReceipt({ hash })
        .catch(() => undefined);
      if (receipt?.status === 'success') {
        return confirmsTransfer(receipt, authorization)
          ? { status: 'confirmed', hash }
          : {
              status: 'failed',
              error: 'Settlement receipt did not show the expected transfer',
            };
      }
    }

    const head = await reader.getBlock({ blockTag: 'latest' });
    const expired = head.timestamp >= BigInt(authorization.validBefore);
    const { terms, from, nonce } = authorization;
    const used = await reader.readContract({
      address: terms.asset as Hex,
      abi: authorizationAbi,
      functionName: 'authorizationState',
      args: [from as Hex, nonce],
      blockNumber: head.number,
    });
    if (!used) {
      if (expired)
        return { status: 'failed', error: 'Payment authorization expired' };
      return hash ? { status: 'pending' } : { status: 'unused' };
    }

    // A used nonce can also be a cancellation. Require both events in one successful receipt.
    let fromBlock = BigInt(scanFrom);
    const searchableHead = head.number;
    for (let page = 0; page < 5 && fromBlock <= searchableHead; page++) {
      const toBlock =
        fromBlock + 199n < searchableHead ? fromBlock + 199n : searchableHead;
      const events = await reader.getLogs({
        address: terms.asset as Hex,
        event: authorizationUsed,
        args: { authorizer: from as Hex, nonce },
        fromBlock,
        toBlock,
        strict: true,
      });
      const log = events[0];
      if (log) {
        const receipt = await reader.getTransactionReceipt({
          hash: log.transactionHash,
        });
        return confirmsTransfer(receipt, authorization)
          ? { status: 'confirmed', hash: log.transactionHash }
          : {
              status: 'failed',
              error: 'Settlement receipt did not show the expected transfer',
            };
      }
      // Keep the last few blocks in the search window until the provider has caught up.
      if (toBlock === searchableHead)
        return { status: 'pending', scanFrom: fromBlock.toString() };
      fromBlock = toBlock + 1n;
    }
    return { status: 'pending', scanFrom: fromBlock.toString() };
  } catch {
    return { status: 'pending' };
  }
}
