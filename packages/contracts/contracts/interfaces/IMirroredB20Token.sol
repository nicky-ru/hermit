// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title IMirroredB20Token
/// @notice Interface for mirrored Base tokenized stock ERC-20 tokens with corporate-action multiplier.
interface IMirroredB20Token is IERC20 {
    /// @notice Returns the 18-decimal share multiplier (1e18 = 1.0x).
    function multiplier() external view returns (uint256);
}
