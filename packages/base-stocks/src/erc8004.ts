import { parseAbi } from 'viem';

export const ERC8004_IDENTITY = '0x8004A818BFB912233c491871b3d84c89A494BD9e';
export const ERC8004_REPUTATION = '0x8004B663056A597Dffe9eCcC1965A193B7388713';

export const identityRegistryAbi = parseAbi([
  'function register(string agentURI) returns (uint256 agentId)',
  'function setAgentWallet(uint256 agentId, address newWallet, uint256 deadline, bytes signature)',
  'function getAgentWallet(uint256 agentId) view returns (address)',
  'function ownerOf(uint256 agentId) view returns (address)',
  'function tokenURI(uint256 agentId) view returns (string)',
  'event Registered(uint256 indexed agentId, string agentURI, address indexed owner)',
]);

export const reputationRegistryAbi = parseAbi([
  'function giveFeedback(uint256 agentId, int128 value, uint8 valueDecimals, string tag1, string tag2, string endpoint, string feedbackURI, bytes32 feedbackHash)',
  'function getSummary(uint256 agentId, address[] clientAddresses, string tag1, string tag2) view returns (uint64 count, int128 summaryValue, uint8 summaryValueDecimals)',
]);

export function agentRegistration(publicUrl: string, agentId?: string) {
  return {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name: 'Hermit',
    description:
      'Cited tokenized-stock market structure research and testnet treasury proof.',
    image: new URL('/.well-known/hermit.svg', publicUrl).href,
    services: [
      { name: 'web', endpoint: new URL('/api/proof', publicUrl).href },
    ],
    x402Support: true,
    active: true,
    registrations:
      agentId === undefined
        ? []
        : [
            {
              agentId: Number(agentId),
              agentRegistry: `eip155:84532:${ERC8004_IDENTITY}`,
            },
          ],
    supportedTrust: ['reputation'],
  };
}
