import { setTimeout as wait } from 'node:timers/promises';
import { parseApiEnv } from './env.js';
import { createRuntime } from './server.js';

const controller = new AbortController();
const stop = () => controller.abort();
process.once('SIGTERM', stop);
process.once('SIGINT', stop);

try {
  const runtime = await createRuntime(parseApiEnv(process.env));
  try {
    do {
      const started = Date.now();
      try {
        await runtime.maintain();
      } catch {
        console.error('Hermit maintenance will retry');
        if (process.argv.includes('--once')) process.exitCode = 1;
      }
      if (process.argv.includes('--once') || controller.signal.aborted) break;
      await wait(Math.max(0, 30_000 - (Date.now() - started)), undefined, {
        signal: controller.signal,
      }).catch(() => undefined);
    } while (!controller.signal.aborted);
  } finally {
    await runtime.close();
  }
} catch {
  console.error('Hermit worker failed to start');
  process.exitCode = 1;
}
