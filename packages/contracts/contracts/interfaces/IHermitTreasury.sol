// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

/// @title IHermitTreasury
/// @notice Core interface for Hermit's trigger-agnostic tokenized stock treasury.
interface IHermitTreasury {
    /// @notice Target basket commitment submitted by the autonomous brain.
    struct TargetPortfolio {
        address[] assets;
        uint16[] weightsBps;
        uint256[] referencePrices;
        bytes32 thesisHash;
        bytes32 dataSnapshotHash;
        uint64 mainnetBlockNumber;
        bool isMarketOpen;
        uint64 expiresAt;
        uint64 epoch;
    }

    /// @notice Emitted when the brain commits a new target portfolio allocation.
    event WeightsCommitted(
        uint64 indexed epoch,
        bytes32 indexed thesisHash,
        bytes32 dataSnapshotHash,
        uint64 mainnetBlockNumber,
        bool isMarketOpen
    );

    /// @notice Emitted when a portfolio rebalance completes.
    event RebalanceExecuted(
        uint64 indexed epoch,
        uint256 totalPortfolioUsdc,
        uint256 swapsCount
    );

    /// @notice Commits a new target portfolio allocation subject to on-chain risk limits.
    /// @param target Target allocation parameters and provenance hashes.
    function commitWeights(TargetPortfolio calldata target) external;

    /// @notice Evaluates whether the treasury satisfies all gates to execute a rebalance.
    /// @return ready True if rebalance() can currently execute.
    /// @return reason Machine-readable status code explaining readiness or block reason.
    /// @return deployableUsdc USDC available above the effective cash reserve floor.
    /// @return epoch Current target portfolio epoch.
    function canRebalance()
        external
        view
        returns (bool ready, uint8 reason, uint256 deployableUsdc, uint64 epoch);

    /// @notice Executes two-way portfolio rebalancing (trims overweight/exits first, buys underweight second).
    function rebalance() external;
}
