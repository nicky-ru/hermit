import { useEffect, useId, useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { bps, dollars, safeUrl, time } from './format.js';
import { Button } from './ui/index.js';

type Card = {
  metric: string;
  value: unknown;
  observedAt: string;
  sourceUrl: string;
};
type Archive = {
  availableThrough: string;
  nextFrom: string | null;
  samples: { bucket: number; observedAt: string; cards: Card[] }[];
};

const hour = 3_600_000;
const height = 224;
const navColor = 'var(--ink-muted)';
const spotColor = 'var(--ink-primary)';

function priceCard(cards: Card[], metric: string) {
  return cards.find(
    (card) =>
      card.metric === metric &&
      (typeof card.value === 'number' ||
        (typeof card.value === 'string' && card.value.trim())) &&
      Number.isFinite(Number(card.value)) &&
      Number(card.value) > 0,
  );
}

export function pricePoints(archive: Archive) {
  const cutoff = Date.parse(archive.availableThrough);
  const points = archive.samples
    .flatMap((sample) => {
      const at = Date.parse(sample.observedAt);
      if (!(at >= cutoff - 24 * hour && at <= cutoff)) return [];
      const nav = priceCard(sample.cards, 'nav_price');
      const spot = priceCard(sample.cards, 'dex_spot');
      return [
        {
          at,
          bucket: sample.bucket,
          nav,
          spot,
          navValue: nav ? Number(nav.value) : null,
          spotValue: spot ? Number(spot.value) : null,
        },
      ];
    })
    .sort((first, second) => first.at - second.at);
  return points.flatMap((point, index) => {
    const previous = points[index - 1];
    if (!previous || point.bucket <= previous.bucket + 1) return [point];
    return [
      {
        at: (previous.at + point.at) / 2,
        bucket: previous.bucket + 1,
        nav: undefined,
        spot: undefined,
        navValue: null,
        spotValue: null,
      },
      point,
    ];
  });
}

async function loadArchive(url: string, signal: AbortSignal): Promise<Archive> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('Price history unavailable');
  const archive = (await response.json()) as Archive;
  if (
    !Number.isFinite(Date.parse(archive.availableThrough)) ||
    !Array.isArray(archive.samples)
  ) {
    throw new Error('Invalid price history');
  }
  return archive;
}

