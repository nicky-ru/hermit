import { getAddress } from 'viem';
import { z } from 'zod';

const endpoint = 'https://api.coinbase.com/v1/tokenized-stocks';
const positive = z
  .union([z.number(), z.string().trim().min(1)])
  .transform(Number)
  .pipe(z.number().finite().positive());
const stockSchema = z.object({
  symbol: z.string().min(1),
  contract_address: z
    .string()
    .regex(/^0x[\da-f]{40}$/i)
    .transform((address) => getAddress(address)),
  decimals: z.number().int().min(0).max(36),
  multiplier: positive,
  nav_price: positive.nullish(),
  nav_price_updated_at: z.string().datetime({ offset: true }).nullish(),
  corporate_actions: z.unknown(),
  prospectus_url: z.string().url().optional(),
});
const pageSchema = z.object({
  tokens: z.array(z.object({ symbol: z.string() }).passthrough()),
  next_page_token: z.string().nullish(),
});

export type TokenizedStock = z.infer<typeof stockSchema> & {
  readonly sourceUrl: string;
};

export async function fetchTokenizedStocks(
  tickers: readonly string[],
  request: typeof fetch = fetch,
): Promise<TokenizedStock[]> {
  const target = new Set(tickers.map((ticker) => ticker.toLowerCase()));
  const stocks = new Map<string, TokenizedStock>();
  const seen = new Set<string>();
  const url = new URL(endpoint);
  url.searchParams.set('limit', '100');

  while (stocks.size < target.size) {
    const response = await request(url.toString(), {
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok)
      throw new Error(`Coinbase stocks HTTP ${response.status}`);
    const page = pageSchema.parse(await response.json());
    for (const token of page.tokens) {
      const symbol = token.symbol.toLowerCase();
      if (target.has(symbol) && !stocks.has(symbol)) {
        stocks.set(symbol, {
          ...stockSchema.parse(token),
          sourceUrl: url.toString(),
        });
      }
    }
    if (stocks.size === target.size || !page.next_page_token) break;
    if (seen.has(page.next_page_token) || seen.size >= 49) {
      throw new Error('Coinbase stock pagination did not terminate');
    }
    seen.add(page.next_page_token);
    url.searchParams.set('page_token', page.next_page_token);
  }

  return tickers.map((ticker) => {
    const stock = stocks.get(ticker.toLowerCase());
    if (!stock) throw new Error(`Coinbase did not return ${ticker}`);
    return { ...stock, symbol: ticker };
  });
}
