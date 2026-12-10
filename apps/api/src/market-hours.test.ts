import { expect, it } from 'vitest';
import { isRegularMarketHours } from './market-hours.js';

it('uses New York local hours in winter and summer', () => {
  expect(isRegularMarketHours(new Date('2024-02-05T14:29:00Z'))).toBe(false);
  expect(isRegularMarketHours(new Date('2024-02-05T14:30:00Z'))).toBe(true);
  expect(isRegularMarketHours(new Date('2024-06-03T13:30:00Z'))).toBe(true);
  expect(isRegularMarketHours(new Date('2024-06-03T20:00:00Z'))).toBe(false);
});

it('handles weekends, holidays, and routine early closes', () => {
  expect(isRegularMarketHours(new Date('2024-03-29T15:00:00Z'))).toBe(false);
  expect(isRegularMarketHours(new Date('2024-11-28T15:00:00Z'))).toBe(false);
  expect(isRegularMarketHours(new Date('2024-11-29T17:59:00Z'))).toBe(true);
  expect(isRegularMarketHours(new Date('2024-11-29T18:00:00Z'))).toBe(false);
  expect(isRegularMarketHours(new Date('2024-11-30T16:00:00Z'))).toBe(false);
});
