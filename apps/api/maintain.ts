import { timingSafeEqual } from 'node:crypto';

/**
 * Verifies the Bearer token sent by Vercel Schedules against `CRON_SECRET`.
 * Fails closed when `CRON_SECRET` is unset or empty.
 */
export function isAuthorizedCronRequest(
  authorization: string | undefined,
  secret: string | undefined,
): boolean {
  if (!secret || !authorization) return false;
  const expected = Buffer.from(`Bearer ${secret}`, 'utf8');
  const actual = Buffer.from(authorization, 'utf8');
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}
