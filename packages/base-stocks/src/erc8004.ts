import { parseAbi } from 'viem';
import strategy from './strategy.default.json' with { type: 'json' };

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

export const discoveryPaths = {
  agentRegistration: '/.well-known/agent-registration.json',
  resources: '/discovery/resources',
  manifest: '/.well-known/x402',
  openApi: '/openapi.json',
  llms: '/llms.txt',
  skill: '/SKILL.md',
} as const;

export const paidResearch = {
  brief: {
    path: '/x402/brief',
    amount: '250000',
    description:
      'Cited B20 basket brief with strategy action, proposed weights, and investigation trace. Off-hours purchases return market-closed research.',
    capabilities: [
      'basket-research',
      'allocation-analysis',
      'investigation-trace',
    ],
  },
  signal: {
    path: (ticker: string) => `/x402/signal/${encodeURIComponent(ticker)}`,
    amount: '50000',
    description: (ticker: string) =>
      `Cited ${ticker} signal with Coinbase NAV, Aerodrome spot, spread, and staleness.`,
    capabilities: ['ticker-research', 'market-dislocation', 'source-citations'],
  },
  tradeDraft: {
    path: '/x402/trade-draft',
    amount: '250000',
    description:
      'Personalized unsigned Base swap draft with size-specific quotes and slippage limits.',
    capabilities: ['trade-draft', 'execution-quotes', 'unsigned-swap'],
  },
} as const;

export function agentRegistration(
  publicUrl: string,
  agentId?: string,
  basket: readonly string[] = strategy.basket,
  options: { includeTradeDraft?: boolean | undefined } = {},
) {
  const service = (
    name: string,
    path: string,
    description: string,
    capabilities: readonly string[],
    method: 'GET' | 'POST' = 'GET',
    x402Support = false,
  ) => ({
    name,
    endpoint: new URL(path, publicUrl).href,
    description,
    capabilities,
    method,
    x402Support,
  });
  return {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name: 'Hermit',
    description:
      'Hermit researches tokenized-stock price dislocations using Coinbase NAV and Aerodrome spot on Base. Agents can buy cited ticker signals and basket analyses using x402 testnet USDC on Base Sepolia or Unichain Sepolia. Public proof shows observed settlement and treasury execution.',
    image: new URL('/.well-known/hermit.svg', publicUrl).href,
    services: [
      service(
        'web',
        '/',
        'Research Desk with market observations and treasury proof.',
        ['research-desk'],
      ),
      service(
        'playground',
        '/playground',
        'Browser checkout and execution tracker for the demo buyer.',
        ['demo-checkout', 'execution-tracking'],
      ),
      service(
        'public-proof',
        '/api/proof',
        'Public market observations, call summaries, observed execution, and grades.',
        ['market-observations', 'treasury-proof', 'outcome-grading'],
      ),
      service(
        'x402-discovery',
        discoveryPaths.resources,
        'Machine-readable catalog of active paid resources and their x402 payment terms.',
        ['paid-resource-discovery', 'x402-payment-terms'],
      ),
      service(
        'x402-manifest',
        discoveryPaths.manifest,
        'Well-known manifest for Hermit’s paid endpoints.',
        ['paid-resource-discovery'],
      ),
      service(
        'openapi',
        discoveryPaths.openApi,
        'OpenAPI reference for Hermit’s agent-facing HTTP API.',
        ['api-schema'],
      ),
      service(
        'llms-txt',
        discoveryPaths.llms,
        'Agent guide with discovery links and checkout instructions.',
        ['agent-documentation'],
      ),
      service(
        'skill',
        discoveryPaths.skill,
        'Alias for the Hermit agent quickstart guide.',
        ['agent-documentation'],
      ),
      service(
        'x402-brief',
        paidResearch.brief.path,
        paidResearch.brief.description,
        paidResearch.brief.capabilities,
        'GET',
        true,
      ),
      ...basket.map((ticker) =>
        service(
          `x402-signal-${ticker.toLowerCase()}`,
          paidResearch.signal.path(ticker),
          paidResearch.signal.description(ticker),
          paidResearch.signal.capabilities,
          'GET',
          true,
        ),
      ),
      ...(options.includeTradeDraft === false
        ? []
        : [
            service(
              'x402-trade-draft',
              paidResearch.tradeDraft.path,
              paidResearch.tradeDraft.description,
              paidResearch.tradeDraft.capabilities,
              'POST',
              true,
            ),
          ]),
      service(
        'feedback-metadata',
        '/api/feedback/payload',
        'Returns an ERC-8004 feedback payload and URI for a confirmed payment. Send JSON with chainId, txHash, and value.',
        ['erc8004-feedback', 'proof-of-payment'],
        'POST',
      ),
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
