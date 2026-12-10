// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { IHermitTreasury } from "../contracts/interfaces/IHermitTreasury.sol";
import { HermitTreasury } from "../contracts/core/HermitTreasury.sol";
import { MirroredB20Token } from "../contracts/venue/MirroredB20Token.sol";
import { MirroredB20Venue } from "../contracts/venue/MirroredB20Venue.sol";
import { MockUsdc } from "./mocks/MockUsdc.sol";
import { TestBase } from "./utils/TestBase.sol";

contract HermitTreasuryTest is TestBase {
    uint256 internal constant WAD = 1e18;
    uint64 internal constant START_TIME = 1_000_000;
    uint256 internal constant OPERATING_FLOOR = 100_000; // $0.10
    uint256 internal constant INVEST_THRESHOLD = 200_000; // $0.20
    uint256 internal constant MIN_TRADE_NOTIONAL = 50_000; // $0.05
    uint64 internal constant MIN_COOLDOWN = 30;

    bytes32 internal constant THESIS_HASH = keccak256("thesis-v1");
    bytes32 internal constant SNAPSHOT_HASH = keccak256("snapshot-v1");

    address internal owner = address(0xA11CE);
    address internal brain = address(0xB4A14);
    address internal executor = address(0xE4EC);
    address internal oracle = address(0x04AC);
    address internal stranger = address(0xDEAD);

    MockUsdc internal usdc;
    MirroredB20Token internal nvdac;
    MirroredB20Token internal aaplc;
    MirroredB20Token internal metac;
    MirroredB20Token internal googlc;
    MirroredB20Venue internal venue;
    HermitTreasury internal treasury;

    function setUp() public {
        vm.warp(START_TIME);

        vm.startPrank(owner);
        usdc = new MockUsdc();
        nvdac = new MirroredB20Token("NVIDIA Mirrored B20", "NVDAc", owner, address(0));
        aaplc = new MirroredB20Token("Apple Mirrored B20", "AAPLc", owner, address(0));
        metac = new MirroredB20Token("Meta Mirrored B20", "METAc", owner, address(0));
        googlc = new MirroredB20Token("Alphabet Mirrored B20", "GOOGLc", owner, address(0));

        venue = new MirroredB20Venue(address(usdc), oracle, owner);
        nvdac.setOracle(address(venue));
        aaplc.setOracle(address(venue));
        metac.setOracle(address(venue));
        googlc.setOracle(address(venue));

        // Seed deep venue inventory for unit and fuzz tests.
        nvdac.mint(address(venue), 1_000_000 * WAD);
        aaplc.mint(address(venue), 1_000_000 * WAD);
        metac.mint(address(venue), 1_000_000 * WAD);
        googlc.mint(address(venue), 1_000_000 * WAD);
        usdc.mint(address(venue), 10_000_000e6);

        treasury = new HermitTreasury(
            address(usdc),
            address(venue),
            brain,
            executor,
            owner,
            OPERATING_FLOOR,
            INVEST_THRESHOLD,
            MIN_TRADE_NOTIONAL,
            MIN_COOLDOWN
        );

        treasury.setAllowlistedAsset(address(nvdac), true);
        treasury.setAllowlistedAsset(address(aaplc), true);
        treasury.setAllowlistedAsset(address(metac), true);
        treasury.setAllowlistedAsset(address(googlc), true);
        vm.stopPrank();

        // Sync baseline prices ($100, $200, $500, $150) at 1.0x multiplier.
        _syncDefaultPrices(WAD, WAD, WAD, WAD);
    }

    function _syncDefaultPrices(
        uint256 mNvda,
        uint256 mAapl,
        uint256 mMeta,
        uint256 mGoogl
    ) internal {
        address[] memory assets = new address[](4);
        assets[0] = address(nvdac);
        assets[1] = address(aaplc);
        assets[2] = address(metac);
        assets[3] = address(googlc);

        uint256[] memory prices = new uint256[](4);
        prices[0] = 100e6;
        prices[1] = 200e6;
        prices[2] = 500e6;
        prices[3] = 150e6;

        uint256[] memory mults = new uint256[](4);
        mults[0] = mNvda;
        mults[1] = mAapl;
        mults[2] = mMeta;
        mults[3] = mGoogl;

        vm.prank(oracle);
        venue.syncPrices(assets, prices, mults, 25_000_000);
    }

    function _defaultTarget(
        uint16 w0,
        uint16 w1,
        uint16 w2,
        uint16 w3,
        bool marketOpen,
        uint64 expiresAt
    ) internal view returns (IHermitTreasury.TargetPortfolio memory t) {
        address[] memory assets = new address[](4);
        assets[0] = address(nvdac);
        assets[1] = address(aaplc);
        assets[2] = address(metac);
        assets[3] = address(googlc);

        uint16[] memory weights = new uint16[](4);
        weights[0] = w0;
        weights[1] = w1;
        weights[2] = w2;
        weights[3] = w3;

        uint256[] memory prices = new uint256[](4);
        prices[0] = 100e6;
        prices[1] = 200e6;
        prices[2] = 500e6;
        prices[3] = 150e6;

        t = IHermitTreasury.TargetPortfolio({
            assets: assets,
            weightsBps: weights,
            referencePrices: prices,
            thesisHash: THESIS_HASH,
            dataSnapshotHash: SNAPSHOT_HASH,
            mainnetBlockNumber: 25_000_000,
            isMarketOpen: marketOpen,
            expiresAt: expiresAt,
            epoch: 0
        });
    }

    // -------------------------------------------------------------------------
    // commitWeights tests
    // -------------------------------------------------------------------------

    function test_commitWeights_ValidEmitsAndIncrementsEpoch() public {
        IHermitTreasury.TargetPortfolio memory target = _defaultTarget(
            4_000,
            3_000,
            2_000,
            0,
            true,
            START_TIME + 3_600
        );

        vm.expectEmit(true, true, false, true, address(treasury));
        emit IHermitTreasury.WeightsCommitted(
            1,
            THESIS_HASH,
            SNAPSHOT_HASH,
            25_000_000,
            true
        );

        vm.prank(brain);
        treasury.commitWeights(target);

        assertEq(treasury.weightsEpoch(), 1);
        assertEq(treasury.targetCommittedAt(), START_TIME);

        IHermitTreasury.TargetPortfolio memory stored = treasury.getTargetPortfolio();
        assertEq(stored.epoch, 1);
        assertEq(stored.assets.length, 4);
        assertEq(stored.weightsBps[0], 4_000);
        assertEq(stored.weightsBps[3], 0);
        assertEq(stored.thesisHash, THESIS_HASH);
    }

    function test_commitWeights_RevertWhenNonBrain() public {
        IHermitTreasury.TargetPortfolio memory target = _defaultTarget(
            4_000,
            3_000,
            2_000,
            0,
            true,
            START_TIME + 3_600
        );

        vm.expectRevert(
            abi.encodeWithSelector(HermitTreasury.UnauthorizedBrain.selector, stranger)
        );
        vm.prank(stranger);
        treasury.commitWeights(target);
    }

    function test_commitWeights_RevertWhenEmptyOrTooManyAssets() public {
        IHermitTreasury.TargetPortfolio memory emptyTarget = _defaultTarget(
            0,
            0,
            0,
            0,
            true,
            START_TIME + 3_600
        );
        emptyTarget.assets = new address[](0);
        emptyTarget.weightsBps = new uint16[](0);
        emptyTarget.referencePrices = new uint256[](0);

        vm.expectRevert(
            abi.encodeWithSelector(HermitTreasury.InvalidTargetLength.selector, 0)
        );
        vm.prank(brain);
        treasury.commitWeights(emptyTarget);

        address[] memory sevenAssets = new address[](7);
        uint16[] memory sevenWeights = new uint16[](7);
        uint256[] memory sevenPrices = new uint256[](7);
        for (uint256 i = 0; i < 7; i++) {
            sevenAssets[i] = address(uint160(0x1000 + i));
            sevenWeights[i] = 1_000;
            sevenPrices[i] = 100e6;
        }
        IHermitTreasury.TargetPortfolio memory tooMany = IHermitTreasury.TargetPortfolio({
            assets: sevenAssets,
            weightsBps: sevenWeights,
            referencePrices: sevenPrices,
            thesisHash: THESIS_HASH,
            dataSnapshotHash: SNAPSHOT_HASH,
            mainnetBlockNumber: 25_000_000,
            isMarketOpen: true,
            expiresAt: START_TIME + 3_600,
            epoch: 0
        });

        vm.expectRevert(
            abi.encodeWithSelector(HermitTreasury.InvalidTargetLength.selector, 7)
        );
        vm.prank(brain);
        treasury.commitWeights(tooMany);
    }

    function test_commitWeights_RevertOnDuplicateAsset() public {
        IHermitTreasury.TargetPortfolio memory target = _defaultTarget(
            3_000,
            3_000,
            2_000,
            1_000,
            true,
            START_TIME + 3_600
        );
        target.assets[1] = address(nvdac);

        vm.expectRevert(
            abi.encodeWithSelector(HermitTreasury.DuplicateAsset.selector, address(nvdac))
        );
        vm.prank(brain);
        treasury.commitWeights(target);
    }

    function test_commitWeights_RevertOnNonAllowlistedAsset() public {
        IHermitTreasury.TargetPortfolio memory target = _defaultTarget(
            3_000,
            3_000,
            2_000,
            1_000,
            true,
            START_TIME + 3_600
        );
        address rogue = address(0x9999);
        target.assets[2] = rogue;

        vm.expectRevert(
            abi.encodeWithSelector(HermitTreasury.AssetNotAllowlisted.selector, rogue)
        );
        vm.prank(brain);
        treasury.commitWeights(target);
    }

    function test_commitWeights_RevertOnZeroPrice() public {
        IHermitTreasury.TargetPortfolio memory target = _defaultTarget(
            3_000,
            3_000,
            2_000,
            1_000,
            true,
            START_TIME + 3_600
        );
        target.referencePrices[1] = 0;

        vm.expectRevert(
            abi.encodeWithSelector(HermitTreasury.ZeroReferencePrice.selector, address(aaplc))
        );
        vm.prank(brain);
        treasury.commitWeights(target);
    }

    function test_commitWeights_RevertOnSingleWeightAboveCap() public {
        IHermitTreasury.TargetPortfolio memory target = _defaultTarget(
            5_001,
            2_000,
            1_000,
            0,
            true,
            START_TIME + 3_600
        );

        vm.expectRevert(
            abi.encodeWithSelector(
                HermitTreasury.WeightExceedsCap.selector,
                address(nvdac),
                5_001,
                5_000
            )
        );
        vm.prank(brain);
        treasury.commitWeights(target);
    }

    function test_commitWeights_RevertOnTotalWeightAboveCashReserveCap() public {
        IHermitTreasury.TargetPortfolio memory target = _defaultTarget(
            4_500,
            4_500,
            1,
            0,
            true,
            START_TIME + 3_600
        );

        vm.expectRevert(
            abi.encodeWithSelector(
                HermitTreasury.TotalWeightExceedsCap.selector,
                9_001,
                9_000
            )
        );
        vm.prank(brain);
        treasury.commitWeights(target);
    }

    function test_commitWeights_RevertOnExpiredTarget() public {
        IHermitTreasury.TargetPortfolio memory target = _defaultTarget(
            4_000,
            3_000,
            2_000,
            0,
            true,
            START_TIME
        );

        vm.expectRevert(
            abi.encodeWithSelector(
                HermitTreasury.TargetExpired.selector,
                START_TIME,
                START_TIME
            )
        );
        vm.prank(brain);
        treasury.commitWeights(target);
    }

    function test_commitWeights_RevertOnZeroHashes() public {
        IHermitTreasury.TargetPortfolio memory target = _defaultTarget(
            4_000,
            3_000,
            2_000,
            0,
            true,
            START_TIME + 3_600
        );
        target.thesisHash = bytes32(0);

        vm.expectRevert(HermitTreasury.ZeroHash.selector);
        vm.prank(brain);
        treasury.commitWeights(target);

        target.thesisHash = THESIS_HASH;
        target.dataSnapshotHash = bytes32(0);

        vm.expectRevert(HermitTreasury.ZeroHash.selector);
        vm.prank(brain);
        treasury.commitWeights(target);
    }

    function testFuzz_commitWeights_ConstitutionBounds(
        uint16 w0,
        uint16 w1,
        uint16 w2,
        uint16 w3,
        uint64 ttlOffset
    ) public {
        uint64 ttl = uint64(uint256(ttlOffset) % 7 days);
        uint64 expiresAt = START_TIME + ttl;
        IHermitTreasury.TargetPortfolio memory target = _defaultTarget(
            w0,
            w1,
            w2,
            w3,
            true,
            expiresAt
        );

        uint256 sumWeights = uint256(w0) + uint256(w1) + uint256(w2) + uint256(w3);
        bool singleExceeds = w0 > 5_000 || w1 > 5_000 || w2 > 5_000 || w3 > 5_000;
        bool sumExceeds = sumWeights > 9_000;

        uint64 beforeEpoch = treasury.weightsEpoch();
        if (ttl == 0 || singleExceeds || sumExceeds) {
            vm.expectRevert();
            vm.prank(brain);
            treasury.commitWeights(target);
        } else {
            vm.prank(brain);
            treasury.commitWeights(target);
            assertEq(treasury.weightsEpoch(), beforeEpoch + 1);
        }
    }

    // -------------------------------------------------------------------------
    // canRebalance reason codes
    // -------------------------------------------------------------------------

    function test_canRebalance_AllReasonCodes() public {
        // 1. REASON_NO_TARGET
        (bool ready, uint8 reason, uint256 deployable, uint64 epoch) = treasury.canRebalance();
        assertFalse(ready);
        assertEq(reason, treasury.REASON_NO_TARGET());
        assertEq(deployable, 0);
        assertEq(epoch, 0);

        // 2. REASON_PAUSED
        vm.prank(owner);
        treasury.pause();
        (ready, reason, , ) = treasury.canRebalance();
        assertFalse(ready);
        assertEq(reason, treasury.REASON_PAUSED());

        vm.prank(owner);
        treasury.unpause();

        // Commit an off-hours target (market closed)
        IHermitTreasury.TargetPortfolio memory closedTarget = _defaultTarget(
            4_500,
            4_500,
            0,
            0,
            false,
            START_TIME + 1_000
        );
        vm.prank(brain);
        treasury.commitWeights(closedTarget);

        // 3. REASON_MARKET_CLOSED when allowOffHoursRebalance == false
        (ready, reason, , epoch) = treasury.canRebalance();
        assertFalse(ready);
        assertEq(reason, treasury.REASON_MARKET_CLOSED());
        assertEq(epoch, 1);

        // Allow off-hours -> with 0 USDC, should be REASON_BELOW_THRESHOLD
        vm.prank(owner);
        treasury.setAllowOffHoursRebalance(true);
        (ready, reason, , ) = treasury.canRebalance();
        assertFalse(ready);
        assertEq(reason, treasury.REASON_BELOW_THRESHOLD());

        // Deposit qualifying USDC -> REASON_READY_CASH
        usdc.mint(address(treasury), OPERATING_FLOOR + INVEST_THRESHOLD);
        (ready, reason, deployable, ) = treasury.canRebalance();
        assertTrue(ready);
        assertEq(reason, treasury.REASON_READY_CASH());
        assertGt(deployable, 0);

        // Execute rebalance -> immediately enters REASON_COOLDOWN
        vm.prank(executor);
        treasury.rebalance();
        (ready, reason, , ) = treasury.canRebalance();
        assertFalse(ready);
        assertEq(reason, treasury.REASON_COOLDOWN());

        // Advance past cooldown -> no surplus cash and epoch == lastExecutedEpoch -> REASON_BELOW_THRESHOLD
        vm.warp(START_TIME + MIN_COOLDOWN);
        (ready, reason, , ) = treasury.canRebalance();
        assertFalse(ready);
        assertEq(reason, treasury.REASON_BELOW_THRESHOLD());

        // Commit new epoch shifting weights with no new cash -> REASON_READY_DRIFT
        IHermitTreasury.TargetPortfolio memory shiftedTarget = _defaultTarget(
            0,
            4_500,
            4_500,
            0,
            true,
            START_TIME + 1_000
        );
        vm.prank(brain);
        treasury.commitWeights(shiftedTarget);
        (ready, reason, , epoch) = treasury.canRebalance();
        assertTrue(ready);
        assertEq(reason, treasury.REASON_READY_DRIFT());
        assertEq(epoch, 2);

        // Advance past expiresAt -> REASON_EXPIRED
        vm.warp(START_TIME + 1_000);
        (ready, reason, , ) = treasury.canRebalance();
        assertFalse(ready);
        assertEq(reason, treasury.REASON_EXPIRED());
    }

    // -------------------------------------------------------------------------
    // rebalance execution tests
    // -------------------------------------------------------------------------

    function test_rebalance_CashTriggeredBuyRespectsFloors() public {
        // $100.00 USDC in treasury; operatingFloor = $0.10, minCashReserveBps = 1000 (10% = $10.00).
        uint256 deposit = 100e6;
        usdc.mint(address(treasury), deposit);

        IHermitTreasury.TargetPortfolio memory target = _defaultTarget(
            4_000, // 40% NVDAc ($40)
            3_000, // 30% AAPLc ($30)
            2_000, // 20% METAc ($20)
            0,
            true,
            START_TIME + 3_600
        );
        vm.prank(brain);
        treasury.commitWeights(target);

        vm.expectEmit(true, false, false, false, address(treasury));
        emit IHermitTreasury.RebalanceExecuted(1, deposit, 3);

        vm.prank(executor);
        treasury.rebalance();

        // Effective cash floor is max($0.10, 10% of $100 = $10.00) = $10.00.
        uint256 usdcAfter = usdc.balanceOf(address(treasury));
        assertGe(usdcAfter, OPERATING_FLOOR);
        assertGe(usdcAfter, 10e6);
        assertApproxEqAbs(usdcAfter, 10e6, 5); // integer rounding dust <= 5 micro-USDC

        assertGt(nvdac.balanceOf(address(treasury)), 0);
        assertGt(aaplc.balanceOf(address(treasury)), 0);
        assertGt(metac.balanceOf(address(treasury)), 0);
        assertEq(googlc.balanceOf(address(treasury)), 0);
    }

    function test_rebalance_TwoWayThesisFlipTrimsAvoidFirstThenBuys() public {
        // Phase 1: Initial buy into NVDAc (50%) and AAPLc (40%) with $1,000 USDC.
        usdc.mint(address(treasury), 1_000e6);
        IHermitTreasury.TargetPortfolio memory epoch1 = _defaultTarget(
            5_000,
            4_000,
            0,
            0,
            true,
            START_TIME + 3_600
        );
        vm.prank(brain);
        treasury.commitWeights(epoch1);

        vm.prank(executor);
        treasury.rebalance();

        uint256 nvdaBeforeFlip = nvdac.balanceOf(address(treasury));
        uint256 aaplBeforeFlip = aaplc.balanceOf(address(treasury));
        assertGt(nvdaBeforeFlip, 0);
        assertGt(aaplBeforeFlip, 0);
        assertEq(googlc.balanceOf(address(treasury)), 0);

        // Phase 2: Thesis flip -> NVDAc 0% (AVOID), AAPLc 40%, GOOGLc 50%.
        vm.warp(START_TIME + MIN_COOLDOWN);
        IHermitTreasury.TargetPortfolio memory epoch2 = _defaultTarget(
            0,
            4_000,
            0,
            5_000,
            true,
            START_TIME + 7_200
        );
        vm.prank(brain);
        treasury.commitWeights(epoch2);

        (bool ready, uint8 reason, , ) = treasury.canRebalance();
        assertTrue(ready);
        assertEq(reason, treasury.REASON_READY_DRIFT());

        vm.prank(executor);
        treasury.rebalance();

        // NVDAc completely exited; GOOGLc bought using proceeds; operatingFloor preserved.
        assertEq(nvdac.balanceOf(address(treasury)), 0);
        assertGt(googlc.balanceOf(address(treasury)), 0);
        assertGe(usdc.balanceOf(address(treasury)), OPERATING_FLOOR);
    }

    function test_rebalance_MultiplierAwareValuation() public {
        // Set NVDAc multiplier to 2.0x (2e18).
        _syncDefaultPrices(2 * WAD, WAD, WAD, WAD);

        // Give treasury 1 raw NVDAc token: at 2.0x multiplier & $100 price -> $200 value!
        vm.prank(owner);
        nvdac.mint(address(treasury), 1 * WAD);
        // Plus $200 USDC -> total portfolio = $400.
        usdc.mint(address(treasury), 200e6);

        // Commit target: 50% NVDAc ($200), 40% AAPLc ($160), 10% cash ($40).
        IHermitTreasury.TargetPortfolio memory target = _defaultTarget(
            5_000,
            4_000,
            0,
            0,
            true,
            START_TIME + 3_600
        );
        vm.prank(brain);
        treasury.commitWeights(target);

        (, uint256 totalBefore, , , uint256[] memory valuesBefore, uint256[] memory multsBefore) =
            treasury.getPortfolioSnapshot();
        assertEq(multsBefore[0], 2 * WAD);
        assertEq(valuesBefore[0], 200e6);
        assertEq(totalBefore, 400e6);

        // Rebalance should recognize NVDAc is already at $200 (50%) and buy only AAPLc (~$160).
        vm.prank(executor);
        treasury.rebalance();

        assertEq(nvdac.balanceOf(address(treasury)), 1 * WAD);
        assertGt(aaplc.balanceOf(address(treasury)), 0);
        assertApproxEqAbs(usdc.balanceOf(address(treasury)), 40e6, 10);
    }

    function test_rebalance_RevertsOnSlippageExceeded() public {
        usdc.mint(address(treasury), 100e6);
        // Brain commits reference price $100 for NVDAc.
        IHermitTreasury.TargetPortfolio memory target = _defaultTarget(
            5_000,
            0,
            0,
            0,
            true,
            START_TIME + 3_600
        );
        vm.prank(brain);
        treasury.commitWeights(target);

        // Venue price jumps to $110 (+10%), breaching default 1.5% maxSlippageBps.
        address[] memory assets = new address[](1);
        assets[0] = address(nvdac);
        uint256[] memory prices = new uint256[](1);
        prices[0] = 110e6;
        uint256[] memory mults = new uint256[](1);
        mults[0] = WAD;
        vm.prank(oracle);
        venue.syncPrices(assets, prices, mults, 25_000_005);

        vm.expectRevert();
        vm.prank(executor);
        treasury.rebalance();
    }

    function test_rebalance_AuthAndFallbackDelayEscapeHatch() public {
        usdc.mint(address(treasury), 100e6);
        IHermitTreasury.TargetPortfolio memory target = _defaultTarget(
            4_500,
            4_500,
            0,
            0,
            true,
            START_TIME + 3_600
        );
        vm.prank(brain);
        treasury.commitWeights(target);

        // With fallbackDelay == 0, stranger is rejected.
        vm.expectRevert(
            abi.encodeWithSelector(HermitTreasury.UnauthorizedExecutor.selector, stranger)
        );
        vm.prank(stranger);
        treasury.rebalance();

        // Set fallbackDelay = 600s; stranger is still rejected before delay elapses.
        vm.prank(owner);
        treasury.setFallbackDelay(600);

        vm.warp(START_TIME + 599);
        vm.expectRevert(
            abi.encodeWithSelector(HermitTreasury.UnauthorizedExecutor.selector, stranger)
        );
        vm.prank(stranger);
        treasury.rebalance();

        // At START_TIME + 600, permissionless fallback succeeds.
        vm.warp(START_TIME + 600);
        vm.prank(stranger);
        treasury.rebalance();
        assertEq(treasury.lastExecutedEpoch(), 1);
    }

    function test_rebalance_CooldownAndAntiReplay() public {
        usdc.mint(address(treasury), 100e6);
        IHermitTreasury.TargetPortfolio memory target = _defaultTarget(
            4_500,
            4_500,
            0,
            0,
            true,
            START_TIME + 3_600
        );
        vm.prank(brain);
        treasury.commitWeights(target);

        vm.prank(executor);
        treasury.rebalance();

        // Immediate replay blocked by REASON_COOLDOWN.
        vm.expectRevert(
            abi.encodeWithSelector(
                HermitTreasury.NotReadyToRebalance.selector,
                treasury.REASON_COOLDOWN()
            )
        );
        vm.prank(executor);
        treasury.rebalance();

        // After cooldown, same epoch without surplus cash is blocked by REASON_BELOW_THRESHOLD.
        vm.warp(START_TIME + MIN_COOLDOWN);
        vm.expectRevert(
            abi.encodeWithSelector(
                HermitTreasury.NotReadyToRebalance.selector,
                treasury.REASON_BELOW_THRESHOLD()
            )
        );
        vm.prank(executor);
        treasury.rebalance();
    }

    // -------------------------------------------------------------------------
    // Fuzz tests (256 runs)
    // -------------------------------------------------------------------------

    function testFuzz_rebalance_NeverBreachesOperatingFloor(
        uint256 usdcDeposit,
        uint16 w0,
        uint16 w1
    ) public {
        uint256 deposit = (usdcDeposit % 500_000e6) + OPERATING_FLOOR + INVEST_THRESHOLD;
        uint16 weight0 = uint16(uint256(w0) % 5_001);
        uint16 weight1 = uint16(uint256(w1) % 4_001);
        vm.assume(uint256(weight0) + uint256(weight1) > 0);
        vm.assume(uint256(weight0) + uint256(weight1) <= 9_000);

        usdc.mint(address(treasury), deposit);

        IHermitTreasury.TargetPortfolio memory target = _defaultTarget(
            weight0,
            weight1,
            0,
            0,
            true,
            START_TIME + 3_600
        );
        vm.prank(brain);
        treasury.commitWeights(target);

        vm.prank(executor);
        treasury.rebalance();

        assertGe(
            usdc.balanceOf(address(treasury)),
            OPERATING_FLOOR,
            "operatingFloor breached"
        );
    }

    function testFuzz_rebalance_TwoWayBounds(
        uint256 initialUsdc,
        uint16 nextW0,
        uint16 nextW1,
        uint16 nextW2
    ) public {
        uint256 seedUsdc = (initialUsdc % 100_000e6) + 10e6;
        uint16 w0 = uint16(uint256(nextW0) % 4_001);
        uint16 w1 = uint16(uint256(nextW1) % 4_001);
        uint16 w2 = uint16(uint256(nextW2) % 4_001);
        uint256 sumW = uint256(w0) + uint256(w1) + uint256(w2);
        vm.assume(sumW > 0 && sumW <= 9_000);

        usdc.mint(address(treasury), seedUsdc);
        IHermitTreasury.TargetPortfolio memory epoch1 = _defaultTarget(
            4_500,
            4_500,
            0,
            0,
            true,
            START_TIME + 3_600
        );
        vm.prank(brain);
        treasury.commitWeights(epoch1);
        vm.prank(executor);
        treasury.rebalance();

        vm.warp(START_TIME + MIN_COOLDOWN);
        IHermitTreasury.TargetPortfolio memory epoch2 = _defaultTarget(
            w0,
            w1,
            w2,
            0,
            true,
            START_TIME + 7_200
        );
        vm.prank(brain);
        treasury.commitWeights(epoch2);

        (bool ready, , , ) = treasury.canRebalance();
        if (ready) {
            vm.prank(executor);
            treasury.rebalance();
        }

        assertGe(
            usdc.balanceOf(address(treasury)),
            OPERATING_FLOOR,
            "two-way rebalance breached operatingFloor"
        );
    }
}
