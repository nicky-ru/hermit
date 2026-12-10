// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { Pausable } from "@openzeppelin/contracts/utils/Pausable.sol";
import { ReentrancyGuard } from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import { Math } from "@openzeppelin/contracts/utils/math/Math.sol";

import { IHermitTreasury } from "../interfaces/IHermitTreasury.sol";
import { IMirroredB20Token } from "../interfaces/IMirroredB20Token.sol";
import { IStockExecutionAdapter } from "../interfaces/IStockExecutionAdapter.sol";

/// @title HermitTreasury
/// @notice Rail- and trigger-agnostic tokenized-stock treasury with an enforced on-chain risk constitution.
// solhint-disable-next-line max-states-count
contract HermitTreasury is IHermitTreasury, Ownable, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint8 public constant MAX_ASSETS = 6;
    uint256 public constant BPS_DENOMINATOR = 10_000;
    uint256 public constant WAD = 1e18;
    uint16 public constant MAX_SLIPPAGE_CAP_BPS = 2_000;

    uint8 public constant REASON_READY_CASH = 1;
    uint8 public constant REASON_READY_DRIFT = 2;
    uint8 public constant REASON_PAUSED = 10;
    uint8 public constant REASON_NO_TARGET = 11;
    uint8 public constant REASON_EXPIRED = 12;
    uint8 public constant REASON_COOLDOWN = 13;
    uint8 public constant REASON_MARKET_CLOSED = 14;
    uint8 public constant REASON_BELOW_THRESHOLD = 15;

    // solhint-disable-next-line immutable-vars-naming
    IERC20 public immutable usdc;

    mapping(address => bool) public allowlistedAsset;

    uint16 public maxAssetWeightBps = 5_000;
    uint16 public minCashReserveBps = 1_000;
    uint256 public operatingFloor;
    uint256 public investThreshold;
    uint256 public minTradeNotional;
    uint16 public minDriftBps = 300;
    uint16 public maxSlippageBps = 150;
    uint64 public minCooldown;
    uint64 public fallbackDelay;
    bool public allowOffHoursRebalance;

    address public brain;
    address public executor;
    IStockExecutionAdapter public swapVenue;

    uint64 public weightsEpoch;
    uint64 public lastExecutedEpoch;
    uint64 public lastRebalanceAt;
    uint64 public targetCommittedAt;

    TargetPortfolio private _target;

    event AllowlistedAssetUpdated(address indexed asset, bool allowed);
    event BrainUpdated(address indexed newBrain);
    event ExecutorUpdated(address indexed newExecutor);
    event SwapVenueUpdated(address indexed newSwapVenue);
    event RiskParamsUpdated(
        uint16 maxAssetWeightBps,
        uint16 minCashReserveBps,
        uint16 minDriftBps,
        uint16 maxSlippageBps
    );
    event OperatingParamsUpdated(
        uint256 operatingFloor,
        uint256 investThreshold,
        uint256 minTradeNotional,
        uint64 minCooldown
    );
    event AllowOffHoursRebalanceUpdated(bool allowed);
    event FallbackDelayUpdated(uint64 fallbackDelay);

    error ZeroAddress();
    error UnauthorizedBrain(address caller);
    error UnauthorizedExecutor(address caller);
    error InvalidTargetLength(uint256 count);
    error ArrayLengthMismatch();
    error TargetExpired(uint64 expiresAt, uint256 currentTime);
    error ZeroHash();
    error AssetNotAllowlisted(address asset);
    error DuplicateAsset(address asset);
    error ZeroReferencePrice(address asset);
    error WeightExceedsCap(address asset, uint16 weightBps, uint16 capBps);
    error TotalWeightExceedsCap(uint256 totalWeightBps, uint256 maxTotalWeightBps);
    error NotReadyToRebalance(uint8 reason);
    error InvalidRiskParams();

    modifier onlyBrain() {
        if (msg.sender != brain) {
            revert UnauthorizedBrain(msg.sender);
        }
        _;
    }

    /// @param usdc_ Address of the base USDC ERC-20 token.
    /// @param swapVenue_ Initial stock execution adapter.
    /// @param brain_ Authorized address allowed to commit target weights.
    /// @param executor_ Authorized automation executor address.
    /// @param initialOwner_ Treasury governance owner.
    /// @param operatingFloor_ Minimum liquid USDC retained after buys.
    /// @param investThreshold_ Surplus USDC above floor required to trigger cash deployment.
    /// @param minTradeNotional_ Minimum USDC trade size to prevent dust swaps.
    /// @param minCooldown_ Minimum seconds between rebalance executions.
    constructor(
        address usdc_,
        address swapVenue_,
        address brain_,
        address executor_,
        address initialOwner_,
        uint256 operatingFloor_,
        uint256 investThreshold_,
        uint256 minTradeNotional_,
        uint64 minCooldown_
    ) Ownable(initialOwner_) {
        if (
            usdc_ == address(0) ||
            swapVenue_ == address(0) ||
            brain_ == address(0) ||
            executor_ == address(0)
        ) {
            revert ZeroAddress();
        }
        usdc = IERC20(usdc_);
        swapVenue = IStockExecutionAdapter(swapVenue_);
        brain = brain_;
        executor = executor_;
        operatingFloor = operatingFloor_;
        investThreshold = investThreshold_;
        minTradeNotional = minTradeNotional_;
        minCooldown = minCooldown_;
    }

    /// @inheritdoc IHermitTreasury
    function commitWeights(TargetPortfolio calldata target) external onlyBrain {
        uint256 len = target.assets.length;
        if (len == 0 || len > MAX_ASSETS) {
            revert InvalidTargetLength(len);
        }
        if (target.weightsBps.length != len || target.referencePrices.length != len) {
            revert ArrayLengthMismatch();
        }
        if (target.expiresAt <= block.timestamp) {
            revert TargetExpired(target.expiresAt, block.timestamp);
        }
        if (target.thesisHash == bytes32(0) || target.dataSnapshotHash == bytes32(0)) {
            revert ZeroHash();
        }

        uint256 totalWeightBps;
        for (uint256 i = 0; i < len; i++) {
            address asset = target.assets[i];
            if (!allowlistedAsset[asset]) {
                revert AssetNotAllowlisted(asset);
            }
            for (uint256 j = 0; j < i; j++) {
                if (target.assets[j] == asset) {
                    revert DuplicateAsset(asset);
                }
            }
            if (target.referencePrices[i] == 0) {
                revert ZeroReferencePrice(asset);
            }
            uint16 weight = target.weightsBps[i];
            if (weight > maxAssetWeightBps) {
                revert WeightExceedsCap(asset, weight, maxAssetWeightBps);
            }
            totalWeightBps += weight;
        }

        uint256 maxTotalWeightBps = BPS_DENOMINATOR - minCashReserveBps;
        if (totalWeightBps > maxTotalWeightBps) {
            revert TotalWeightExceedsCap(totalWeightBps, maxTotalWeightBps);
        }

        weightsEpoch += 1;
        uint64 newEpoch = weightsEpoch;

        _target.assets = target.assets;
        _target.weightsBps = target.weightsBps;
        _target.referencePrices = target.referencePrices;
        _target.thesisHash = target.thesisHash;
        _target.dataSnapshotHash = target.dataSnapshotHash;
        _target.mainnetBlockNumber = target.mainnetBlockNumber;
        _target.isMarketOpen = target.isMarketOpen;
        _target.expiresAt = target.expiresAt;
        _target.epoch = newEpoch;
        targetCommittedAt = uint64(block.timestamp);

        emit WeightsCommitted(
            newEpoch,
            target.thesisHash,
            target.dataSnapshotHash,
            target.mainnetBlockNumber,
            target.isMarketOpen
        );
    }

    /// @inheritdoc IHermitTreasury
    function canRebalance()
        public
        view
        returns (bool ready, uint8 reason, uint256 deployableUsdc, uint64 epoch)
    {
        if (paused()) {
            return (false, REASON_PAUSED, 0, weightsEpoch);
        }
        if (weightsEpoch == 0 || _target.assets.length == 0) {
            return (false, REASON_NO_TARGET, 0, 0);
        }
        epoch = _target.epoch;
        if (block.timestamp >= _target.expiresAt) {
            return (false, REASON_EXPIRED, 0, epoch);
        }
        if (lastRebalanceAt != 0 && block.timestamp < uint256(lastRebalanceAt) + uint256(minCooldown)) {
            return (false, REASON_COOLDOWN, 0, epoch);
        }
        if (!_target.isMarketOpen && !allowOffHoursRebalance) {
            return (false, REASON_MARKET_CLOSED, 0, epoch);
        }

        (
            uint256 usdcBal,
            uint256 totalPortfolioUsdc,
            uint256 totalTargetWeightBps,
            uint256 maxDriftBps,
            ,
            ,

        ) = _evaluatePortfolio();

        uint256 effectiveFloor = Math.max(
            operatingFloor,
            Math.mulDiv(totalPortfolioUsdc, minCashReserveBps, BPS_DENOMINATOR)
        );
        deployableUsdc = usdcBal > effectiveFloor ? usdcBal - effectiveFloor : 0;

        if (deployableUsdc >= investThreshold && totalTargetWeightBps > 0) {
            return (true, REASON_READY_CASH, deployableUsdc, epoch);
        }
        if (totalPortfolioUsdc > 0 && epoch > lastExecutedEpoch && maxDriftBps >= minDriftBps) {
            return (true, REASON_READY_DRIFT, deployableUsdc, epoch);
        }

        return (false, REASON_BELOW_THRESHOLD, deployableUsdc, epoch);
    }

    /// @inheritdoc IHermitTreasury
    function rebalance() external nonReentrant {
        uint64 referenceTime = lastRebalanceAt == 0 ? targetCommittedAt : lastRebalanceAt;
        bool isExecutor = msg.sender == executor;
        bool isFallback = fallbackDelay > 0 &&
            referenceTime > 0 &&
            block.timestamp >= uint256(referenceTime) + uint256(fallbackDelay);
        if (!isExecutor && !isFallback) {
            revert UnauthorizedExecutor(msg.sender);
        }

        (bool ready, uint8 reason, , ) = canRebalance();
        if (!ready) {
            revert NotReadyToRebalance(reason);
        }

        uint64 currentEpoch = _target.epoch;
        lastRebalanceAt = uint64(block.timestamp);
        lastExecutedEpoch = currentEpoch;

        (
            ,
            uint256 totalPortfolioUsdc,
            ,
            ,
            uint256[] memory balances,
            uint256[] memory assetValues,
            uint256[] memory multipliers
        ) = _evaluatePortfolio();

        uint256 swapsCount = _executeTrimPass(totalPortfolioUsdc, balances, assetValues, multipliers);
        swapsCount += _executeBuyPass(totalPortfolioUsdc, assetValues, multipliers);

        emit RebalanceExecuted(currentEpoch, totalPortfolioUsdc, swapsCount);
    }

    /// @notice Updates asset allowlist status.
    function setAllowlistedAsset(address asset, bool allowed) external onlyOwner {
        if (asset == address(0)) {
            revert ZeroAddress();
        }
        allowlistedAsset[asset] = allowed;
        emit AllowlistedAssetUpdated(asset, allowed);
    }

    /// @notice Updates the authorized brain address.
    function setBrain(address newBrain) external onlyOwner {
        if (newBrain == address(0)) {
            revert ZeroAddress();
        }
        brain = newBrain;
        emit BrainUpdated(newBrain);
    }

    /// @notice Updates the authorized automation executor address.
    function setExecutor(address newExecutor) external onlyOwner {
        if (newExecutor == address(0)) {
            revert ZeroAddress();
        }
        executor = newExecutor;
        emit ExecutorUpdated(newExecutor);
    }

    /// @notice Updates the pluggable stock execution venue adapter.
    function setSwapVenue(address newSwapVenue) external onlyOwner {
        if (newSwapVenue == address(0)) {
            revert ZeroAddress();
        }
        swapVenue = IStockExecutionAdapter(newSwapVenue);
        emit SwapVenueUpdated(newSwapVenue);
    }

    /// @notice Updates constitution risk parameters with strict sanity bounds.
    function setRiskParams(
        uint16 maxAssetWeightBps_,
        uint16 minCashReserveBps_,
        uint16 minDriftBps_,
        uint16 maxSlippageBps_
    ) external onlyOwner {
        if (
            maxAssetWeightBps_ == 0 ||
            maxAssetWeightBps_ > BPS_DENOMINATOR ||
            minCashReserveBps_ >= BPS_DENOMINATOR ||
            minDriftBps_ > BPS_DENOMINATOR ||
            maxSlippageBps_ > MAX_SLIPPAGE_CAP_BPS
        ) {
            revert InvalidRiskParams();
        }
        maxAssetWeightBps = maxAssetWeightBps_;
        minCashReserveBps = minCashReserveBps_;
        minDriftBps = minDriftBps_;
        maxSlippageBps = maxSlippageBps_;
        emit RiskParamsUpdated(
            maxAssetWeightBps_,
            minCashReserveBps_,
            minDriftBps_,
            maxSlippageBps_
        );
    }

    /// @notice Updates cash floor, trigger threshold, dust notional, and cooldown.
    function setOperatingParams(
        uint256 operatingFloor_,
        uint256 investThreshold_,
        uint256 minTradeNotional_,
        uint64 minCooldown_
    ) external onlyOwner {
        operatingFloor = operatingFloor_;
        investThreshold = investThreshold_;
        minTradeNotional = minTradeNotional_;
        minCooldown = minCooldown_;
        emit OperatingParamsUpdated(
            operatingFloor_,
            investThreshold_,
            minTradeNotional_,
            minCooldown_
        );
    }

    /// @notice Toggles whether rebalancing is permitted when market status is closed.
    function setAllowOffHoursRebalance(bool allowed) external onlyOwner {
        allowOffHoursRebalance = allowed;
        emit AllowOffHoursRebalanceUpdated(allowed);
    }

    /// @notice Updates the permissionless fallback delay (0 disables fallback).
    function setFallbackDelay(uint64 newFallbackDelay) external onlyOwner {
        fallbackDelay = newFallbackDelay;
        emit FallbackDelayUpdated(newFallbackDelay);
    }

    /// @notice Pauses rebalancing execution.
    function pause() external onlyOwner {
        _pause();
    }

    /// @notice Unpauses rebalancing execution.
    function unpause() external onlyOwner {
        _unpause();
    }

    /// @notice Returns the currently committed target portfolio struct.
    function getTargetPortfolio() external view returns (TargetPortfolio memory) {
        return _target;
    }

    /// @notice Returns current USDC balance, total portfolio valuation, and per-asset holdings snapshot.
    function getPortfolioSnapshot()
        external
        view
        returns (
            uint256 usdcBalance,
            uint256 totalPortfolioUsdc,
            address[] memory assets,
            uint256[] memory balances,
            uint256[] memory valuesUsdc,
            uint256[] memory multipliers
        )
    {
        (
            usdcBalance,
            totalPortfolioUsdc,
            ,
            ,
            balances,
            valuesUsdc,
            multipliers
        ) = _evaluatePortfolio();
        assets = _target.assets;
    }

    function _evaluatePortfolio()
        internal
        view
        returns (
            uint256 usdcBal,
            uint256 totalPortfolioUsdc,
            uint256 totalTargetWeightBps,
            uint256 maxDriftBps,
            uint256[] memory balances,
            uint256[] memory assetValues,
            uint256[] memory multipliers
        )
    {
        usdcBal = usdc.balanceOf(address(this));
        uint256 len = _target.assets.length;
        balances = new uint256[](len);
        assetValues = new uint256[](len);
        multipliers = new uint256[](len);

        uint256 totalAssetUsdc;
        for (uint256 i = 0; i < len; i++) {
            address asset = _target.assets[i];
            uint256 bal = IERC20(asset).balanceOf(address(this));
            uint256 mult = _readMultiplier(asset);
            uint256 val = _assetValueUsdc(bal, _target.referencePrices[i], mult);
            balances[i] = bal;
            multipliers[i] = mult;
            assetValues[i] = val;
            totalAssetUsdc += val;
            totalTargetWeightBps += _target.weightsBps[i];
        }

        totalPortfolioUsdc = usdcBal + totalAssetUsdc;

        for (uint256 i = 0; i < len; i++) {
            uint256 currentWeightBps = totalPortfolioUsdc == 0
                ? 0
                : Math.mulDiv(assetValues[i], BPS_DENOMINATOR, totalPortfolioUsdc);
            uint256 targetWeightBps = _target.weightsBps[i];
            uint256 drift = currentWeightBps > targetWeightBps
                ? currentWeightBps - targetWeightBps
                : targetWeightBps - currentWeightBps;
            if (drift > maxDriftBps) {
                maxDriftBps = drift;
            }
        }
    }

    function _executeTrimPass(
        uint256 totalPortfolioUsdc,
        uint256[] memory balances,
        uint256[] memory assetValues,
        uint256[] memory multipliers
    ) internal returns (uint256 swapsCount) {
        uint256 len = _target.assets.length;
        for (uint256 i = 0; i < len; i++) {
            uint16 weightBps = _target.weightsBps[i];
            uint256 targetVal = Math.mulDiv(totalPortfolioUsdc, weightBps, BPS_DENOMINATOR);
            uint256 currentVal = assetValues[i];
            if (currentVal <= targetVal) {
                continue;
            }

            uint256 excessUsdc = currentVal - targetVal;
            if (excessUsdc < minTradeNotional) {
                continue;
            }

            uint256 sellRaw = weightBps == 0
                ? balances[i]
                : Math.mulDiv(balances[i], excessUsdc, currentVal);
            if (sellRaw == 0) {
                continue;
            }

            address asset = _target.assets[i];
            uint256 expectedUsdcOut = _assetValueUsdc(
                sellRaw,
                _target.referencePrices[i],
                multipliers[i]
            );
            uint256 minUsdcOut = Math.mulDiv(
                expectedUsdcOut,
                BPS_DENOMINATOR - maxSlippageBps,
                BPS_DENOMINATOR
            );

            IERC20(asset).forceApprove(address(swapVenue), sellRaw);
            swapVenue.swapStockForUsdc(asset, sellRaw, minUsdcOut, address(this));
            IERC20(asset).forceApprove(address(swapVenue), 0);
            swapsCount += 1;
        }
    }

    function _executeBuyPass(
        uint256 totalPortfolioUsdc,
        uint256[] memory assetValues,
        uint256[] memory multipliers
    ) internal returns (uint256 swapsCount) {
        uint256 usdcBalAfterTrim = usdc.balanceOf(address(this));
        uint256 effectiveFloor = Math.max(
            operatingFloor,
            Math.mulDiv(totalPortfolioUsdc, minCashReserveBps, BPS_DENOMINATOR)
        );
        if (usdcBalAfterTrim <= effectiveFloor) {
            return 0;
        }

        uint256 availableToSpend = usdcBalAfterTrim - effectiveFloor;
        uint256 len = _target.assets.length;
        uint256[] memory deficits = new uint256[](len);
        uint256 totalDeficit;

        for (uint256 i = 0; i < len; i++) {
            uint256 targetVal = Math.mulDiv(
                totalPortfolioUsdc,
                _target.weightsBps[i],
                BPS_DENOMINATOR
            );
            if (targetVal > assetValues[i]) {
                uint256 deficit = targetVal - assetValues[i];
                deficits[i] = deficit;
                totalDeficit += deficit;
            }
        }

        if (totalDeficit == 0) {
            return 0;
        }

        uint256 spendBudget = Math.min(availableToSpend, totalDeficit);
        for (uint256 i = 0; i < len; i++) {
            if (deficits[i] == 0) {
                continue;
            }
            if (_buyUnderweightAsset(i, spendBudget, deficits[i], totalDeficit, multipliers[i])) {
                swapsCount += 1;
            }
        }
    }

    function _buyUnderweightAsset(
        uint256 index,
        uint256 spendBudget,
        uint256 deficit,
        uint256 totalDeficit,
        uint256 multiplier
    ) internal returns (bool executed) {
        uint256 spend = Math.mulDiv(spendBudget, deficit, totalDeficit);
        uint256 currentUsdc = usdc.balanceOf(address(this));
        uint256 maxSafeSpend = currentUsdc > operatingFloor
            ? currentUsdc - operatingFloor
            : 0;
        if (spend > maxSafeSpend) {
            spend = maxSafeSpend;
        }
        if (spend == 0 || spend < minTradeNotional) {
            return false;
        }

        uint256 expectedEffectiveShares = Math.mulDiv(
            spend,
            WAD,
            _target.referencePrices[index]
        );
        uint256 expectedRawTokens = Math.mulDiv(
            expectedEffectiveShares,
            WAD,
            multiplier
        );
        uint256 minTokenOut = Math.mulDiv(
            expectedRawTokens,
            BPS_DENOMINATOR - maxSlippageBps,
            BPS_DENOMINATOR
        );

        address asset = _target.assets[index];
        usdc.forceApprove(address(swapVenue), spend);
        swapVenue.swapUsdcForStock(asset, spend, minTokenOut, address(this));
        usdc.forceApprove(address(swapVenue), 0);
        return true;
    }

    function _readMultiplier(address asset) internal view returns (uint256) {
        try IMirroredB20Token(asset).multiplier() returns (uint256 m) {
            return m == 0 ? WAD : m;
        } catch {
            return WAD;
        }
    }

    function _assetValueUsdc(
        uint256 rawBalance,
        uint256 price6Dec,
        uint256 multiplier
    ) internal pure returns (uint256) {
        if (rawBalance == 0) {
            return 0;
        }
        uint256 effectiveShares = Math.mulDiv(rawBalance, multiplier, WAD);
        return Math.mulDiv(effectiveShares, price6Dec, WAD);
    }
}
