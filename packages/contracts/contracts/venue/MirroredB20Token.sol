// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { ERC20 } from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

import { IMirroredB20Token } from "../interfaces/IMirroredB20Token.sol";

/// @title MirroredB20Token
/// @notice Testnet ERC-20 mirroring a Base tokenized stock with a dynamic corporate-action multiplier.
contract MirroredB20Token is ERC20, Ownable, IMirroredB20Token {
    uint256 public constant WAD = 1e18;

    uint256 public multiplier = WAD;
    address public oracle;

    event MultiplierUpdated(uint256 newMultiplier);
    event OracleUpdated(address indexed newOracle);

    error ZeroAddress();
    error InvalidMultiplier();
    error UnauthorizedOracle(address caller);

    modifier onlyOracleOrOwner() {
        if (msg.sender != oracle && msg.sender != owner()) {
            revert UnauthorizedOracle(msg.sender);
        }
        _;
    }

    /// @param name_ ERC-20 token name.
    /// @param symbol_ ERC-20 token symbol.
    /// @param initialOwner_ Contract owner allowed to mint and configure oracle.
    /// @param oracle_ Initial price/multiplier oracle (may be address(0) until wired).
    constructor(
        string memory name_,
        string memory symbol_,
        address initialOwner_,
        address oracle_
    ) ERC20(name_, symbol_) Ownable(initialOwner_) {
        oracle = oracle_;
        if (oracle_ != address(0)) {
            emit OracleUpdated(oracle_);
        }
    }

    /// @notice Updates the 18-decimal share multiplier (1e18 = 1.0x).
    function setMultiplier(uint256 newMultiplier) external onlyOracleOrOwner {
        if (newMultiplier == 0) {
            revert InvalidMultiplier();
        }
        multiplier = newMultiplier;
        emit MultiplierUpdated(newMultiplier);
    }

    /// @notice Sets the authorized multiplier oracle address.
    function setOracle(address newOracle) external onlyOwner {
        if (newOracle == address(0)) {
            revert ZeroAddress();
        }
        oracle = newOracle;
        emit OracleUpdated(newOracle);
    }

    /// @notice Mints mirrored stock tokens to an account (e.g. venue inventory seeding).
    function mint(address to, uint256 amount) external onlyOwner {
        _mint(to, amount);
    }
}
