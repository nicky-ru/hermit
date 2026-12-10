import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import hre from 'hardhat';
import {
  type Address,
  getAddress,
  getContract,
  keccak256,
  parseAbi,
  stringToHex,
} from 'viem';

import BaseSepoliaCoreModule from '../ignition/modules/BaseSepoliaCore.js';

const WAD = 10n ** 18n;
const ONE_MILLION_SHARES = 1_000_000n * WAD;
const OPERATING_FLOOR = 100_000n;

const mockUsdcAbi = parseAbi([
  'function mint(address to, uint256 amount)',
  'function balanceOf(address account) view returns (uint256)',
]);

const mirroredTokenAbi = parseAbi([
  'function symbol() view returns (string)',
  'function oracle() view returns (address)',
  'function balanceOf(address account) view returns (uint256)',
]);

const venueAbi = parseAbi([
  'function syncPrices(address[] assets, uint256[] prices6Dec, uint256[] multipliers18Dec, uint64 mainnetBlock)',
]);

const treasuryAbi = parseAbi([
  'function allowlistedAsset(address asset) view returns (bool)',
  'function executor() view returns (address)',
  'function lastExecutedEpoch() view returns (uint64)',
  'function canRebalance() view returns (bool ready, uint8 reason, uint256 deployableUsdc, uint64 epoch)',
  'function commitWeights((address[] assets, uint16[] weightsBps, uint256[] referencePrices, bytes32 thesisHash, bytes32 dataSnapshotHash, uint64 mainnetBlockNumber, bool isMarketOpen, uint64 expiresAt, uint64 epoch) target)',
]);

const triggerAdapterAbi = parseAbi([
  'function investAutomator() view returns (address)',
  'function triggerRebalance(address rvmSender)',
]);

