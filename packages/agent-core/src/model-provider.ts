import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';

export const LLM_PROVIDERS = [
  'google',
  'openrouter',
  'openai',
  'anthropic',
] as const;
type LlmProvider = (typeof LLM_PROVIDERS)[number];

export const PROVIDER_KEY_NAMES = {
  google: 'GOOGLE_GENERATIVE_AI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
} as const satisfies Record<LlmProvider, string>;

export function createModel(
  provider: LlmProvider,
  model: string,
  apiKey: string,
): LanguageModel {
  if (!model.trim() || !apiKey.trim())
    throw new Error('Model and provider API key are required');

  switch (provider) {
    case 'google':
      return createGoogleGenerativeAI({ apiKey })(model);
    case 'openai':
      return createOpenAI({ apiKey })(model);
    case 'anthropic':
      return createAnthropic({ apiKey })(model);
    case 'openrouter':
      return createOpenAICompatible({
        name: 'openrouter',
        baseURL: 'https://openrouter.ai/api/v1',
        apiKey,
        supportsStructuredOutputs: true,
      })(model);
  }
}
