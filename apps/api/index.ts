import { waitUntil } from '@vercel/functions';
import express from 'express';
import { parseApiEnv } from './src/env.js';
import { createRuntime } from './src/server.js';

const app = express();
app.disable('x-powered-by');
let runtime: ReturnType<typeof createRuntime> | undefined;
app.use(async (req, res, next) => {
  try {
    runtime ??= Promise.resolve().then(() =>
      createRuntime(parseApiEnv(process.env), waitUntil),
    );
    const ready = await runtime;
    ready.app(req, res, next);
  } catch {
    runtime = undefined;
    res
      .set('Cache-Control', 'no-store')
      .status(503)
      .json({ error: 'Service temporarily unavailable' });
  }
});

export default app;
