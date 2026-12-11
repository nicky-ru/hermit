import { z } from 'zod';

const names = z
  .array(z.string().min(1))
  .refine(
    (items) =>
      new Set(items.map((item) => item.toLowerCase())).size === items.length,
    'Entries must be unique',
  );
const bps = z.number().int().min(0).max(10_000);
const bandSchema = z
  .object({ entryBps: bps.positive(), exitBps: bps, maxBps: bps.positive() })
  .refine(
    (band) => band.exitBps < band.entryBps && band.entryBps < band.maxBps,
    'Bands must satisfy exit < entry < max',
  );
const ttlMinutes = z.number().int().positive();

export const strategySpecSchema = z.object({
  name: z.string().min(1),
  basket: names.refine((basket) => basket.length > 0 && basket.length <= 6),
  bands: z.object({ marketOpen: bandSchema, offHours: bandSchema }),
  maxAssetWeightBps: bps.positive(),
  minCashReserveBps: bps,
  staleNavMinutes: ttlMinutes,
  staleSpotMinutes: ttlMinutes.optional(),
  targetTtlMinutes: ttlMinutes,
  allowOffHoursRebalance: z.boolean(),
  enabledCollectors: names,
  enabledTools: names,
});
export type StrategySpec = z.infer<typeof strategySpecSchema>;
