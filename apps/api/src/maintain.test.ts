import { describe, expect, it } from 'vitest';
import { isAuthorizedCronRequest } from '../maintain.js';

describe('isAuthorizedCronRequest', () => {
  it('accepts a matching Bearer token', () => {
    expect(
      isAuthorizedCronRequest(
        'Bearer super-secret-cron-token',
        'super-secret-cron-token',
      ),
    ).toBe(true);
  });

  it('rejects missing secret or missing authorization header', () => {
    expect(isAuthorizedCronRequest('Bearer anything', undefined)).toBe(false);
    expect(isAuthorizedCronRequest('Bearer anything', '')).toBe(false);
    expect(isAuthorizedCronRequest(undefined, 'super-secret-cron-token')).toBe(
      false,
    );
  });

  it('rejects wrong token or length-mismatched header', () => {
    expect(
      isAuthorizedCronRequest(
        'Bearer super-secret-wrong-tok',
        'super-secret-cron-token',
      ),
    ).toBe(false);
    expect(
      isAuthorizedCronRequest('Bearer short', 'super-secret-cron-token'),
    ).toBe(false);
    expect(
      isAuthorizedCronRequest(
        'Basic super-secret-cron-token',
        'super-secret-cron-token',
      ),
    ).toBe(false);
  });
});
