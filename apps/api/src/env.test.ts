import { describe, expect, it } from 'vitest';
import { parseApiEnv } from './env.js';

const VALID_TEST_KEY =
  '0x1111111111111111111111111111111111111111111111111111111111111111';
const VALID_TEST_ADDR = '0x2222222222222222222222222222222222222222';

function makeValidEnv(): Record<string, string | undefined> {
  return {
    BASE_SEPOLIA_RPC_URL: 'https://sepolia.base.org',
    UNICHAIN_SEPOLIA_RPC_URL: 'https://sepolia.unichain.org',
    REACTIVE_LASNA_RPC_URL: 'https://lasna-rpc.rnk.dev/',
    TIDEPOOL_PROFILE: 'pooled-testnet-003',
    BRAIN_PRIVATE_KEY: VALID_TEST_KEY,
    BASE_BUILDER_CODE: 'bc_test',
    HERMIT_TREASURY_ADDRESS: VALID_TEST_ADDR,
    MIRRORED_VENUE_ADDRESS: VALID_TEST_ADDR,
    UNI_VAULT_ADDRESS: VALID_TEST_ADDR,
    HERMIT_LLM_PROVIDER: 'google',
    HERMIT_LLM_MODEL: 'gemini-2.5-flash',
    GOOGLE_GENERATIVE_AI_API_KEY: 'test-key-from-unit-harness',
    PUBLIC_BASE_URL: 'http://localhost:3001',
    PORT: '3001',
  };
}

describe('API fail-closed env validation', () => {
  it('parses a complete valid env configuration', () => {
    const parsed = parseApiEnv(makeValidEnv());
    expect(parsed.PORT).toBe(3001);
    expect(parsed.TIDEPOOL_PROFILE).toBe('pooled-testnet-003');
  });

  it('throws when required secrets or addresses are missing', () => {
    const missingKey = makeValidEnv();
    delete missingKey.BRAIN_PRIVATE_KEY;
    expect(() => parseApiEnv(missingKey)).toThrow();

    const missingTreasury = makeValidEnv();
    delete missingTreasury.HERMIT_TREASURY_ADDRESS;
    expect(() => parseApiEnv(missingTreasury)).toThrow();

    const missingProviderKey = makeValidEnv();
    delete missingProviderKey.GOOGLE_GENERATIVE_AI_API_KEY;
    expect(() => parseApiEnv(missingProviderKey)).toThrow(
      /GOOGLE_GENERATIVE_AI_API_KEY/,
    );
  });

  it('rejects zero keys, zero addresses, and malformed URLs', () => {
    const zeroKeyEnv = makeValidEnv();
    zeroKeyEnv.BRAIN_PRIVATE_KEY = `0x${'0'.repeat(64)}`;
    expect(() => parseApiEnv(zeroKeyEnv)).toThrow();

    const zeroAddrEnv = makeValidEnv();
    zeroAddrEnv.HERMIT_TREASURY_ADDRESS = `0x${'0'.repeat(40)}`;
    expect(() => parseApiEnv(zeroAddrEnv)).toThrow();
  });

  it('requires a dedicated signer when the checkout sweep is configured', () => {
    expect(
      parseApiEnv(makeValidEnv()).TIDEPOOL_SWEEP_PRIVATE_KEY,
    ).toBeUndefined();
    expect(() =>
      parseApiEnv({
        ...makeValidEnv(),
        TIDEPOOL_SWEEP_PRIVATE_KEY: 'invalid',
      }),
    ).toThrow(/TIDEPOOL_SWEEP_PRIVATE_KEY/);
    expect(() =>
      parseApiEnv({
        ...makeValidEnv(),
        TIDEPOOL_SWEEP_PRIVATE_KEY: makeValidEnv().BRAIN_PRIVATE_KEY,
      }),
    ).toThrow(/dedicated Lasna sweep signer/);
  });
});
