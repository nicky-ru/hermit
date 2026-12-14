import { LLM_PROVIDERS, PROVIDER_KEY_NAMES } from '@hermit/agent-core';
import { z } from 'zod';

const privateKeySchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, 'Expected 32-byte hex private key')
  .refine(
    (value) => value.toLowerCase() !== `0x${'0'.repeat(64)}`,
    'Zero private key is not allowed',
  );

const evmAddressSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, 'Expected 20-byte EVM address')
  .refine(
    (value) => value.toLowerCase() !== `0x${'0'.repeat(40)}`,
    'Zero address is not allowed',
  );

const optionalNonEmpty = z
  .string()
  .trim()
  .min(1)
  .optional()
  .or(z.literal('').transform(() => undefined));

const postgresUrl = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (
      ['postgres:', 'postgresql:'].includes(url.protocol) &&
      Boolean(url.hostname && url.username)
    );
  });
const secureOrigin = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      url.pathname === '/' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  });

export function writesAllowed(env: {
  HERMIT_WRITES_ENABLED?: '0' | '1' | undefined;
  VERCEL_ENV?: string | undefined;
  DATABASE_URL?: string | undefined;
}) {
  return (
    env.HERMIT_WRITES_ENABLED === '1' ||
    (!env.VERCEL_ENV && !env.DATABASE_URL && env.HERMIT_WRITES_ENABLED !== '0')
  );
}

const apiEnvSchema = z
  .object({
    BASE_SEPOLIA_RPC_URL: z.string().url(),
    UNICHAIN_SEPOLIA_RPC_URL: z.string().url(),
    REACTIVE_LASNA_RPC_URL: z.string().url(),
    TIDEPOOL_PROFILE: z.string().min(1),
    BRAIN_PRIVATE_KEY: privateKeySchema,
    TIDEPOOL_SWEEP_PRIVATE_KEY: privateKeySchema
      .optional()
      .or(z.literal('').transform(() => undefined)),
    HERMIT_TREASURY_ADDRESS: evmAddressSchema,
    MIRRORED_VENUE_ADDRESS: evmAddressSchema,
    INVEST_AUTOMATOR_ADDRESS: evmAddressSchema
      .optional()
      .or(z.literal('').transform(() => undefined)),
    UNI_VAULT_ADDRESS: evmAddressSchema,
    HERMIT_LLM_PROVIDER: z.enum(LLM_PROVIDERS),
    HERMIT_LLM_MODEL: z.string().trim().min(1),
    GOOGLE_GENERATIVE_AI_API_KEY: optionalNonEmpty,
    OPENROUTER_API_KEY: optionalNonEmpty,
    OPENAI_API_KEY: optionalNonEmpty,
    ANTHROPIC_API_KEY: optionalNonEmpty,
    MASSIVE_API_KEY: optionalNonEmpty,
    HERMIT_MASSIVE_QUOTES: z.enum(['0', '1']).optional(),
    HERMIT_BENZINGA_NEWS: z.enum(['0', '1']).optional(),
    HERMIT_BENZINGA_EARNINGS: z.enum(['0', '1']).optional(),
    HERMIT_SEC_USER_AGENT: optionalNonEmpty,
    BASE_MAINNET_RPC_URL: z.string().url().default('https://mainnet.base.org'),
    BASE_BUILDER_CODE: z.string().regex(/^bc_[a-z0-9]+$/),
    ERC8004_AGENT_ID: z
      .string()
      .regex(/^\d+$/)
      .refine((id) => Number.isSafeInteger(Number(id)))
      .optional()
      .or(z.literal('').transform(() => undefined)),
    BASE_PROOF_START_BLOCK: z
      .string()
      .regex(/^\d+$/)
      .optional()
      .or(z.literal('').transform(() => undefined)),
    SQLITE_PATH: z.string().min(1).default('hermit.sqlite'),
    DEMO_BUYER_PRIVATE_KEY: privateKeySchema
      .optional()
      .or(z.literal('').transform(() => undefined)),
    PUBLIC_BASE_URL: z.string().url(),
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    DATABASE_URL: postgresUrl
      .optional()
      .or(z.literal('').transform(() => undefined)),
    HERMIT_DB_SCOPE: z
      .enum(['development', 'preview', 'production'])
      .default('development'),
    VERCEL_ENV: z.enum(['development', 'preview', 'production']).optional(),
    CRON_SECRET: optionalNonEmpty,
    HERMIT_WRITES_ENABLED: z.enum(['0', '1']).optional(),
    HERMIT_MAINTENANCE_ENABLED: z.enum(['0', '1']).optional(),
    ERC8004_METADATA_ORIGIN: secureOrigin
      .optional()
      .or(z.literal('').transform(() => undefined)),
    ERC8004_FEEDBACK_ORIGIN: secureOrigin
      .optional()
      .or(z.literal('').transform(() => undefined)),
  })
  .superRefine((env, ctx) => {
    if (
      !env.MASSIVE_API_KEY &&
      [
        env.HERMIT_MASSIVE_QUOTES,
        env.HERMIT_BENZINGA_NEWS,
        env.HERMIT_BENZINGA_EARNINGS,
      ].includes('1')
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['MASSIVE_API_KEY'],
        message: 'Enabled Massive feeds require an API key',
      });
    }
    const sweepKey = env.TIDEPOOL_SWEEP_PRIVATE_KEY?.toLowerCase();
    if (
      sweepKey &&
      [env.BRAIN_PRIVATE_KEY, env.DEMO_BUYER_PRIVATE_KEY].some(
        (key) => key?.toLowerCase() === sweepKey,
      )
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['TIDEPOOL_SWEEP_PRIVATE_KEY'],
        message: 'A dedicated Lasna sweep signer is required',
      });
    }
    if (env.VERCEL_ENV === 'preview' || env.VERCEL_ENV === 'production') {
      if (!env.DATABASE_URL || env.HERMIT_DB_SCOPE !== env.VERCEL_ENV) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['DATABASE_URL'],
          message:
            'A Postgres ledger scoped to this deployment environment is required',
        });
      }
      if (!secureOrigin.safeParse(env.PUBLIC_BASE_URL).success) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['PUBLIC_BASE_URL'],
          message: 'An HTTPS public origin is required on Vercel',
        });
      }
    }
    const key = PROVIDER_KEY_NAMES[env.HERMIT_LLM_PROVIDER];
    if (writesAllowed(env) && !env[key]) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        message: `${key} is required for the selected provider`,
      });
    }
  });

export type ApiEnv = z.infer<typeof apiEnvSchema>;

/**
 * Validates runtime environment variables with fail-closed semantics.
 */
export function parseApiEnv(
  rawEnv: Record<string, string | undefined>,
): ApiEnv {
  return apiEnvSchema.parse({
    ...rawEnv,
    PUBLIC_BASE_URL:
      rawEnv.PUBLIC_BASE_URL ||
      (rawEnv.VERCEL_ENV === 'preview' && rawEnv.VERCEL_URL
        ? `https://${rawEnv.VERCEL_URL}`
        : undefined),
  });
}
