import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';

const DEFAULT_BASE_SEPOLIA_USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

const LasnaAutomatorModule = buildModule('LasnaAutomator', (m) => {
  const baseSepoliaUsdc = m.getParameter(
    'baseSepoliaUsdc',
    DEFAULT_BASE_SEPOLIA_USDC,
  );
  const hermitTreasury = m.getParameter('hermitTreasury', ZERO_ADDRESS);
  const reactiveTriggerAdapter = m.getParameter(
    'reactiveTriggerAdapter',
    ZERO_ADDRESS,
  );
  const minTriggerTransfer = m.getParameter('minTriggerTransfer', 200_000n);
  const reconcileCooldown = m.getParameter('reconcileCooldown', 30n);
  const subscribeOnDeploy = m.getParameter('subscribeOnDeploy', true);
  const owner = m.getParameter('owner', m.getAccount(0));

  const investAutomator = m.contract('InvestAutomator', [
    baseSepoliaUsdc,
    hermitTreasury,
    reactiveTriggerAdapter,
    minTriggerTransfer,
    reconcileCooldown,
    subscribeOnDeploy,
    owner,
  ]);

  return { investAutomator };
});

export default LasnaAutomatorModule;
