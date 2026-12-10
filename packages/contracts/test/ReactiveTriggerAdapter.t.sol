// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { IHermitTreasury } from "../contracts/interfaces/IHermitTreasury.sol";
import { HermitTreasury } from "../contracts/core/HermitTreasury.sol";
import { ReactiveTriggerAdapter } from "../contracts/triggers/ReactiveTriggerAdapter.sol";
import { AbstractPayer } from "../contracts/vendor/reactive-lib-omni/base/AbstractPayer.sol";
import { MirroredB20Token } from "../contracts/venue/MirroredB20Token.sol";
import { MirroredB20Venue } from "../contracts/venue/MirroredB20Venue.sol";
import { MockCallbackProxy } from "./mocks/MockCallbackProxy.sol";
import { MockUsdc } from "./mocks/MockUsdc.sol";
import { TestBase } from "./utils/TestBase.sol";

contract ReactiveTriggerAdapterTest is TestBase {
    uint256 internal constant WAD = 1e18;
    uint64 internal constant START_TIME = 1_000_000;

    address internal owner = address(0xA11CE);
    address internal brain = address(0xB4A14);
    address internal oracle = address(0x04AC);
    address internal investAutomator = address(0x14AE);
    address internal wrongSender = address(0xBAD1);
    address internal stranger = address(0xDEAD);

    MockUsdc internal usdc;
    MirroredB20Token internal nvdac;
    MirroredB20Venue internal venue;
    HermitTreasury internal treasury;
    MockCallbackProxy internal callbackProxy;
    ReactiveTriggerAdapter internal adapter;

    function setUp() public {
        vm.warp(START_TIME);

        vm.startPrank(owner);
        usdc = new MockUsdc();
        nvdac = new MirroredB20Token("NVIDIA Mirrored B20", "NVDAc", owner, address(0));
        venue = new MirroredB20Venue(address(usdc), oracle, owner);
        nvdac.setOracle(address(venue));
        nvdac.mint(address(venue), 1_000_000 * WAD);
        usdc.mint(address(venue), 1_000_000e6);

        treasury = new HermitTreasury(
            address(usdc),
            address(venue),
            brain,
            owner,
            owner,
            100_000,
            200_000,
            50_000,
            30
        );
        treasury.setAllowlistedAsset(address(nvdac), true);

        callbackProxy = new MockCallbackProxy();
        adapter = new ReactiveTriggerAdapter(
            address(callbackProxy),
            address(treasury),
            investAutomator,
            owner
        );
        treasury.setExecutor(address(adapter));
        vm.stopPrank();

        address[] memory assets = new address[](1);
        assets[0] = address(nvdac);
        uint256[] memory prices = new uint256[](1);
        prices[0] = 100e6;
        uint256[] memory mults = new uint256[](1);
        mults[0] = WAD;
        vm.prank(oracle);
        venue.syncPrices(assets, prices, mults, 26_000_000);
    }

    function test_triggerRebalance_RevertOnWrongCallbackProxy() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                AbstractPayer.NotAuthorized.selector,
                stranger,
                address(callbackProxy)
            )
        );
        vm.prank(stranger);
        adapter.triggerRebalance(investAutomator);
    }

    function test_triggerRebalance_RevertOnWrongRvmSender() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                ReactiveTriggerAdapter.UnauthorizedRvmSender.selector,
                wrongSender,
                investAutomator
            )
        );
        vm.prank(address(callbackProxy));
        adapter.triggerRebalance(wrongSender);
    }

    function test_triggerRebalance_SkipsGracefullyWhenNotReady() public {
        // No target committed yet -> REASON_NO_TARGET (11)
        vm.expectEmit(true, false, false, true, address(adapter));
        emit ReactiveTriggerAdapter.RebalanceSkipped(0, treasury.REASON_NO_TARGET());

        vm.prank(address(callbackProxy));
        adapter.triggerRebalance(investAutomator);

        assertEq(treasury.lastExecutedEpoch(), 0);
    }

    function test_triggerRebalance_ExecutesWhenReady() public {
        usdc.mint(address(treasury), 100e6);

        address[] memory assets = new address[](1);
        assets[0] = address(nvdac);
        uint16[] memory weights = new uint16[](1);
        weights[0] = 5_000;
        uint256[] memory prices = new uint256[](1);
        prices[0] = 100e6;

        IHermitTreasury.TargetPortfolio memory target = IHermitTreasury.TargetPortfolio({
            assets: assets,
            weightsBps: weights,
            referencePrices: prices,
            thesisHash: keccak256("thesis"),
            dataSnapshotHash: keccak256("snapshot"),
            mainnetBlockNumber: 26_000_000,
            isMarketOpen: true,
            expiresAt: START_TIME + 3_600,
            epoch: 0
        });
        vm.prank(brain);
        treasury.commitWeights(target);

        vm.expectEmit(true, true, false, false, address(adapter));
        emit ReactiveTriggerAdapter.RebalanceTriggered(1, investAutomator);

        vm.prank(address(callbackProxy));
        adapter.triggerRebalance(investAutomator);

        assertEq(treasury.lastExecutedEpoch(), 1);
        assertGt(nvdac.balanceOf(address(treasury)), 0);
    }

    function test_pay_FundReserve_AndCoverDebt() public {
        // 1. fundReserve forwards ETH to callbackProxy
        vm.deal(owner, 5 ether);
        uint256 proxyBefore = address(callbackProxy).balance;

        vm.expectEmit(true, false, false, true, address(adapter));
        emit ReactiveTriggerAdapter.ReserveFunded(owner, 1 ether);

        vm.prank(owner);
        adapter.fundReserve{ value: 1 ether }();
        assertEq(address(callbackProxy).balance, proxyBefore + 1 ether);

        // 2. pay() by callbackProxy pulls ETH from adapter balance
        vm.deal(address(adapter), 2 ether);
        callbackProxy.callPay(address(adapter), 0.4 ether);
        assertEq(address(adapter).balance, 1.6 ether);
        assertEq(address(callbackProxy).balance, proxyBefore + 1.4 ether);

        // Unauthorized caller cannot call pay()
        vm.expectRevert(
            abi.encodeWithSelector(
                AbstractPayer.NotAuthorized.selector,
                stranger,
                address(callbackProxy)
            )
        );
        vm.prank(stranger);
        adapter.pay(0.1 ether);

        // 3. coverDebt() settles callbackProxy.debt(adapter)
        callbackProxy.setDebt(address(adapter), 0.6 ether);
        adapter.coverDebt();
        assertEq(address(adapter).balance, 1.0 ether);
        assertEq(address(callbackProxy).balance, proxyBefore + 2.0 ether);
    }
}
