import { zeroAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  deriveTidepoolMerchantId,
  loadTidepoolConfig,
  pooledRouterAbi,
  TIDEPOOL_ABI,
  treasuryMandatesAbi,
} from './config.js';
import rawDeployments from './deployments.json' with { type: 'json' };

describe('Tidepool config loader', () => {
  it('loads pooled-testnet-003 with exact expected chain addresses', () => {
    const cfg = loadTidepoolConfig('pooled-testnet-003');

    expect(cfg.release).toBe('pooled-testnet-003');
    expect(cfg.baseSepolia.chainId).toBe(84532);
    expect(cfg.baseSepolia.usdc).toBe(
      '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    );
    expect(cfg.baseSepolia.callbackProxy).toBe(
      '0x476F44b11F5C942c58f4c8E3d0300E5710743585',
    );

    expect(cfg.unichainSepolia.chainId).toBe(1301);
    expect(cfg.unichainSepolia.usdc).toBe(
      '0x31d0220469e10c4E71834a79b1f276d740d3768F',
    );
    expect(cfg.unichainSepolia.pooledRouter).toBe(
      '0x6400a72D9e194667A3f9cfc5451Fa3843BF9C12A',
    );

    expect(cfg.reactiveLasna.chainId).toBe(5318007);
    expect(cfg.reactiveLasna.system).toBe(
      '0x8888888888888888888888888888888888888888',
    );
    expect(cfg.reactiveLasna.treasuryMandates).toBe(
      '0xA2Fb13F8bf871f8dDbBFaA5Fd9582062c2bb36a4',
    );
    expect(cfg.reactiveLasna.sweepAutomator).toBe(
      '0xfBAd3a1d810D597A6B6f580F3789675799Ef3B33',
    );
  });

  it('loads pooled-testnet-004 by default with exact expected chain addresses', () => {
    const cfg = loadTidepoolConfig();

    expect(cfg.release).toBe('pooled-testnet-004');
    expect(cfg.unichainSepolia.pooledRouter).toBe(
      '0x793772AA22092EA4e66c93839a0EE308Da0e9bF2',
    );
    expect(cfg.reactiveLasna.treasuryMandates).toBe(
      '0x6ecB7EEa969E7F63aA5Bc8e838F8a13155a7cA89',
    );
    expect(cfg.reactiveLasna.sweepAutomator).toBe(
      '0xaA61f3508aa04F1dDFfefdCC5EB57CBa2F8cbE26',
    );
  });

  it('fails closed on placeholder or unknown profiles', () => {
    const withPlaceholder = {
      defaultProfile: 'pooled-testnet-005',
      profiles: {
        'pooled-testnet-005': {
          status: 'placeholder',
          release: 'pooled-testnet-005',
        },
      },
    };
    expect(() =>
      loadTidepoolConfig('pooled-testnet-005', withPlaceholder),
    ).toThrow(/placeholder/i);
    expect(() => loadTidepoolConfig('non-existent')).toThrow(/Unknown/);
  });

  it('fails closed if an active profile contains a zero address', () => {
    const tampered = structuredClone(rawDeployments);
    tampered.profiles['pooled-testnet-003'].unichainSepolia.pooledRouter =
      zeroAddress;

    expect(() => loadTidepoolConfig('pooled-testnet-003', tampered)).toThrow();
  });

  it('exports the 2-function Tidepool ABI and derives deterministic merchantId', () => {
    expect(pooledRouterAbi[0].name).toBe('createMerchantVault');
    expect(treasuryMandatesAbi[0].name).toBe('setPolicy');
    expect(TIDEPOOL_ABI).toHaveLength(2);

    const cfg = loadTidepoolConfig();
    const idA = deriveTidepoolMerchantId(cfg.deploymentId, cfg.operator);
    const idB = deriveTidepoolMerchantId(cfg.deploymentId, cfg.operator);
    expect(idA).toMatch(/^0x[0-9a-f]{64}$/);
    expect(idA).toBe(idB);
  });
});
