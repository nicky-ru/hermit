// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { IPayable } from "../../contracts/vendor/reactive-lib-omni/interfaces/IPayable.sol";
import { IPayer } from "../../contracts/vendor/reactive-lib-omni/interfaces/IPayer.sol";

/// @notice Mock Base Sepolia Reactive callback proxy implementing IPayable for adapter tests.
contract MockCallbackProxy is IPayable {
    mapping(address => uint256) public debts;

    receive() external payable {}

    function setDebt(address contract_, uint256 amount_) external {
        debts[contract_] = amount_;
    }

    function debt(address contract_) external view returns (uint256) {
        return debts[contract_];
    }

    function callPay(address payer, uint256 amount) external {
        IPayer(payable(payer)).pay(amount);
    }
}
