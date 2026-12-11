import {
  agentRegistration,
  discoveryPaths,
  paidResearch,
} from '@hermit/base-stocks/erc8004';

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
  `<${discoveryPaths.llms}>; rel="describedby"; type="text/plain"`,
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

function paidOperation(operationId: string, summary: string) {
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
            result: jsonObject,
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

function openApi(publicUrl: string, basket?: readonly string[]) {
  const url = (path: string) => new URL(path, publicUrl).href;
  const tickerSignal = paidOperation(
    'buyTickerSignal',
    'Buy a cited signal for a supported ticker',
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
            ),
          },
        },
      },
      [paidResearch.brief.path]: {
        get: paidOperation('buyBasketBrief', paidResearch.brief.description),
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
) {
  const url = (path: string) => new URL(path, publicUrl).href;
  const resources = agentRegistration(publicUrl, undefined, basket)
    .services.filter(({ x402Support }) => x402Support)
    .map(({ endpoint, method, description, capabilities }) => ({
      url: endpoint,
      method,
      description,
      capabilities,
    }));
  const llms = [
    '# Hermit',
    '',
    '> Cited tokenized-stock research on Base. Paid research uses x402 v2 and testnet USDC on Base Sepolia or Unichain Sepolia.',
    '',
    '## Agent resources',
    '',
    `- [Paid resource catalog](${url(catalogue)}): Concrete purchase URLs and current accepted payment terms.`,
    `- [x402 manifest](${url(discoveryPaths.manifest)}): Discover the basket brief and supported ticker signals.`,
    `- [OpenAPI specification](${url(discoveryPaths.openApi)}): Methods, request schemas, and x402 response headers.`,
    `- [Public proof](${url('/api/proof')}): Market observations and observed treasury activity.`,
    '',
    'Send an unsigned GET to receive PAYMENT-REQUIRED. Submit PAYMENT-SIGNATURE with a private client-generated HERMIT-PAYMENT-RETRY key. Reuse that key for the same resource after HTTP 202 or a timeout. Respect Retry-After.',
    '',
  ].join('\n');
  return [
    {
      path: discoveryPaths.manifest,
      type: jsonType,
      body: JSON.stringify({
        name: 'Hermit',
        x402Version: 2,
        discovery: url(catalogue),
        openapi: url(discoveryPaths.openApi),
        llms: url(discoveryPaths.llms),
        resources,
      }),
    },
    {
      path: discoveryPaths.openApi,
      type: jsonType,
      body: JSON.stringify(openApi(publicUrl, basket)),
    },
    { path: discoveryPaths.llms, type: 'text/plain', body: llms },
  ];
}
