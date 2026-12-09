// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { IReactive } from "../../contracts/vendor/reactive-lib-omni/interfaces/IReactive.sol";
import { ISystemContract } from "../../contracts/vendor/reactive-lib-omni/interfaces/ISystemContract.sol";

/// @notice Mock Reactive Network SYSTEM contract etched at 0x8888...8888 for offline Solidity tests.
contract MockSystemContract is ISystemContract {
    struct Subscription {
        uint256 chainId;
        address contractAddress;
        uint256 topic0;
        uint256 topic1;
        uint256 topic2;
        uint256 topic3;
        bool active;
    }

    struct RecordedCallback {
        uint256 chainId;
        address recipient;
        uint64 gasLimit;
        bytes payload;
    }

    Subscription[] public subscriptions;
    RecordedCallback[] public callbacks;
    mapping(address => uint256) public debts;

    receive() external payable {}

    function setDebt(address contract_, uint256 amount_) external {
        debts[contract_] = amount_;
    }

    function debt(address contract_) external view returns (uint256) {
        return debts[contract_];
    }

    function subscribe(
        uint256 chainId_,
        address contract_,
        uint256 topic0_,
        uint256 topic1_,
        uint256 topic2_,
        uint256 topic3_
    ) external {
        subscriptions.push(
            Subscription({
                chainId: chainId_,
                contractAddress: contract_,
                topic0: topic0_,
                topic1: topic1_,
                topic2: topic2_,
                topic3: topic3_,
                active: true
            })
        );
    }

    function unsubscribe(
        uint256 chainId_,
        address contract_,
        uint256 topic0_,
        uint256 topic1_,
        uint256 topic2_,
        uint256 topic3_
    ) external {
        uint256 len = subscriptions.length;
        for (uint256 i = 0; i < len; i++) {
            Subscription storage sub = subscriptions[i];
            if (
                sub.active &&
                sub.chainId == chainId_ &&
                sub.contractAddress == contract_ &&
                sub.topic0 == topic0_ &&
                sub.topic1 == topic1_ &&
                sub.topic2 == topic2_ &&
                sub.topic3 == topic3_
            ) {
                sub.active = false;
                return;
            }
        }
    }

    function requestCallback(CallbackVersion, bytes memory) external {}

    function requestCallbackV_1_0(CallbackConfiguration_V_1_0 memory config_) external {
        callbacks.push(
            RecordedCallback({
                chainId: config_.chainId,
                recipient: config_.recipient,
                gasLimit: config_.gasLimit,
                payload: config_.payload
            })
        );
    }

    function callReact(address reactiveContract, IReactive.LogRecord calldata log_) external {
        IReactive(payable(reactiveContract)).react(log_);
    }

    function subscriptionCount() external view returns (uint256) {
        return subscriptions.length;
    }

    function callbackCount() external view returns (uint256) {
        return callbacks.length;
    }

    function getSubscription(uint256 index) external view returns (Subscription memory) {
        return subscriptions[index];
    }

    function getCallback(uint256 index) external view returns (RecordedCallback memory) {
        return callbacks[index];
    }
}
