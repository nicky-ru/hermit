import {
  agentRegistration,
  discoveryPaths,
  paidResearch,
} from '@hermit/base-stocks/erc8004';

import { agentQuickstart } from './agent-quickstart.js';

const jsonType = 'application/json';
const catalogue = discoveryPaths.resources;
const jsonObject = { type: 'object' };
const headerString = { schema: { type: 'string' } };
const hash = { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' };
const chainId = { type: 'integer', enum: [84532, 1301] };
const value = { type: 'integer', minimum: 0, maximum: 100 };
export const discoveryLinkHeader = [
  `<${catalogue}>; rel="alternate"; type="application/json"`,
  `<${discoveryPaths.openApi}>; rel="service-desc"; type="application/json"`,
  `<${discoveryPaths.llms}>; rel="describedby"; type="text/markdown"`,
].join(', ');

const response = (description: string, schema: object = jsonObject) => ({
  description,
  content: { [jsonType]: { schema } },
});

const pathParameter = (name: string, schema: object) => ({
  name,
  in: 'path',
  required: true,
  schema,
});

const dateTime = { type: ['string', 'null'], format: 'date-time' };
const assessment = {
  type: 'object',
  properties: {
    ticker: { type: 'string' },
    stance: { enum: ['OVERWEIGHT', 'NEUTRAL', 'AVOID'] },
    band: jsonObject,
    reason: { type: 'string' },
    rationale: { type: 'string' },
    evidenceIds: { type: 'array', items: { type: 'string' } },
    spreadBps: {
      type: ['number', 'null'],
      description: 'Rounded (spot / NAV − 1) × 10,000. Positive is a premium.',
    },
    navObservedAt: dateTime,
    spotObservedAt: dateTime,
    spotMinusNavMs: {
      type: ['integer', 'null'],
      description: 'Positive means NAV is older.',
    },
    spotBlockNumber: { type: 'string' },
    navBlockNumber: {
      type: 'string',
      description: 'Present only with source provenance.',
    },
    comparison: { enum: ['point_in_time', 'persistent', 'unavailable'] },
    persistentSince: dateTime,
  },
};
const evidenceValidity = {
  ...dateTime,
  description:
    'Evidence expires at this instant under the configured freshness policy.',
};
const toolSummary = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      category: { type: 'string' },
      status: { enum: ['completed', 'partial', 'failed'] },
      calls: { type: 'integer' },
      observations: { type: 'integer' },
    },
  },
};
const treasuryOutcome = {
  type: 'object',
  properties: {
    thesisHash: hash,
    chainId: { const: 84532 },
    status: {
      enum: [
        'no_change',
        'awaiting_commitment',
        'committed',
        'zero_swap_rebalance',
        'filled',
        'expired',
        'indexing',
      ],
    },
    commitment: jsonObject,
    executionGate: { type: ['object', 'null'] },
    fills: {
      type: 'array',
      items: jsonObject,
      description: 'Fills verified in the treasury rebalance receipt.',
    },
    windows: {
      type: ['array', 'null'],
      items: jsonObject,
      description:
        'Treasury-wide marks after the first verified fill, adjusted for external cash flows.',
    },
    fillCoverage: { enum: ['complete', 'partial'] },
    sampleCount: { type: 'integer' },
  },
};
const offHours = {
  type: 'object',
  description:
    'Market-closed commentary and cited comparisons for the latest completed session.',
  properties: {
    message: { type: 'string' },
    treasuryMessage: { type: 'string' },
    markets: { type: 'array', items: jsonObject },
  },
};
const briefResult = {
  type: 'object',
  properties: {
    action: { enum: ['UPDATE_WEIGHTS', 'HOLD', 'PAUSE_OFF_HOURS'] },
    offHours,
    rationale: { type: 'string' },
    allocationChange: { enum: ['none', 'proposed'] },
    allocations: {
      type: 'array',
      items: jsonObject,
      description: 'Proposed targets. Empty for HOLD and PAUSE.',
    },
    assessments: { type: 'array', items: assessment },
    coverage: {
      type: 'object',
      properties: {
        news: { enum: ['not_configured', 'configured', 'unavailable'] },
        gradedSamples: {
          type: ['integer', 'null'],
          description: 'Null means the lookup was unavailable.',
        },
      },
    },
    validUntil: evidenceValidity,
    toolSummary,
    actionReason: jsonObject,
    treasuryAtDecision: {
      type: 'object',
      properties: {
        chainId: { const: 84532 },
        address: { type: 'string' },
        status: { enum: ['available', 'stale', 'unavailable'] },
        blockNumber: { type: 'string' },
        observedAt: dateTime,
        cashUsdc: { type: 'string' },
        activeThesisHash: { type: ['string', 'null'] },
        positions: { type: 'array', items: jsonObject },
        reserve: jsonObject,
        canRebalance: jsonObject,
      },
    },
  },
};
const signalResult = {
  type: 'object',
  properties: {
    assessment,
    offHours,
    spotBlockNumber: { type: 'string' },
    validUntil: evidenceValidity,
  },
};

