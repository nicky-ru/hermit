import { z } from 'zod';

const issuers: Readonly<Record<string, { symbol: string; cik: string }>> = {
  NVDAc: { symbol: 'NVDA', cik: '0001045810' },
  AAPLc: { symbol: 'AAPL', cik: '0000320193' },
  METAc: { symbol: 'META', cik: '0001326801' },
  GOOGLc: { symbol: 'GOOGL', cik: '0001652044' },
};
const dateTime = z.string().datetime({ offset: true });
const httpsUrl = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  });
const listing = <T extends z.ZodTypeAny>(schema: T) =>
  z.object({ status: z.literal('OK'), results: z.array(schema).default([]) });
const quoteSchema = z.object({
  status: z.literal('OK'),
  ticker: z.object({
    ticker: z.string(),
    lastQuote: z
      .object({
        p: z.number().positive(),
        P: z.number().positive(),
        t: z.number().positive(),
      })
      .optional(),
  }),
});
const secSchema = z.object({
  filings: z.object({
    recent: z.object({
      accessionNumber: z.array(z.string().regex(/^\d{10}-\d{2}-\d{6}$/)),
      primaryDocument: z.array(z.string().regex(/^[a-zA-Z0-9._-]+$/)),
      form: z.array(z.string()),
      acceptanceDateTime: z.array(dateTime),
    }),
  }),
});

export const issuerMechanics = {
  policy:
    'Coinbase lists primary minting and redemption for onboarded institutional partners and Authorized Participants.',
  settlementTime: null,
  sourceUrl: 'https://www.coinbase.com/en-gb/tokenize',
};

export function createExternalEvidence(
  config: {
    massiveApiKey?: string;
    quotes?: boolean;
    news?: boolean;
    earnings?: boolean;
    secUserAgent?: string;
  },
  request: typeof fetch = fetch,
) {
  const lookup = (ticker: string) => {
    const issuer = Object.hasOwn(issuers, ticker) ? issuers[ticker] : undefined;
    if (!issuer) throw new Error('No underlying symbol mapping');
    return issuer;
  };
  async function massive(path: string, params: Record<string, string> = {}) {
    const url = new URL(path, 'https://api.massive.com');
    url.search = new URLSearchParams(params).toString();
    const response = await request(url, {
      headers: { Authorization: `Bearer ${config.massiveApiKey}` },
      redirect: 'error',
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) throw new Error('Massive market evidence unavailable');
    return response.json() as Promise<unknown>;
  }
  return {
    ...(config.massiveApiKey && config.quotes
      ? {
          async quote(ticker: string) {
            const { symbol } = lookup(ticker);
            const data = quoteSchema.parse(
              await massive(
                `/v2/snapshot/locale/us/markets/stocks/tickers/${symbol}`,
              ),
            );
            const quote = data.ticker.lastQuote;
            if (data.ticker.ticker !== symbol || !quote || quote.P < quote.p)
              return null;
            return {
              symbol,
              bidUsd: quote.p,
              askUsd: quote.P,
              observedAt: new Date(
                Math.floor(quote.t / 1_000_000),
              ).toISOString(),
              sourceUrl: `https://massive.com/ticker/${symbol}`,
            };
          },
        }
      : {}),
    ...(config.massiveApiKey && config.news
      ? {
          async news(ticker: string) {
            const { symbol } = lookup(ticker);
            const data = listing(
              z.object({
                title: z.string().min(1).max(400),
                url: httpsUrl,
                published: dateTime,
                tickers: z.array(z.string()).optional(),
              }),
            ).parse(
              await massive('/benzinga/v2/news', {
                'tickers.any_of': symbol,
                limit: '5',
                sort: 'published.desc',
              }),
            );
            return data.results
              .filter((item) => item.tickers?.includes(symbol))
              .map((item) => ({
                title: item.title,
                sourceUrl: item.url,
                observedAt: item.published,
              }));
          },
        }
      : {}),
    ...(config.massiveApiKey && config.earnings
      ? {
          async earnings(ticker: string, now: Date) {
            const { symbol } = lookup(ticker);
            const data = listing(
              z.object({
                ticker: z.string(),
                date: z.string().date(),
                date_status: z.enum(['projected', 'confirmed']).optional(),
                last_updated: dateTime,
              }),
            ).parse(
              await massive('/benzinga/v1/earnings', {
                ticker: symbol,
                'date.gte': now.toISOString().slice(0, 10),
                limit: '5',
                sort: 'date.asc',
              }),
            );
            return data.results
              .filter((item) => item.ticker === symbol)
              .map((item) => ({
                date: item.date,
                status: item.date_status ?? 'unknown',
                observedAt: item.last_updated,
                sourceUrl: `https://www.benzinga.com/quote/${symbol}/earnings`,
              }));
          },
        }
      : {}),
    ...(config.secUserAgent
      ? {
          async filings(ticker: string) {
            const { cik } = lookup(ticker);
            const response = await request(
              `https://data.sec.gov/submissions/CIK${cik}.json`,
              {
                headers: { 'User-Agent': config.secUserAgent ?? '' },
                redirect: 'error',
                signal: AbortSignal.timeout(2500),
              },
            );
            if (!response.ok) throw new Error('EDGAR evidence unavailable');
            const {
              filings: { recent },
            } = secSchema.parse(await response.json());
            return recent.form
              .flatMap((form, index) => {
                const accession = recent.accessionNumber[index];
                const document = recent.primaryDocument[index];
                const observedAt = recent.acceptanceDateTime[index];
                return accession &&
                  document &&
                  observedAt &&
                  ['8-K', '10-K', '10-Q'].includes(form)
                  ? [
                      {
                        form,
                        observedAt,
                        sourceUrl: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession.replaceAll('-', '')}/${document}`,
                      },
                    ]
                  : [];
              })
              .slice(0, 3);
          },
        }
      : {}),
  };
}
