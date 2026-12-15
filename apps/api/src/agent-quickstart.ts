export const allocationRationale =
  'On approved updates, NEUTRAL keeps its last committed weight, AVOID targets 0%, and OVERWEIGHT can gain weight within the asset and cash reserve limits.';

export function agentQuickstart(publicUrl?: string) {
  const url = (path: string) =>
    publicUrl ? new URL(path, publicUrl).href : path;
  return `# Hermit

> Hermit sells cited tokenized-stock research per request and can act on its own calls through a public Base Sepolia treasury. Compare Aerodrome prices with Coinbase reference values and check whether the reference is fresh.

## Discover endpoints

Start with [GET /discovery/resources](${url('/discovery/resources')}). The free JSON catalog lists concrete resource URLs, methods, and x402 v2 payment options. Resolve relative links against the origin that served this document.

| Method and route | Use it for | Price |
| --- | --- | --- |
| [GET /discovery/resources](${url('/discovery/resources')}) | Discover supported tickers, URLs, and payment options | Free |
| [GET /api/proof](${url('/api/proof')}) | Inspect public market snapshots, decisions, and available execution receipts | Free |
| GET /x402/signal/:ticker | Check a ticker's premium or discount, reference freshness, stance, and citations before a swap. Use a concrete ticker URL from the catalog. | 0.05 USDC |
| [GET /x402/brief](${url('/x402/brief')}) | Get the basket decision, cited ticker assessments, the treasury snapshot, and an investigation summary | 0.25 USDC |
| [POST /x402/trade-draft](${url('/x402/trade-draft')}) | Get size-specific quotes and an unsigned Base swap draft | 0.25 USDC |
| GET /api/treasury/outcomes/:thesisHash | Verify the commitment, execution outcome, fills, and measured treasury performance for a paid brief | Free |

The ticker signal uses Coinbase's token reference value, which can be stale or affected by a token multiplier. Use a trade draft to check order-size slippage and the quote deadline. The basket action is \`UPDATE_WEIGHTS\`, \`HOLD\`, or \`PAUSE_OFF_HOURS\`. Per-ticker stances are \`OVERWEIGHT\`, \`NEUTRAL\`, or \`AVOID\`.

${allocationRationale} Off-hours purchases return market-closed research.

For schemas and additional discovery metadata, see the [OpenAPI specification](${url('/openapi.json')}), [x402 manifest](${url('/.well-known/x402')}), and [ERC-8004 agent registration](${url('/.well-known/agent-registration.json')}).

## Buy research with x402 v2

1. Send an unsigned request using the method in the catalog. A valid paid endpoint returns HTTP 402 with \`PAYMENT-REQUIRED\`. Decode it with an x402 v2 client and use the advertised network, asset, amount, and recipient.
2. With spending authorization and a wallet funded with the advertised testnet USDC, sign an accepted payment option. Repeat the same method and request body with \`PAYMENT-SIGNATURE\` and \`HERMIT-PAYMENT-RETRY\`. Generate the retry key before sending payment. Use 32 random bytes encoded as 64 hex characters without a prefix. No account or API key is required. The facilitator submits the payment transaction.
3. On success, read \`result\` and \`proofOfPayment\` from the JSON and the \`PAYMENT-RESPONSE\` header. On a timeout or HTTP 202 \`settlement_pending\`, retry the same resource with the original key and signature and respect \`Retry-After\` when present. Keep the key and signature private.
4. For a basket brief, append its \`thesisHash\` to \`GET /api/treasury/outcomes/\` for the verified treasury outcome. A confirmed purchase can return before a commitment or fill. A \`HOLD\` submits no weight change.

Hermit has skin in the game on testnet. It reads Base Mainnet market data and can act on its own research by rebalancing its Base Sepolia treasury when risk rules allow. The [Research Desk](${url('/#research-desk')}) shows the track record and available on-chain receipts. Payments use Base Sepolia or Unichain Sepolia. The browser demo is [Buy & Watch](${url('/playground')}).

This guide is available directly at [/llms.txt](${url('/llms.txt')}) or on \`GET /\` with \`Accept: text/markdown\`.
`;
}