function paidOperation(operationId: string, summary: string, result: object) {
  return {
    operationId,
    summary,
    description:
      'Fetch without a signature for the current terms. Retry with PAYMENT-SIGNATURE and retain the same HERMIT-PAYMENT-RETRY key through HTTP 202 or a timeout.',
    parameters: [
      { name: 'PAYMENT-SIGNATURE', in: 'header', ...headerString },
      {
        name: 'HERMIT-PAYMENT-RETRY',
        in: 'header',
        schema: { type: 'string', pattern: '^[a-fA-F0-9]{64}$' },
      },
    ],
    responses: {
      200: {
        ...response('Paid research and proof of payment', {
          type: 'object',
          required: ['result', 'proofOfPayment'],
          properties: {
            result,
            proofOfPayment: {
              type: 'object',
              required: ['chainId', 'txHash', 'fromAddress', 'toAddress'],
              properties: {
                chainId,
                txHash: hash,
                fromAddress: { type: 'string' },
                toAddress: { type: 'string' },
              },
            },
          },
        }),
        headers: { 'PAYMENT-RESPONSE': headerString },
      },
      202: {
        ...response('Payment is pending'),
        headers: {
          'Retry-After': headerString,
          'PAYMENT-RESPONSE': headerString,
        },
      },
      402: {
        ...response('x402 payment challenge with accepted terms'),
        headers: { 'PAYMENT-REQUIRED': headerString },
      },
      503: response('Service temporarily unavailable'),
    },
  };
}

