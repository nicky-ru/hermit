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
    UNI_VAULT_ADDRESS: evmAddressSchema,
    HERMIT_LLM_PROVIDER: z.enum([
      'google',
      'openrouter',
      'openai',
      'anthropic',
    ]),
    HERMIT_LLM_MODEL: z.string().min(1),
    GOOGLE_GENERATIVE_AI_API_KEY: optionalNonEmpty,
    OPENROUTER_API_KEY: optionalNonEmpty,
    DEMO_BUYER_PRIVATE_KEY: privateKeySchema
      .optional()
      .or(z.literal('').transform(() => undefined)),
    PUBLIC_BASE_URL: z.string().url(),
    PORT: z.coerce.number().int().min(1).max(65535),
  })
  .superRefine((env, ctx) => {
    if (
      env.HERMIT_LLM_PROVIDER === 'google' &&
      !env.GOOGLE_GENERATIVE_AI_API_KEY
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['GOOGLE_GENERATIVE_AI_API_KEY'],
        message:
          'GOOGLE_GENERATIVE_AI_API_KEY is required when HERMIT_LLM_PROVIDER=google',
      });
    }
    if (env.HERMIT_LLM_PROVIDER === 'openrouter' && !env.OPENROUTER_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['OPENROUTER_API_KEY'],
        message:
          'OPENROUTER_API_KEY is required when HERMIT_LLM_PROVIDER=openrouter',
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
