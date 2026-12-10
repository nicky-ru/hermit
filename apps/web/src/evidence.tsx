import { useState } from 'react';
import {
  bps,
  dollars,
  explorer,
  percent,
  safeUrl,
  shortHex,
  time,
  unavailable,
} from './format.js';
import type { Action, Citation, Hex, Stance, Trace, Tx } from './model.js';
import { Button, DataTable, StatusPill } from './ui/index.js';

export function HashLink({
  value,
  chain,
  type = 'tx',
}: {
  value: Hex;
  chain?: number;
  type?: 'tx' | 'address';
}) {
  const [copied, setCopied] = useState(false);
  const display = shortHex(value);
  const href = chain === undefined ? undefined : explorer(chain, value, type);
  return href ? (
    <a
      className="mono hash"
      href={href}
      target="_blank"
      rel="noreferrer"
      title={value}
    >
      {display} ↗
    </a>
  ) : (
    <Button
      className="mono hash copy-hash"
      variant="ghost"
      title={value}
      aria-label={copied ? 'Hash copied' : `Copy ${display}`}
      onClick={() => {
        void navigator.clipboard
          .writeText(value)
          .then(() => setCopied(true))
          .catch(() => setCopied(false));
      }}
    >
      {copied ? 'Copied' : display}
    </Button>
  );
}

export function TxLink({ tx }: { tx: Tx }) {
  return <HashLink value={tx.hash} chain={Number(tx.network.split(':')[1])} />;
}

export function ActionPill({ action }: { action: Action }) {
  return (
    <StatusPill tone={action === 'UPDATE_WEIGHTS' ? 'pos' : 'warn'}>
      {action}
    </StatusPill>
  );
}

export function StancePill({ stance }: { stance: Stance | undefined }) {
  return stance ? (
    <StatusPill
      tone={
        stance === 'AVOID' ? 'neg' : stance === 'OVERWEIGHT' ? 'pos' : 'neutral'
      }
    >
      {stance}
    </StatusPill>
  ) : (
    unavailable
  );
}

const metrics: Readonly<Record<string, string>> = {
  nav_price: 'Coinbase NAV',
  dex_spot: 'Aerodrome spot',
  dislocation_bps: 'Spread',
  multiplier: 'Multiplier',
};

export function SourceLink({ cite }: { cite: Citation }) {
  const href = safeUrl(cite.sourceUrl);
  return href ? (
    <a href={href} target="_blank" rel="noreferrer">
      {metrics[cite.metric] ?? cite.metric.replaceAll('_', ' ')} ↗
    </a>
  ) : (
    <span>{unavailable}</span>
  );
}

export function SourceValue({
  cite,
  format,
}: {
  cite?: Citation | undefined;
  format: (value: number) => string;
}) {
  if (!cite || typeof cite.value !== 'number') return unavailable;
  const href = safeUrl(cite.sourceUrl);
  const value = format(cite.value);
  return href ? (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      title={metrics[cite.metric]}
    >
      {value}
    </a>
  ) : (
    value
  );
}

export function CitationTable({
  citations,
}: {
  citations: readonly Citation[];
}) {
  return (
    <DataTable
      label="Cited evidence"
      columns={[
        { label: 'Ticker' },
        { label: 'Observation', numeric: true },
        { label: 'Source' },
      ]}
      rows={citations.map((cite) => {
        let value = String(cite.value);
        if (typeof cite.value === 'number') {
          if (cite.metric === 'nav_price' || cite.metric === 'dex_spot')
            value = dollars(cite.value);
          if (cite.metric.endsWith('_bps')) value = bps(cite.value);
          if (cite.metric === 'multiplier') value = `${cite.value}×`;
        }
        return {
          key: cite.id,
          cells: [cite.ticker, value, <SourceLink key="source" cite={cite} />],
        };
      })}
      empty="No cited observations were returned."
    />
  );
}

export function TraceList({ trace }: { trace: readonly Trace[] }) {
  if (!trace.length)
    return <p className="empty">No investigation steps recorded.</p>;
  return (
    <ol className="trace-list">
      {trace.map((step) => (
        <li key={`${step.step}-${step.toolId}-${auditJson(step.input)}`}>
          <details>
            <summary>
              <span className="mono trace-step">
                {String(step.step).padStart(2, '0')}
              </span>
              <span className="trace-name">{step.toolId}</span>
              <StatusPill tone={step.failed ? 'neg' : 'neutral'}>
                {step.failed ? 'Failed' : 'Observed'}
              </StatusPill>
            </summary>
            <div className="trace-expanded">
              {step.signals.length > 0 && (
                <CitationTable citations={step.signals} />
              )}
              <span className="field-label">Tool input</span>
              <pre>{auditJson(step.input)}</pre>
              <span className="field-label">Tool output</span>
              <pre>{auditJson(step.output)}</pre>
            </div>
          </details>
        </li>
      ))}
    </ol>
  );
}

export function auditJson(value: unknown) {
  return (
    JSON.stringify(
      value,
      (_key, entry: unknown) =>
        typeof entry === 'string' &&
        /^0x(?:[\da-f]{40}|[\da-f]{64})$/i.test(entry)
          ? shortHex(entry)
          : entry,
      2,
    ) ?? unavailable
  );
}

export function ObservedAt({ at }: { at: string }) {
  return (
    <time className="mono" dateTime={at}>
      {time(at)}
    </time>
  );
}

export const weight = (value: number | undefined) =>
  percent(value === undefined ? undefined : value / 10_000);