function openApi(
  publicUrl: string,
  basket?: readonly string[],
  options: { includeTradeDraft?: boolean | undefined } = {},
) {
  const url = (path: string) => new URL(path, publicUrl).href;
  const tickerSignal = paidOperation(
    'buyTickerSignal',
    'Buy a cited signal for a supported ticker',
    signalResult,
  );
  return {
    openapi: '3.1.0',
    info: {
      title: 'Hermit Research API',
      version: '1.0.0',
      description:
        'Public research evidence, x402 testnet research, and ERC-8004 feedback metadata.',
    },
    servers: [{ url: new URL(publicUrl).origin }],
    externalDocs: {
      description: 'Current paid resources and payment terms',
      url: url(catalogue),
    },
    paths: {
      [catalogue]: {
        get: {
          operationId: 'discoverPaidResources',
          responses: {
            200: response(
              'x402 catalog with a concrete URL and accepted payment terms for each resource',
            ),
          },
        },
      },
      '/api/proof': {
        get: {
          operationId: 'readPublicProof',
          responses: {
            200: response(
              'Market observations, public call summaries, and observed treasury evidence',
              {
                type: 'object',
                properties: {
                  toolSummary,
                  treasury: { type: ['object', 'null'] },
                },
              },
            ),
          },
        },
      },
      '/api/treasury/outcomes/{thesisHash}': {
        parameters: [pathParameter('thesisHash', hash)],
        get: {
          operationId: 'readTreasuryOutcome',
          responses: {
            200: response(
              'Public settlement-chain evidence for the paid thesis',
              treasuryOutcome,
            ),
            404: response('Paid thesis unavailable'),
          },
        },
      },
      '/api/research/history/{ticker}': {
        parameters: [
          pathParameter('ticker', {
            type: 'string',
            ...(basket ? { enum: basket } : {}),
          }),
        ],
        get: {
          operationId: 'readGapHistory',
          parameters: [
            {
              name: 'from',
              in: 'query',
              schema: { type: 'string', format: 'date-time' },
            },
            {
              name: 'limit',
              in: 'query',
              schema: { type: 'integer', minimum: 1, maximum: 300 },
            },
          ],
          responses: {
            200: response(
              'Cited comparisons released 24 hours after collection, with a continuation timestamp',
            ),
          },
        },
      },
      [paidResearch.brief.path]: {
        get: paidOperation(
          'buyBasketBrief',
          paidResearch.brief.description,
          briefResult,
        ),
      },
      '/x402/signal/{ticker}': {
        parameters: [
          pathParameter('ticker', {
            type: 'string',
            ...(basket ? { enum: basket } : {}),
          }),
        ],
        get: {
          ...tickerSignal,
          responses: {
            ...tickerSignal.responses,
            404: response('Ticker is outside the active basket'),
          },
        },
      },
      ...(options.includeTradeDraft === false
        ? {}
        : {
            [paidResearch.tradeDraft.path]: {
              post: {
                ...paidOperation(
                  'buyTradeDraft',
                  'Buy a personalized unsigned Base swap draft',
                  {
                    type: 'object',
                    properties: {
                      status: {
                        enum: ['quoted', 'approval_required', 'no_trade'],
                      },
                      reason: { type: 'string' },
                      offHours,
                      chainId: { const: 8453 },
                      blockNumber: { type: 'string' },
                      validUntil: dateTime,
                      minimumOut: { type: 'string' },
                      transaction: jsonObject,
                    },
                  },
                ),
                requestBody: {
                  required: true,
                  content: {
                    [jsonType]: {
                      schema: {
                        type: 'object',
                        additionalProperties: false,
                        required: [
                          'ticker',
                          'side',
                          'wallet',
                          'budgetUsdc',
                          'position',
                          'positionCap',
                          'maxSlippageBps',
                          'maxPriceImpactBps',
                          'horizonHours',
                        ],
                        properties: {
                          ticker: {
                            type: 'string',
                            ...(basket ? { enum: basket } : {}),
                          },
                          side: { enum: ['buy', 'sell'] },
                          wallet: {
                            type: 'string',
                            pattern: '^0x[0-9a-fA-F]{40}$',
                          },
                          budgetUsdc: {
                            type: 'string',
                            description:
                              'USDC in six-decimal base units. On a sell, the USDC-equivalent input size.',
                          },
                          position: {
                            type: 'string',
                            description:
                              'Stock token balance in base units at the quote block.',
                          },
                          positionCap: {
                            type: 'string',
                            description:
                              'Maximum stock token balance in base units for buy quotes.',
                          },
                          maxSlippageBps: {
                            type: 'integer',
                            minimum: 1,
                            maximum: 500,
                          },
                          maxPriceImpactBps: {
                            type: 'integer',
                            minimum: 1,
                            maximum: 1000,
                          },
                          horizonHours: { enum: [1, 4, 24] },
                        },
                      },
                    },
                  },
                },
              },
            },
          }),
      '/api/feedback/payload': {
        post: {
          operationId: 'getFeedbackMetadata',
          requestBody: {
            required: true,
            content: {
              [jsonType]: {
                schema: {
                  type: 'object',
                  required: ['chainId', 'txHash', 'value'],
                  properties: { chainId, txHash: hash, value },
                },
              },
            },
          },
          responses: {
            200: response('Feedback payload and its public URI', {
              type: 'object',
              required: ['payload', 'uri'],
              properties: {
                payload: jsonObject,
                uri: { type: 'string', format: 'uri' },
              },
            }),
            400: response('Invalid input'),
            404: response('Confirmed payment not found'),
            503: response('Agent registration or service unavailable'),
          },
        },
      },
      '/api/feedback/payload/{chainId}/{txHash}/{value}': {
        get: {
          operationId: 'readFeedbackPayload',
          parameters: [
            pathParameter('chainId', chainId),
            pathParameter('txHash', hash),
            pathParameter('value', value),
          ],
          responses: {
            200: response('ERC-8004 feedback payload'),
            404: response('Confirmed payment not found'),
          },
        },
      },
    },
  };
}

export function discoveryDocuments(
  publicUrl: string,
  basket?: readonly string[],
  options: { includeTradeDraft?: boolean | undefined } = {},
) {
  const url = (path: string) => new URL(path, publicUrl).href;
  const resources = agentRegistration(publicUrl, undefined, basket, options)
    .services.filter(({ x402Support }) => x402Support)
    .map(({ endpoint, method, description, capabilities }) => ({
      url: endpoint,
      method,
      description,
      capabilities,
    }));
  return [
    {
      path: discoveryPaths.manifest,
      type: jsonType,
      body: JSON.stringify({
        name: 'Hermit',
        x402Version: 2,
        agentRegistration: url(discoveryPaths.agentRegistration),
        discovery: url(catalogue),
        openapi: url(discoveryPaths.openApi),
        llms: url(discoveryPaths.llms),
        resources,
      }),
    },
    {
      path: discoveryPaths.openApi,
      type: jsonType,
      body: JSON.stringify(openApi(publicUrl, basket, options)),
    },
    {
      path: discoveryPaths.llms,
      type: 'text/markdown',
      body: agentQuickstart(publicUrl),
    },
  ];
}
