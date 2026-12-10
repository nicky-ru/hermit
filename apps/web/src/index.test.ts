import { describe, expect, it } from 'vitest';
import { HERMIT_THEME } from './index.js';

describe('@hermit/web', () => {
  it('locks the H1 Shell & Coral Desk theme identifier', () => {
    expect(HERMIT_THEME).toBe('shell-and-coral-desk');
  });
});
