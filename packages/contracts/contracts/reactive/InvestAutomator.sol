// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";

import { AbstractReactive } from "../vendor/reactive-lib-omni/base/AbstractReactive.sol";
import { ISystemContract } from "../vendor/reactive-lib-omni/interfaces/ISystemContract.sol";

/// @title InvestAutomator
/// @notice Reactive Network Lasna contract watching Base Sepolia USDC deposits and WeightsCommitted events.
contract InvestAutomator is AbstractReactive, Ownable {
    uint256 public constant BASE_SEPOLIA_CHAIN_ID = 84532;
    uint64 public constant CALLBACK_GAS_LIMIT = 1_500_000;

    uint256 public constant USDC_TRANSFER_TOPIC0 =
        uint256(keccak256("Transfer(address,address,uint256)"));
    uint256 public constant WEIGHTS_COMMITTED_TOPIC0 =
        uint256(keccak256("WeightsCommitted(uint64,bytes32,bytes32,uint64,bool)"));

    // solhint-disable-next-line immutable-vars-naming
    address public immutable baseSepoliaUsdc;
    // solhint-disable-next-line immutable-vars-naming
    address public immutable hermitTreasury;
    // solhint-disable-next-line immutable-vars-naming
    address public immutable reactiveTriggerAdapter;

    uint256 public minTriggerTransfer;
    uint64 public reconcileCooldown;
    uint64 public lastCallbackAt;
    bool public subscriptionsActive;

    event SubscriptionsActivated();
    event SubscriptionsDeactivated();
    event MinTriggerTransferUpdated(uint256 minTriggerTransfer);
    event ReconcileCooldownUpdated(uint64 reconcileCooldown);
    event DustTransferIgnored(uint256 indexed txHash, uint256 amount);
    event CallbackCooldownActive(uint64 lastCallbackAt, uint64 currentTime);
    event CallbackRequested(
        uint256 indexed chainId,
        address indexed recipient,
        uint256 indexed triggerTopic0,
        uint256 sourceTxHash
    );

    error ZeroAddress();

    /// @param baseSepoliaUsdc_ Base Sepolia USDC token address.
    /// @param hermitTreasury_ Base Sepolia HermitTreasury address.
    /// @param reactiveTriggerAdapter_ Base Sepolia ReactiveTriggerAdapter address.
    /// @param minTriggerTransfer_ Minimum USDC deposit (6 decimals) to trigger callback.
    /// @param reconcileCooldown_ Minimum seconds between callback requests.
    /// @param subscribeOnDeploy_ Whether to subscribe on SYSTEM during construction.
    /// @param initialOwner_ Contract governance owner.
    constructor(
        address baseSepoliaUsdc_,
        address hermitTreasury_,
        address reactiveTriggerAdapter_,
        uint256 minTriggerTransfer_,
        uint64 reconcileCooldown_,
        bool subscribeOnDeploy_,
        address initialOwner_
    ) Ownable(initialOwner_) {
        if (
            baseSepoliaUsdc_ == address(0) ||
            hermitTreasury_ == address(0) ||
            reactiveTriggerAdapter_ == address(0)
        ) {
            revert ZeroAddress();
        }
        baseSepoliaUsdc = baseSepoliaUsdc_;
        hermitTreasury = hermitTreasury_;
        reactiveTriggerAdapter = reactiveTriggerAdapter_;
        minTriggerTransfer = minTriggerTransfer_;
        reconcileCooldown = reconcileCooldown_;

        if (subscribeOnDeploy_) {
            _subscribeAll();
            subscriptionsActive = true;
            emit SubscriptionsActivated();
        }
    }

    /// @notice Activates both Base Sepolia event subscriptions on the Reactive system contract.
    function activateSubscriptions() external onlyOwner {
        if (!subscriptionsActive) {
            _subscribeAll();
            subscriptionsActive = true;
            emit SubscriptionsActivated();
        }
    }

    /// @notice Deactivates both Base Sepolia event subscriptions on the Reactive system contract.
    function deactivateSubscriptions() external onlyOwner {
        if (subscriptionsActive) {
            _unsubscribeAll();
            subscriptionsActive = false;
            emit SubscriptionsDeactivated();
        }
    }

    /// @notice Updates the minimum USDC transfer amount required to request a callback.
    function setMinTriggerTransfer(uint256 newMinTriggerTransfer) external onlyOwner {
        minTriggerTransfer = newMinTriggerTransfer;
        emit MinTriggerTransferUpdated(newMinTriggerTransfer);
    }

    /// @notice Updates the minimum cooldown between callback requests.
    function setReconcileCooldown(uint64 newReconcileCooldown) external onlyOwner {
        reconcileCooldown = newReconcileCooldown;
        emit ReconcileCooldownUpdated(newReconcileCooldown);
    }

    /// @notice Pays any accrued debt to the Reactive system contract from contract balance.
    function coverDebt() external {
        _coverDebt();
    }

    /// @notice Handles incoming Base Sepolia log records from the Reactive system contract.
    function react(LogRecord calldata log_) external onlySystem {
        if (log_.chainId != BASE_SEPOLIA_CHAIN_ID) {
            return;
        }

        bool isQualifyingUsdcDeposit = log_.contractAddress == baseSepoliaUsdc &&
            log_.topic0 == USDC_TRANSFER_TOPIC0 &&
            log_.topic2 == uint256(uint160(hermitTreasury));

        bool isWeightsCommitted = log_.contractAddress == hermitTreasury &&
            log_.topic0 == WEIGHTS_COMMITTED_TOPIC0;

        if (!isQualifyingUsdcDeposit && !isWeightsCommitted) {
            return;
        }

        if (isQualifyingUsdcDeposit) {
            if (log_.data.length < 32) {
                return;
            }
            uint256 amount = abi.decode(log_.data, (uint256));
            if (amount < minTriggerTransfer) {
                emit DustTransferIgnored(log_.txHash, amount);
                return;
            }
        }

        if (
            lastCallbackAt != 0 &&
            block.timestamp < uint256(lastCallbackAt) + uint256(reconcileCooldown)
        ) {
            emit CallbackCooldownActive(lastCallbackAt, uint64(block.timestamp));
            return;
        }

        lastCallbackAt = uint64(block.timestamp);
        bytes memory payload = abi.encodeWithSignature("triggerRebalance(address)", address(0));
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: BASE_SEPOLIA_CHAIN_ID,
                recipient: reactiveTriggerAdapter,
                gasLimit: CALLBACK_GAS_LIMIT,
                payload: payload
            })
        );

        emit CallbackRequested(
            BASE_SEPOLIA_CHAIN_ID,
            reactiveTriggerAdapter,
            log_.topic0,
            log_.txHash
        );
    }

    function _subscribeAll() internal {
        SYSTEM.subscribe(
            BASE_SEPOLIA_CHAIN_ID,
            baseSepoliaUsdc,
            USDC_TRANSFER_TOPIC0,
            REACTIVE_IGNORE,
            uint256(uint160(hermitTreasury)),
            REACTIVE_IGNORE
        );
        SYSTEM.subscribe(
            BASE_SEPOLIA_CHAIN_ID,
            hermitTreasury,
            WEIGHTS_COMMITTED_TOPIC0,
            REACTIVE_IGNORE,
            REACTIVE_IGNORE,
            REACTIVE_IGNORE
        );
    }

    function _unsubscribeAll() internal {
        SYSTEM.unsubscribe(
            BASE_SEPOLIA_CHAIN_ID,
            baseSepoliaUsdc,
            USDC_TRANSFER_TOPIC0,
            REACTIVE_IGNORE,
            uint256(uint160(hermitTreasury)),
            REACTIVE_IGNORE
        );
        SYSTEM.unsubscribe(
            BASE_SEPOLIA_CHAIN_ID,
            hermitTreasury,
            WEIGHTS_COMMITTED_TOPIC0,
            REACTIVE_IGNORE,
            REACTIVE_IGNORE,
            REACTIVE_IGNORE
        );
    }
}
