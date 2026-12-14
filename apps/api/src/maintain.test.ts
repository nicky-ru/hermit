import { describe, expect, it, vi } from 'vitest';
import { runScheduledMaintenance } from '../maintain.js';
import type { ApiEnv } from './env.js';

describe('scheduled maintenance handler', () => {
  it('calls maintain() once and closes the runtime on success', async () => {
    const fakeEnv = { HERMIT_DB_SCOPE: 'test' } as unknown as ApiEnv;
    const parseEnv = vi.fn(() => fakeEnv);
    const maintain = vi.fn(async () => undefined);
    const close = vi.fn(async () => undefined);
    const createRuntime = vi.fn(async () => ({ maintain, close }));
    const env = { SAMPLE: '1' };

    await runScheduledMaintenance({ env, parseEnv, createRuntime });

    expect(parseEnv).toHaveBeenCalledWith(env);
    expect(createRuntime).toHaveBeenCalledWith(fakeEnv);
    expect(maintain).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('still calls close() and propagates the error when maintain() rejects', async () => {
    const fakeEnv = { HERMIT_DB_SCOPE: 'test' } as unknown as ApiEnv;
    const failure = new Error('maintenance failed');
    const maintain = vi.fn(async () => {
      throw failure;
    });
    const close = vi.fn(async () => undefined);

    await expect(
      runScheduledMaintenance({
        env: {},
        parseEnv: () => fakeEnv,
        createRuntime: async () => ({ maintain, close }),
      }),
    ).rejects.toThrow(failure);

    expect(maintain).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });
});
