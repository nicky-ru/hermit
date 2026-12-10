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

const apiEnvSchema = z
  .object({
    BASE_SEPOLIA_RPC_URL: z.string().url(),
    UNICHAIN_SEPOLIA_RPC_URL: z.string().url(),
    REACTIVE_LASNA_RPC_URL: z.string().url(),
    TIDEPOOL_PROFILE: z.string().min(1),
    BRAIN_PRIVATE_KEY: privateKeySchema,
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
    PORT: z.coerce.number().int().min(1).max(65535),
  })
  .superRefine((env, ctx) => {
    const key = PROVIDER_KEY_NAMES[env.HERMIT_LLM_PROVIDER];
    if (!env[key]) {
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
  return apiEnvSchema.parse(rawEnv);
}
