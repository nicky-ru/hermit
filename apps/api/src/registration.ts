import { readFileSync } from 'node:fs';
import {
  agentRegistration,
  ERC8004_IDENTITY,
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

const logo = readFileSync(
  new URL('./assets/hermit-logo.png', import.meta.url),
  'base64',
);
export const profileImage = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192"><image width="192" height="192" href="data:image/png;base64,${logo}"/></svg>`;

export function registrationDocument(
  publicUrl: string,
  metadataUrl: string,
  agentId?: string,
  basket?: readonly string[],
) {
  return {
    ...agentRegistration(publicUrl, agentId, basket),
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
    agentRegistry: `eip155:84532:${ERC8004_IDENTITY}`,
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
