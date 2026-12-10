// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";

import { IHermitTreasury } from "../interfaces/IHermitTreasury.sol";
import { AbstractPayer } from "../vendor/reactive-lib-omni/base/AbstractPayer.sol";
import { IPayable } from "../vendor/reactive-lib-omni/interfaces/IPayable.sol";

/// @title ReactiveTriggerAdapter
/// @notice Thin Base Sepolia callback adapter verifying Reactive callbacks before triggering HermitTreasury.
contract ReactiveTriggerAdapter is AbstractPayer, Ownable {
    IHermitTreasury public treasury;
    address public investAutomator;

    event RebalanceTriggered(uint64 indexed epoch, address indexed rvmSender);
    event RebalanceSkipped(uint64 indexed epoch, uint8 reason);
    event InvestAutomatorUpdated(address indexed newInvestAutomator);
    event TreasuryUpdated(address indexed newTreasury);
    event ReserveFunded(address indexed funder, uint256 amount);

    error ZeroAddress();
    error UnauthorizedRvmSender(address provided, address expected);

    /// @param callbackProxy_ Base Sepolia Reactive callback proxy address.
    /// @param treasury_ HermitTreasury contract address on Base Sepolia.
    /// @param investAutomator_ Lasna InvestAutomator RVM sender address (can be zero until wired).
    /// @param initialOwner_ Contract governance owner.
    constructor(
        address callbackProxy_,
        address treasury_,
        address investAutomator_,
        address initialOwner_
    ) AbstractPayer(IPayable(payable(callbackProxy_))) Ownable(initialOwner_) {
        if (callbackProxy_ == address(0) || treasury_ == address(0)) {
            revert ZeroAddress();
        }
        treasury = IHermitTreasury(treasury_);
        investAutomator = investAutomator_;
        if (investAutomator_ != address(0)) {
            emit InvestAutomatorUpdated(investAutomator_);
        }
    }

    /// @notice Callback entry point invoked by Reactive's Base Sepolia callback proxy.
    function triggerRebalance(address rvmSender) external onlyServiceProvider {
        if (investAutomator == address(0) || rvmSender != investAutomator) {
            revert UnauthorizedRvmSender(rvmSender, investAutomator);
        }

        (bool ready, uint8 reason, , uint64 epoch) = treasury.canRebalance();
        if (!ready) {
            emit RebalanceSkipped(epoch, reason);
            return;
        }

        treasury.rebalance();
        emit RebalanceTriggered(epoch, rvmSender);
    }

    /// @notice Sets the authorized Lasna InvestAutomator RVM sender address.
    function setInvestAutomator(address newInvestAutomator) external onlyOwner {
        if (newInvestAutomator == address(0)) {
            revert ZeroAddress();
        }
        investAutomator = newInvestAutomator;
        emit InvestAutomatorUpdated(newInvestAutomator);
    }

    /// @notice Updates the target HermitTreasury contract.
    function setTreasury(address newTreasury) external onlyOwner {
        if (newTreasury == address(0)) {
            revert ZeroAddress();
        }
        treasury = IHermitTreasury(newTreasury);
        emit TreasuryUpdated(newTreasury);
    }

    /// @notice Forwards native ETH to the Reactive callback proxy reserve.
    function fundReserve() external payable {
        _pay(payable(address(_SERVICE_PROVIDER)), msg.value);
        emit ReserveFunded(msg.sender, msg.value);
    }

    /// @notice Pays any accrued callback debt to the service provider from contract balance.
    function coverDebt() external {
        _coverDebt();
    }
}
