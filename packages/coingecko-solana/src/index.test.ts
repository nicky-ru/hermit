import { describe, expect, it } from 'vitest';
import { AGENT_CORE_VERSION, DOMAIN_BOUNDARY } from './index.js';

describe('@hermit/coingecko-solana', () => {
  it('validates chain-agnostic boundary stub imports agent-core cleanly', () => {
    expect(DOMAIN_BOUNDARY).toBe('coingecko-solana');
    expect(AGENT_CORE_VERSION).toBe('0.1.0');
  });
});
