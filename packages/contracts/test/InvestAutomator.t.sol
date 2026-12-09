// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { InvestAutomator } from "../contracts/reactive/InvestAutomator.sol";
import { AbstractPayer } from "../contracts/vendor/reactive-lib-omni/base/AbstractPayer.sol";
import { IReactive } from "../contracts/vendor/reactive-lib-omni/interfaces/IReactive.sol";
import { MockSystemContract } from "./mocks/MockSystemContract.sol";
import { TestBase } from "./utils/TestBase.sol";

contract InvestAutomatorTest is TestBase {
    address internal constant SYSTEM_ADDRESS = 0x8888888888888888888888888888888888888888;
    uint256 internal constant REACTIVE_IGNORE =
        0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313ad;
    uint256 internal constant BASE_SEPOLIA_CHAIN_ID = 84532;
    uint64 internal constant START_TIME = 1_000_000;
    uint256 internal constant MIN_TRIGGER_TRANSFER = 100_000; // $0.10
    uint64 internal constant RECONCILE_COOLDOWN = 60;

    address internal owner = address(0xA11CE);
    address internal baseUsdc = address(0x036CbD53842c5426634e7929541eC2318f3dCF7e);
    address internal treasury = address(0x74E5);
    address internal adapter = address(0xAD49);
    address internal stranger = address(0xDEAD);

    MockSystemContract internal systemMock;
    InvestAutomator internal automator;

    function setUp() public {
        vm.warp(START_TIME);

        MockSystemContract impl = new MockSystemContract();
        vm.etch(SYSTEM_ADDRESS, address(impl).code);
        systemMock = MockSystemContract(payable(SYSTEM_ADDRESS));

        automator = new InvestAutomator(
            baseUsdc,
            treasury,
            adapter,
            MIN_TRIGGER_TRANSFER,
            RECONCILE_COOLDOWN,
            true,
            owner
        );
    }

    function test_constructor_RegistersBothSubscriptions() public view {
        assertTrue(automator.subscriptionsActive());
        assertEq(systemMock.subscriptionCount(), 2);

        MockSystemContract.Subscription memory sub0 = systemMock.getSubscription(0);
        assertEq(sub0.chainId, BASE_SEPOLIA_CHAIN_ID);
        assertEq(sub0.contractAddress, baseUsdc);
        assertEq(sub0.topic0, automator.USDC_TRANSFER_TOPIC0());
        assertEq(sub0.topic1, REACTIVE_IGNORE);
        assertEq(sub0.topic2, uint256(uint160(treasury)));
        assertEq(sub0.topic3, REACTIVE_IGNORE);
        assertTrue(sub0.active);

        MockSystemContract.Subscription memory sub1 = systemMock.getSubscription(1);
        assertEq(sub1.chainId, BASE_SEPOLIA_CHAIN_ID);
        assertEq(sub1.contractAddress, treasury);
        assertEq(sub1.topic0, automator.WEIGHTS_COMMITTED_TOPIC0());
        assertEq(sub1.topic1, REACTIVE_IGNORE);
        assertEq(sub1.topic2, REACTIVE_IGNORE);
        assertEq(sub1.topic3, REACTIVE_IGNORE);
        assertTrue(sub1.active);
    }

    function test_deactivateAndActivateSubscriptions() public {
        vm.prank(owner);
        automator.deactivateSubscriptions();
        assertFalse(automator.subscriptionsActive());
        assertFalse(systemMock.getSubscription(0).active);
        assertFalse(systemMock.getSubscription(1).active);

        vm.prank(owner);
        automator.activateSubscriptions();
        assertTrue(automator.subscriptionsActive());
        assertEq(systemMock.subscriptionCount(), 4);
    }

    function test_react_RevertWhenNotSystem() public {
        IReactive.LogRecord memory logRecord = _usdcLog(200_000, 1);

        vm.expectRevert(
            abi.encodeWithSelector(
                AbstractPayer.NotAuthorized.selector,
                stranger,
                SYSTEM_ADDRESS
            )
        );
        vm.prank(stranger);
        automator.react(logRecord);
    }

    function test_react_IgnoresDustTransfer() public {
        IReactive.LogRecord memory dustLog = _usdcLog(MIN_TRIGGER_TRANSFER - 1, 101);

        vm.expectEmit(true, false, false, true, address(automator));
        emit InvestAutomator.DustTransferIgnored(101, MIN_TRIGGER_TRANSFER - 1);

        vm.prank(SYSTEM_ADDRESS);
        automator.react(dustLog);

        assertEq(systemMock.callbackCount(), 0);
        assertEq(automator.lastCallbackAt(), 0);
    }

    function test_react_QualifyingUsdcAndWeightsCommittedAndCooldown() public {
        // 1. Qualifying USDC transfer triggers requestCallbackV_1_0
        IReactive.LogRecord memory usdcLog = _usdcLog(250_000, 201);
        bytes memory expectedPayload = abi.encodeWithSignature(
            "triggerRebalance(address)",
            address(0)
        );

        vm.expectEmit(true, true, true, true, address(automator));
        emit InvestAutomator.CallbackRequested(
            BASE_SEPOLIA_CHAIN_ID,
            adapter,
            automator.USDC_TRANSFER_TOPIC0(),
            201
        );

        vm.prank(SYSTEM_ADDRESS);
        automator.react(usdcLog);

        assertEq(systemMock.callbackCount(), 1);
        MockSystemContract.RecordedCallback memory cb0 = systemMock.getCallback(0);
        assertEq(cb0.chainId, BASE_SEPOLIA_CHAIN_ID);
        assertEq(cb0.recipient, adapter);
        assertEq(cb0.gasLimit, 1_500_000);
        assertEq(cb0.payload, expectedPayload);

        // 2. WeightsCommitted immediately within cooldown is throttled
        IReactive.LogRecord memory weightsLog = _weightsCommittedLog(202);
        vm.expectEmit(false, false, false, true, address(automator));
        emit InvestAutomator.CallbackCooldownActive(START_TIME, START_TIME);

        vm.prank(SYSTEM_ADDRESS);
        automator.react(weightsLog);
        assertEq(systemMock.callbackCount(), 1);

        // 3. After reconcileCooldown elapses, WeightsCommitted triggers second callback
        vm.warp(START_TIME + RECONCILE_COOLDOWN);
        vm.prank(SYSTEM_ADDRESS);
        automator.react(weightsLog);

        assertEq(systemMock.callbackCount(), 2);
        MockSystemContract.RecordedCallback memory cb1 = systemMock.getCallback(1);
        assertEq(cb1.chainId, BASE_SEPOLIA_CHAIN_ID);
        assertEq(cb1.recipient, adapter);
        assertEq(cb1.gasLimit, 1_500_000);
        assertEq(cb1.payload, expectedPayload);
    }

    function _usdcLog(uint256 amount, uint256 txHash)
        internal
        view
        returns (IReactive.LogRecord memory)
    {
        return
            IReactive.LogRecord({
                chainId: BASE_SEPOLIA_CHAIN_ID,
                contractAddress: baseUsdc,
                topic0: automator.USDC_TRANSFER_TOPIC0(),
                topic1: uint256(uint160(address(0xCAFE))),
                topic2: uint256(uint160(treasury)),
                topic3: 0,
                data: abi.encode(amount),
                blockNumber: 1234,
                opCode: 3,
                blockHash: 999,
                txHash: txHash,
                logIndex: 0
            });
    }

    function _weightsCommittedLog(uint256 txHash)
        internal
        view
        returns (IReactive.LogRecord memory)
    {
        return
            IReactive.LogRecord({
                chainId: BASE_SEPOLIA_CHAIN_ID,
                contractAddress: treasury,
                topic0: automator.WEIGHTS_COMMITTED_TOPIC0(),
                topic1: 1,
                topic2: uint256(keccak256("thesis")),
                topic3: 0,
                data: abi.encode(keccak256("snapshot"), uint64(26_000_000), true),
                blockNumber: 1235,
                opCode: 3,
                blockHash: 1000,
                txHash: txHash,
                logIndex: 1
            });
    }
}
