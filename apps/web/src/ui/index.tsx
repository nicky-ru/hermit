import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type Tone =
  | 'neutral'
  | 'coral'
  | 'rail-blue'
  | 'rail-cyan'
  | 'pos'
  | 'neg'
  | 'warn';

export function Panel({
  title,
  detail,
  children,
  accent = false,
  className = '',
}: {
  title?: ReactNode;
  detail?: ReactNode;
  children: ReactNode;
  accent?: boolean;
  className?: string;
}) {
  return (
    <section className={`panel ${accent ? 'panel-accent' : ''} ${className}`}>
      {title && (
        <header className="panel-header">
          <h2>{title}</h2>
          {detail && <div>{detail}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function KpiCell({
  label,
  value,
  detail,
}: {
  label: string;
  value: ReactNode;
  detail: ReactNode;
}) {
  return (
    <div className="kpi">
      <dt>{label}</dt>
      <dd className="mono kpi-value">{value}</dd>
      <dd className="kpi-detail">{detail}</dd>
    </div>
  );
}

export function DataTable({
  label,
  columns,
  rows,
  empty,
}: {
  label: string;
  columns: readonly { label: string; numeric?: boolean }[];
  rows: readonly { key: string; cells: readonly ReactNode[] }[];
  empty: string;
}) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users need access to the horizontal scroll area.
    <section className="table-scroll" aria-label={label} tabIndex={0}>
      <table aria-label={label}>
        <thead>
          <tr>
            {columns.map(({ label, numeric }) => (
              <th
                key={label}
                scope="col"
                className={numeric ? 'numeric' : undefined}
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ key, cells }) => (
            <tr key={key}>
              {columns.map(({ label, numeric }, i) => (
                <td key={label} className={numeric ? 'numeric' : undefined}>
                  {cells[i]}
                </td>
              ))}
            </tr>
          ))}
          {!rows.length && (
            <tr>
              <td colSpan={columns.length} className="empty">
                {empty}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}

export function StatusPill({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: Tone;
}) {
  return <span className={`pill pill-${tone}`}>{children}</span>;
}

export function Button({
  children,
  href,
  variant = 'secondary',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  href?: string;
  variant?: 'primary' | 'secondary' | 'ghost';
}) {
  const className = `button button-${variant} ${props.className ?? ''}`;
  if (href)
    return (
      <a className={className} href={href}>
        {children}
      </a>
    );
  return (
    <button type="button" {...props} className={className}>
      {children}
    </button>
  );
}
