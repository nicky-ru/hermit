import type { Hex, Proof } from './model.js';

const explorers: Readonly<Record<number, string>> = {
  84532: 'https://sepolia.basescan.org',
  1301: 'https://sepolia.uniscan.xyz',
  5318007: 'https://lasna.reactscan.net',
};

export function explorer(
  chain: number,
  value: Hex,
  type: 'tx' | 'address' = 'tx',
) {
  return explorers[chain] ? `${explorers[chain]}/${type}/${value}` : undefined;
}

export function shortHex(value: string) {
  return `${value.slice(0, 6)}...${value.slice(-4)}`;
}

export function safeUrl(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
      ? parsed.href
      : undefined;
  } catch {
    return undefined;
  }
}

export const unavailable = 'Unavailable';
export function accountingHistoryDetail(
  treasury: NonNullable<Proof['treasury']>,
) {
  switch (treasury.accountingHistory) {
    case 'start_block_missing':
      return 'Treasury accounting start block is unset.';
    case 'index_missing':
      return 'Treasury accounting history has not been indexed.';
    case 'index_lagging':
      return 'Treasury accounting index is out of sync with Base Sepolia.';
    default:
      return 'Complete indexed accounting history is required.';
  }
}
const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 4,
});
const percentage = new Intl.NumberFormat('en-US', {
  style: 'percent',
  maximumFractionDigits: 1,
});
const timestamp = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZoneName: 'short',
});

export function dollars(value: number | string | null | undefined) {
  return value == null || !Number.isFinite(Number(value))
    ? unavailable
    : usd.format(Number(value));
}

export function percent(value: number | undefined) {
  return value === undefined || !Number.isFinite(value)
    ? unavailable
    : percentage.format(value);
}

export function bps(value: number | undefined) {
  return value === undefined || !Number.isFinite(value)
    ? unavailable
    : `${value > 0 ? '+' : ''}${value} bps`;
}

export function time(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? timestamp.format(date) : unavailable;
}
