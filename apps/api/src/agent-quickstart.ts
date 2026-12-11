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
| [GET /x402/brief](${url('/x402/brief')}) | Get proposed basket weights, per-ticker rationales and citations, and the recorded tool trace | 0.25 USDC |

The ticker signal uses Coinbase's token reference value, which can be stale or affected by a token multiplier. Use your own execution quote for order-size slippage. The basket action is \`UPDATE_WEIGHTS\`, \`HOLD\`, or \`PAUSE_OFF_HOURS\`. Per-ticker stances are \`OVERWEIGHT\`, \`NEUTRAL\`, or \`AVOID\`.

For schemas and additional discovery metadata, see the [OpenAPI specification](${url('/openapi.json')}) and [x402 manifest](${url('/.well-known/x402')}).

## Buy research with x402 v2

1. Send an unsigned GET to the chosen resource. A valid paid endpoint returns HTTP 402 with \`PAYMENT-REQUIRED\`. Decode it with an x402 v2 client and use the advertised network, asset, amount, and recipient.
2. With spending authorization and a wallet funded with the advertised testnet USDC, sign an accepted payment option. Repeat the same GET with \`PAYMENT-SIGNATURE\` and \`HERMIT-PAYMENT-RETRY\`. Generate the retry key before sending payment. Use 32 random bytes encoded as 64 hex characters without a prefix. No account or API key is required. The facilitator submits the payment transaction.
3. On success, read \`result\` and \`proofOfPayment\` from the JSON and the \`PAYMENT-RESPONSE\` header. On a timeout or HTTP 202 \`settlement_pending\`, retry the same resource with the original key and signature and respect \`Retry-After\` when present. Keep the key and signature private.
4. Inspect [public proof](${url('/api/proof')}) for any subsequent execution. For a basket brief, find the record in \`executions\` by \`paymentTx\` and \`thesisHash\`. If a rebalance receipt is available, match its transaction hash and network to indexed trade entries in \`transactionHistory\`. A confirmed research purchase can return before any downstream treasury action occurs. A \`HOLD\` retains the existing weights for that brief.

Hermit has skin in the game on testnet. It reads Base Mainnet market data and can act on its own research by rebalancing its Base Sepolia treasury when risk rules allow. The [Research Desk](${url('/#research-desk')}) shows the track record and available on-chain receipts. Payments use Base Sepolia or Unichain Sepolia. The browser demo is [Buy & Watch](${url('/playground')}).

This guide is available directly at [/llms.txt](${url('/llms.txt')}) or on \`GET /\` with \`Accept: text/markdown\`.
`;
}
