import { handleSchedule } from '@vercel/schedules';
import { type ApiEnv, parseApiEnv } from './src/env.js';
import { createRuntime } from './src/server.js';

export interface MaintenanceRuntime {
  maintain(): Promise<void>;
  close(): Promise<void>;
}

export interface MaintenanceDeps {
  env?: Record<string, string | undefined> | undefined;
  parseEnv?: ((raw: Record<string, string | undefined>) => ApiEnv) | undefined;
  createRuntime?: ((env: ApiEnv) => Promise<MaintenanceRuntime>) | undefined;
}

export async function runScheduledMaintenance(
  deps: MaintenanceDeps = {},
): Promise<void> {
  const parseEnv = deps.parseEnv ?? parseApiEnv;
  const makeRuntime = deps.createRuntime ?? createRuntime;
  const runtime = await makeRuntime(parseEnv(deps.env ?? process.env));
  try {
    await runtime.maintain();
  } finally {
    await runtime.close();
  }
}

export const POST = handleSchedule(async () => {
  await runScheduledMaintenance();
});
