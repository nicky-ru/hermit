import {
  agentRegistration,
  ERC8004_REPUTATION,
  reputationRegistryAbi,
} from '@hermit/base-stocks/erc8004';
import {
  decodeFunctionData,
  isAddressEqual,
  keccak256,
  parseTransaction,
  stringToHex,
} from 'viem';
import type { PaymentRecord, SignedFeedback } from './store.js';

export const profileImage =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="3" fill="#f9f7f3"/><path d="M6 12c0-3 2.5-5 6-5s6 2 6 5v3c0 2-2.7 3-6 3s-6-1-6-3v-3Zm0 2-4-2V8m16 6 4-2V8M2 8V6m0 2 2-2m18 2V6m0 2-2-2M8 17l-3 3m11-3 3 3M10 10h.01M14 10h.01" fill="none" stroke="#a83c17" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

export function registrationDocument(
  publicUrl: string,
  metadataUrl: string,
  agentId?: string,
) {
  return {
    ...agentRegistration(publicUrl, agentId),
    image: new URL('/.well-known/hermit.svg', metadataUrl).href,
  };
}

export function feedbackDocument(
  purchase: PaymentRecord,
  agentId: string,
  value: number,
  endpoint: string,
) {
  const chainId = purchase.settlement.network.split(':')[1];
  return {
    agentRegistry:
      agentRegistration(new URL(endpoint).origin, agentId).registrations[0]
        ?.agentRegistry ?? null,
    agentId: Number(agentId),
    clientAddress: `eip155:84532:${purchase.fromAddress}`,
    createdAt: purchase.receivedAt,
    value,
    valueDecimals: 0,
    tag1: 'starred',
    endpoint,
    proofOfPayment: {
      chainId,
      txHash: purchase.settlement.transaction,
      fromAddress: purchase.fromAddress,
      toAddress: purchase.toAddress,
    },
  };
}

export function attestLegacyFeedback(
  purchase: PaymentRecord,
  signed: SignedFeedback,
) {
  const raw = parseTransaction(
    signed.serialized as Parameters<typeof parseTransaction>[0],
  );
  if (
    !raw.data ||
    !raw.to ||
    !isAddressEqual(raw.to, ERC8004_REPUTATION) ||
    keccak256(signed.serialized) !== signed.hash
  )
    throw new Error(
      'Legacy feedback transaction does not match its saved hash or registry',
    );
  const decoded = decodeFunctionData({
    abi: reputationRegistryAbi,
    data: raw.data,
  });
  if (decoded.functionName !== 'giveFeedback')
    throw new Error('Unexpected legacy feedback call');
  const [agent, value, decimals, tag, , endpoint, uri, hash] = decoded.args;
  const rating = Number(value);
  const json = JSON.stringify(
    feedbackDocument(purchase, agent.toString(), rating, endpoint),
  );
  if (
    agent > BigInt(Number.MAX_SAFE_INTEGER) ||
    rating < 0 ||
    rating > 100 ||
    decimals !== 0 ||
    tag !== 'starred' ||
    keccak256(stringToHex(json)) !== hash
  )
    throw new Error(
      'Could not recover exact legacy feedback bytes from the backup',
    );
  return { rating, uri, json };
}
