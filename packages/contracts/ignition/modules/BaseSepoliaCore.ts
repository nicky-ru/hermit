import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';

const DEFAULT_BASE_SEPOLIA_USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const DEFAULT_CALLBACK_PROXY = '0x476F44b11F5C942c58f4c8E3d0300E5710743585';
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const ONE_MILLION_SHARES = 1_000_000n * 10n ** 18n;

const BaseSepoliaCoreModule = buildModule('BaseSepoliaCore', (m) => {
  const usdcAddress = m.getParameter('usdcAddress', DEFAULT_BASE_SEPOLIA_USDC);
  const callbackProxy = m.getParameter('callbackProxy', DEFAULT_CALLBACK_PROXY);
  const owner = m.getParameter('owner', m.getAccount(0));
  const brain = m.getParameter('brain', m.getAccount(0));
  const oracle = m.getParameter('oracle', m.getAccount(0));
  const investAutomator = m.getParameter('investAutomator', ZERO_ADDRESS);
  const operatingFloor = m.getParameter('operatingFloor', 100_000n);
  const investThreshold = m.getParameter('investThreshold', 200_000n);
  const minTradeNotional = m.getParameter('minTradeNotional', 50_000n);
  const minCooldown = m.getParameter('minCooldown', 30n);
  const initialTokenInventory = m.getParameter(
    'initialTokenInventory',
    ONE_MILLION_SHARES,
  );

  const nvdac = m.contract(
    'MirroredB20Token',
    ['NVIDIA Mirrored B20', 'NVDAc', owner, ZERO_ADDRESS],
    { id: 'NVDAc' },
  );
  const aaplc = m.contract(
    'MirroredB20Token',
    ['Apple Mirrored B20', 'AAPLc', owner, ZERO_ADDRESS],
    { id: 'AAPLc' },
  );
  const metac = m.contract(
    'MirroredB20Token',
    ['Meta Mirrored B20', 'METAc', owner, ZERO_ADDRESS],
    { id: 'METAc' },
  );
  const googlc = m.contract(
    'MirroredB20Token',
    ['Alphabet Mirrored B20', 'GOOGLc', owner, ZERO_ADDRESS],
    { id: 'GOOGLc' },
  );

  const venue = m.contract('MirroredB20Venue', [usdcAddress, oracle, owner]);

  const tokens = [
    { symbol: 'NVDAc', contract: nvdac },
    { symbol: 'AAPLc', contract: aaplc },
    { symbol: 'METAc', contract: metac },
    { symbol: 'GOOGLc', contract: googlc },
  ] as const;

  for (const token of tokens) {
    m.call(token.contract, 'setOracle', [venue], {
      id: `${token.symbol}_setOracle`,
    });
    m.call(token.contract, 'mint', [venue, initialTokenInventory], {
      id: `${token.symbol}_mintInventory`,
    });
  }

  const treasury = m.contract('HermitTreasury', [
    usdcAddress,
    venue,
    brain,
    owner,
    owner,
    operatingFloor,
    investThreshold,
    minTradeNotional,
    minCooldown,
  ]);

  for (const token of tokens) {
    m.call(treasury, 'setAllowlistedAsset', [token.contract, true], {
      id: `${token.symbol}_allowlist`,
    });
  }

  const triggerAdapter = m.contract('ReactiveTriggerAdapter', [
    callbackProxy,
    treasury,
    investAutomator,
    owner,
  ]);

  m.call(treasury, 'setExecutor', [triggerAdapter], {
    id: 'Treasury_setExecutor',
  });

  return {
    nvdac,
    aaplc,
    metac,
    googlc,
    venue,
    treasury,
    triggerAdapter,
  };
});

export default BaseSepoliaCoreModule;