describe('BaseSepoliaCore Ignition & End-to-End Rebalance', () => {
  it('deploys BaseSepoliaCore, verifies wiring, and executes cash-triggered + two-way thesis-flip rebalances', async () => {
    const { viem, ignition } = await hre.network.create();
    const publicClient = await viem.getPublicClient();
    const testClient = await viem.getTestClient();
    const wallets = await viem.getWalletClients();

    const ownerClient = wallets[0];
    const callbackProxyClient = wallets[1];
    const automatorClient = wallets[2];
    assert.ok(ownerClient, 'missing owner wallet');
    assert.ok(callbackProxyClient, 'missing callback proxy wallet');
    assert.ok(automatorClient, 'missing automator wallet');

    const mockUsdcDeployed = await viem.deployContract('MockUsdc');
    const mockUsdc = getContract({
      address: mockUsdcDeployed.address,
      abi: mockUsdcAbi,
      client: { public: publicClient, wallet: ownerClient },
    });
    const investAutomatorAddress = automatorClient.account.address;

    const deployed = (await ignition.deploy(BaseSepoliaCoreModule, {
      parameters: {
        BaseSepoliaCore: {
          usdcAddress: mockUsdc.address,
          callbackProxy: callbackProxyClient.account.address,
          investAutomator: investAutomatorAddress,
          owner: ownerClient.account.address,
          brain: ownerClient.account.address,
          oracle: ownerClient.account.address,
        },
      },
    })) as unknown as Record<string, { address: Address }>;

    const client = { public: publicClient, wallet: ownerClient };
    const getAddr = (key: string): Address => {
      const entry = deployed[key];
      assert.ok(entry, `missing deployed contract ${key}`);
      return entry.address;
    };

    const nvdac = getContract({
      address: getAddr('nvdac'),
      abi: mirroredTokenAbi,
      client,
    });
    const aaplc = getContract({
      address: getAddr('aaplc'),
      abi: mirroredTokenAbi,
      client,
    });
    const metac = getContract({
      address: getAddr('metac'),
      abi: mirroredTokenAbi,
      client,
    });
    const googlc = getContract({
      address: getAddr('googlc'),
      abi: mirroredTokenAbi,
      client,
    });
    const venue = getContract({
      address: getAddr('venue'),
      abi: venueAbi,
      client,
    });
    const treasury = getContract({
      address: getAddr('treasury'),
      abi: treasuryAbi,
      client,
    });
    const triggerAdapter = getContract({
      address: getAddr('triggerAdapter'),
      abi: triggerAdapterAbi,
      client: { public: publicClient, wallet: callbackProxyClient },
    });

    // 1. Verify 4 B20 tokens, oracle wiring, and initial venue inventory.
    assert.equal(await nvdac.read.symbol(), 'NVDAc');
    assert.equal(await aaplc.read.symbol(), 'AAPLc');
    assert.equal(await metac.read.symbol(), 'METAc');
    assert.equal(await googlc.read.symbol(), 'GOOGLc');

    for (const token of [nvdac, aaplc, metac, googlc]) {
      assert.equal(
        getAddress(await token.read.oracle()),
        getAddress(venue.address),
      );
      assert.equal(
        await token.read.balanceOf([venue.address]),
        ONE_MILLION_SHARES,
      );
      assert.equal(await treasury.read.allowlistedAsset([token.address]), true);
    }

    assert.equal(
      getAddress(await treasury.read.executor()),
      getAddress(triggerAdapter.address),
    );
    assert.equal(
      getAddress(await triggerAdapter.read.investAutomator()),
      getAddress(investAutomatorAddress),
    );

    // Fund venue with USDC liquidity for two-way sells.
    await mockUsdc.write.mint([venue.address, 100_000_000_000n]);

    // 2. Sync live prices -> commitWeights -> deposit USDC -> triggerRebalance.
    const assets: Address[] = [
      nvdac.address,
      aaplc.address,
      metac.address,
      googlc.address,
    ];
    const refPrices = [100_000_000n, 200_000_000n, 500_000_000n, 150_000_000n];
    const multipliers = [WAD, WAD, WAD, WAD];

    await venue.write.syncPrices([assets, refPrices, multipliers, 26_000_000n]);

    const latestBlock = await publicClient.getBlock();
    await treasury.write.commitWeights([
      {
        assets,
        weightsBps: [4000, 3000, 2000, 0],
        referencePrices: refPrices,
        thesisHash: keccak256(stringToHex('hermit-thesis-epoch-1')),
        dataSnapshotHash: keccak256(stringToHex('hermit-snapshot-epoch-1')),
        mainnetBlockNumber: 26_000_000n,
        isMarketOpen: true,
        expiresAt: latestBlock.timestamp + 3600n,
        epoch: 0n,
      },
    ]);

    await mockUsdc.write.mint([treasury.address, 1_000_000_000n]);

    const [ready1, reason1, , epoch1] = await treasury.read.canRebalance();
    assert.equal(ready1, true);
    assert.equal(reason1, 1);
    assert.equal(epoch1, 1n);

    await triggerAdapter.write.triggerRebalance([investAutomatorAddress]);

    assert.equal(await treasury.read.lastExecutedEpoch(), 1n);
    assert.ok((await nvdac.read.balanceOf([treasury.address])) > 0n);
    assert.ok((await aaplc.read.balanceOf([treasury.address])) > 0n);
    assert.ok((await metac.read.balanceOf([treasury.address])) > 0n);
    assert.equal(await googlc.read.balanceOf([treasury.address]), 0n);
    assert.ok(
      (await mockUsdc.read.balanceOf([treasury.address])) >= OPERATING_FLOOR,
    );

    // 3. Advance past cooldown and execute thesis-flip two-way rebalance (NVDAc -> 0% AVOID, GOOGLc -> 40%).
    await testClient.increaseTime({ seconds: 35 });
    await testClient.mine({ blocks: 1 });

    const blockAfter = await publicClient.getBlock();
    await treasury.write.commitWeights([
      {
        assets,
        weightsBps: [0, 3000, 2000, 4000],
        referencePrices: refPrices,
        thesisHash: keccak256(stringToHex('hermit-thesis-epoch-2')),
        dataSnapshotHash: keccak256(stringToHex('hermit-snapshot-epoch-2')),
        mainnetBlockNumber: 26_000_050n,
        isMarketOpen: true,
        expiresAt: blockAfter.timestamp + 3600n,
        epoch: 0n,
      },
    ]);

    const [ready2, reason2, , epoch2] = await treasury.read.canRebalance();
    assert.equal(ready2, true);
    assert.equal(reason2, 2);
    assert.equal(epoch2, 2n);

    await triggerAdapter.write.triggerRebalance([investAutomatorAddress]);

    assert.equal(await treasury.read.lastExecutedEpoch(), 2n);
    assert.equal(await nvdac.read.balanceOf([treasury.address]), 0n);
    assert.ok((await googlc.read.balanceOf([treasury.address])) > 0n);
    assert.ok(
      (await mockUsdc.read.balanceOf([treasury.address])) >= OPERATING_FLOOR,
    );
  });
});