function HistoryPlot({
  archive,
  ticker,
}: {
  archive: Archive;
  ticker: string;
}) {
  const rows = pricePoints(archive);
  if (!rows.some(({ nav, spot }) => nav || spot)) {
    return <p className="empty">No archived prices in this window.</p>;
  }
  const cutoff = Date.parse(archive.availableThrough);
  const isolatedDot =
    (series: 'navValue' | 'spotValue', color: string) =>
    ({ index, cx, cy }: { index?: number; cx?: number; cy?: number }) => {
      if (
        index === undefined ||
        cx === undefined ||
        cy === undefined ||
        rows[index]?.[series] == null ||
        rows[index - 1]?.[series] != null ||
        rows[index + 1]?.[series] != null
      )
        return null;
      return <circle key={index} cx={cx} cy={cy} r={2.5} fill={color} />;
    };

  return (
    <div className="price-history-fade">
      <ResponsiveContainer width="100%" height={height} minWidth={0}>
        <LineChart
          data={rows}
          title={`${ticker} delayed price history, USDC per token`}
          margin={{ right: 16, top: 8 }}
        >
          <CartesianGrid vertical={false} stroke="var(--border-hairline)" />
          <XAxis
            type="number"
            dataKey="at"
            domain={[cutoff - 24 * hour, cutoff]}
            allowDataOverflow
            tickCount={4}
            tickFormatter={(value: number) =>
              new Date(value).toISOString().slice(11, 16)
            }
            minTickGap={24}
            tick={{ fill: navColor }}
          />
          <YAxis
            domain={['auto', 'auto']}
            tickCount={4}
            width={64}
            tickFormatter={dollars}
            tick={{ fill: navColor }}
          />
          <Tooltip
            content={({ active, payload }) => {
              const point: (typeof rows)[number] | undefined =
                payload?.[0]?.payload;
              if (!active || !point || (!point.nav && !point.spot)) return null;
              const spread =
                point.navValue != null && point.spotValue != null
                  ? Math.round((point.spotValue / point.navValue - 1) * 10_000)
                  : undefined;
              return (
                <div className="price-history-tooltip" role="status">
                  <strong>{time(new Date(point.at).toISOString())}</strong>
                  <div>
                    Coinbase NAV{' '}
                    {point.nav
                      ? `${dollars(point.navValue)} · ${time(point.nav.observedAt)}`
                      : 'Unavailable'}
                  </div>
                  <div>
                    Aerodrome spot{' '}
                    {point.spot
                      ? `${dollars(point.spotValue)} · ${time(point.spot.observedAt)}`
                      : 'Unavailable'}
                  </div>
                  {spread !== undefined && <div>Spread {bps(spread)}</div>}
                </div>
              );
            }}
          />
          <Line
            dataKey="spotValue"
            type="linear"
            stroke={spotColor}
            strokeWidth={2}
            strokeLinejoin="round"
            dot={isolatedDot('spotValue', spotColor)}
            isAnimationActive={false}
            connectNulls={false}
          />
          <Line
            dataKey="navValue"
            type="stepAfter"
            stroke={navColor}
            strokeWidth={2}
            strokeDasharray="5 4"
            dot={isolatedDot('navValue', navColor)}
            isAnimationActive={false}
            connectNulls={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

export function PriceHistory({ basket }: { basket: readonly string[] }) {
  const id = useId();
  const [selected, setSelected] = useState('');
  const [attempt, setAttempt] = useState(0);
  const ticker = basket.includes(selected) ? selected : basket[0];
  const [result, setResult] = useState<{
    ticker: string;
    attempt: number;
    url: string;
    archive: Archive | null;
  }>();
  const current =
    result?.ticker === ticker && result?.attempt === attempt
      ? result
      : undefined;

  useEffect(() => {
    if (!ticker) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(12_000),
    ]);
    const from = new Date(Date.now() - 49 * hour).toISOString();
    const url = `/api/research/history/${encodeURIComponent(ticker)}?${new URLSearchParams({ from, limit: '300' })}`;
    async function read() {
      try {
        const archive = await loadArchive(url, signal);
        if (archive.nextFrom && !signal.aborted) {
          const query = new URLSearchParams({
            from: archive.nextFrom,
            limit: '300',
          });
          const next = await loadArchive(
            `/api/research/history/${encodeURIComponent(ticker ?? '')}?${query}`,
            signal,
          );
          archive.samples.push(...next.samples);
        }
        if (!controller.signal.aborted && ticker)
          setResult({ ticker, attempt, url, archive });
      } catch {
        if (!controller.signal.aborted && ticker)
          setResult({ ticker, attempt, url, archive: null });
      }
    }
    void read();
    return () => controller.abort();
  }, [ticker, attempt]);

  if (!ticker) return null;
  const archive = current?.archive;
  const sources = archive
    ? pricePoints(archive).filter(({ nav, spot }) => nav || spot)
    : [];
  const navSource = sources.findLast(({ nav }) => nav)?.nav?.sourceUrl;
  const spotSource = sources.findLast(({ spot }) => spot)?.spot?.sourceUrl;
  return (
    <section className="desk-chart price-history" aria-labelledby={id}>
      <div className="chart-heading">
        <h3 id={id}>Price history</h3>
        <select
          aria-label="Price history ticker"
          value={ticker}
          onChange={(event) => {
            setResult(undefined);
            setSelected(event.target.value);
          }}
        >
          {basket.map((item) => (
            <option key={item}>{item}</option>
          ))}
        </select>
      </div>
      <p className="price-history-meta">
        24-hour delayed history
        {archive && ` · Cutoff ${time(archive.availableThrough)}`}
      </p>
      <p className="chart-key">
        <span className="price-nav-key" />
        Coinbase NAV <span className="price-spot-key" />
        Aerodrome spot <span className="price-unit">USDC/token</span>
      </p>
      <div className="price-history-plot" aria-busy={!current}>
        {!current ? (
          <p className="empty">Loading price history…</p>
        ) : archive ? (
          <HistoryPlot key={ticker} archive={archive} ticker={ticker} />
        ) : (
          <div className="empty">
            Price history unavailable.{' '}
            <Button onClick={() => setAttempt(attempt + 1)}>Retry</Button>
          </div>
        )}
      </div>
      {archive && current && (
        <div className="price-history-sources">
          <a href={current.url}>Archived samples ↗</a>
          {navSource && safeUrl(navSource) && (
            <a href={safeUrl(navSource)}>NAV source ↗</a>
          )}
          {spotSource && safeUrl(spotSource) && (
            <a href={safeUrl(spotSource)}>Spot source ↗</a>
          )}
        </div>
      )}
    </section>
  );
}
