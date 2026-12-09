import { describe, expect, it } from 'vitest';
import {
  AGENT_CORE_VERSION,
  hasValidSourceUrl,
  type SignalCard,
} from './index.js';

describe('@hermit/agent-core', () => {
  it('exposes chain-agnostic version and source URL check', () => {
    expect(AGENT_CORE_VERSION).toBe('0.1.0');

    const validCard: SignalCard = {
      toolId: 'nav-collector',
      ticker: 'NVDAc',
      metric: 'dislocation_bps',
      value: -42,
      unit: 'bps',
      direction: 'bullish',
      confidence: 0.85,
      sourceUrl: 'https://api.coinbase.com/v1/tokenized-stocks',
      observedAt: '2026-12-08T15:00:00Z',
    };

    expect(hasValidSourceUrl(validCard)).toBe(true);
    expect(hasValidSourceUrl({ ...validCard, sourceUrl: 'not-a-url' })).toBe(
      false,
    );
  });
});
