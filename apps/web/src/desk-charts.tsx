import { useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Rectangle,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { bps, percent, unavailable } from './format.js';
import type { Grade, Proof } from './model.js';
import { Button } from './ui/index.js';

const ink = 'var(--ink-primary)';
const muted = 'var(--ink-muted)';
const hairline = 'var(--border-hairline)';
const tooltipStyle = {
  backgroundColor: 'var(--bg-panel)',
  border: `1px solid ${hairline}`,
  borderRadius: 6,
  boxShadow: 'none',
  color: ink,
};
const motion = { animationDuration: 220, animationEasing: 'ease-out' } as const;

function allocationWeight(value: string, nav: number) {
  const ratio = Number(value) / nav;
  return value.trim() &&
    nav > 0 &&
    Number.isFinite(nav) &&
    Number.isFinite(ratio) &&
    ratio >= 0
    ? ratio
    : undefined;
}

export function allocationRows(treasury: Proof['treasury']) {
  if (!treasury) return [];
  const nav = Number(treasury.onchainNavUsdc);
  const positions = treasury.positions.map((position) => ({
    asset: position.ticker ?? 'Token',
    address: position.address,
    target:
      position.targetWeightBps === undefined
        ? undefined
        : position.targetWeightBps / 10_000,
    live: allocationWeight(position.valueUsdc, nav),
    value: position.valueUsdc,
  }));
  const targetBps = treasury.positions.reduce(
    (total, row) => total + (row.targetWeightBps ?? 0),
    0,
  );
  const cashTarget =
    positions.length && positions.every(({ target }) => target !== undefined)
      ? (10_000 - targetBps) / 10_000
      : undefined;
  return [
    ...positions,
    {
      asset: 'USDC',
      address: undefined,
      target: cashTarget,
      live: allocationWeight(treasury.usdcBalance, nav),
      value: treasury.usdcBalance,
    },
  ];
}

export function AllocationChart({
  rows,
}: {
  rows: ReturnType<typeof allocationRows>;
}) {
  if (!rows.length)
    return <p className="empty">Treasury holdings unavailable.</p>;
  return (
    <div className="desk-chart">
      <p className="chart-key">
        <span className="chart-target" />
        Committed target <span className="chart-live" />
        Live weight
      </p>
      <ResponsiveContainer
        width="100%"
        height={54 + rows.length * 38}
        minWidth={0}
      >
        <BarChart
          data={rows}
          layout="vertical"
          title="Treasury allocation weights"
          margin={{ right: 16 }}
        >
          <CartesianGrid horizontal={false} stroke={hairline} />
          <XAxis
            type="number"
            domain={[0, 1]}
            allowDataOverflow
            ticks={[0, 0.25, 0.5, 0.75, 1]}
            tickFormatter={percent}
            tick={{ fill: muted }}
          />
          <YAxis
            type="category"
            dataKey="asset"
            width={62}
            tick={{ fill: muted }}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip
            contentStyle={tooltipStyle}
            itemStyle={{ color: ink }}
            cursor={{ fill: 'var(--bg-strip)' }}
            filterNull={false}
            formatter={(value) =>
              typeof value === 'number' ? percent(value) : unavailable
            }
          />
          <Bar
            dataKey="target"
            name="Committed target"
            fill="none"
            stroke={muted}
            radius={3}
            barSize={9}
            {...motion}
          />
          <Bar
            dataKey="live"
            name="Live weight"
            fill={ink}
            radius={3}
            barSize={9}
            {...motion}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

const horizons = [1, 4, 24] as const;

export function GradeChart({
  grades,
  callId,
}: {
  grades: readonly Grade[];
  callId: string | undefined;
}) {
  const [horizon, setHorizon] = useState<Grade['horizonHours']>(1);
  const callGrades = callId
    ? grades.filter(
        (grade) => grade.callId === callId && Number.isFinite(grade.returnBps),
      )
    : [];
  const rows = callGrades.filter((grade) => grade.horizonHours === horizon);
  const extent = Math.max(
    1,
    ...callGrades.map((grade) => Math.abs(grade.returnBps)),
  );
  return (
    <div className="desk-chart">
      <div className="chart-heading">
        <h3>Proposed-allocation grades</h3>
        {callId && (
          <fieldset className="chart-horizons" aria-label="Grade horizon">
            {horizons.map((hours) => (
              <Button
                key={hours}
                variant="ghost"
                aria-pressed={horizon === hours}
                onClick={() => setHorizon(hours)}
              >
                {hours}h
              </Button>
            ))}
          </fieldset>
        )}
      </div>
      {rows.length ? (
        <ResponsiveContainer
          width="100%"
          height={54 + rows.length * 34}
          minWidth={0}
        >
          <BarChart
            data={rows}
            layout="vertical"
            title={`Proposed-allocation returns at ${horizon} hours`}
            margin={{ right: 22, left: 8 }}
          >
            <XAxis
              type="number"
              domain={[-extent, extent]}
              ticks={[-extent, 0, extent]}
              allowDataOverflow
              tickFormatter={bps}
              tick={{ fill: muted }}
            />
            <YAxis
              type="category"
              dataKey="ticker"
              width={62}
              tick={{ fill: muted }}
              tickLine={false}
              axisLine={false}
            />
            <ReferenceLine x={0} stroke={muted} />
            <Tooltip
              contentStyle={tooltipStyle}
              itemStyle={{ color: ink }}
              cursor={{ fill: 'var(--bg-strip)' }}
              formatter={(value) =>
                typeof value === 'number' ? bps(value) : unavailable
              }
            />
            <Bar
              dataKey="returnBps"
              name="Return"
              barSize={13}
              minPointSize={(value) => (value === 0 ? 2 : 0)}
              {...motion}
              shape={(props) => (
                <Rectangle
                  {...props}
                  radius={4}
                  fill={
                    Number(props.value) < 0
                      ? 'var(--signal-neg)'
                      : Number(props.value) > 0
                        ? 'var(--signal-pos)'
                        : muted
                  }
                />
              )}
            />
          </BarChart>
        </ResponsiveContainer>
      ) : (
        <p className="empty">
          {callId
            ? `No ${horizon}h grade recorded for this call.`
            : 'No committed calls recorded.'}
        </p>
      )}
    </div>
  );
}
