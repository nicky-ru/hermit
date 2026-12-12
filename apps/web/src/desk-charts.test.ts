import { describe, expect, it } from 'vitest';
import { allocationRows } from './desk-charts.js';
import { mockProof } from './fixtures/mock-proof.js';

const treasury = mockProof.treasury;
if (!treasury) throw new Error('Treasury fixture required');

describe('treasury chart allocations', () => {
  it('uses on-chain NAV and computes the residual cash target', () => {
    const rows = allocationRows(treasury);
    expect(rows[0]?.live).toBeCloseTo(
      Number(treasury.positions[0]?.valueUsdc) /
        Number(treasury.onchainNavUsdc),
    );
    expect(rows.at(-1)?.target).toBeCloseTo(
      1 -
        treasury.positions.reduce(
          (total, position) => total + (position.targetWeightBps ?? 0),
          0,
        ) /
          10_000,
    );
  });

  it('keeps the committed weights after the target expires', () => {
    const expired = {
      ...treasury,
      canRebalance: { ...treasury.canRebalance, ready: false, reason: 12 },
    };
    expect(allocationRows(expired)).toEqual(allocationRows(treasury));
  });

  it('distinguishes a zero weight from missing targets and unavailable NAV', () => {
    const [first, second] = treasury.positions;
    if (!first || !second) throw new Error('Two positions required');
    const { targetWeightBps: _, ...withoutTarget } = second;
    const rows = allocationRows({
      ...treasury,
      onchainNavUsdc: '0',
      positions: [{ ...first, targetWeightBps: 0 }, withoutTarget],
    });
    expect(rows.map(({ target, live }) => [target, live])).toEqual([
      [0, undefined],
      [undefined, undefined],
      [undefined, undefined],
    ]);
    expect(allocationRows(null)).toEqual([]);
  });
});
