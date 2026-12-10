// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { ReentrancyGuard } from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import { Math } from "@openzeppelin/contracts/utils/math/Math.sol";

import { IMirroredB20Token } from "../interfaces/IMirroredB20Token.sol";
import { IStockExecutionAdapter } from "../interfaces/IStockExecutionAdapter.sol";
import { MirroredB20Token } from "./MirroredB20Token.sol";

/// @title MirroredB20Venue
/// @notice Base Sepolia stock execution adapter settling swaps at synced Base Mainnet NAV/DEX prices.
contract MirroredB20Venue is IStockExecutionAdapter, Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant WAD = 1e18;
    uint256 public constant BPS_DENOMINATOR = 10_000;
    uint16 public constant MAX_FEE_BPS = 500;

    // solhint-disable-next-line immutable-vars-naming
    IERC20 public immutable usdc;
    address public oracle;
    uint16 public feeBps = 5;

    mapping(address => uint256) public prices6Dec;
    uint64 public lastMainnetBlock;
    uint64 public lastSyncedAt;

    event PricesSynced(uint64 indexed mainnetBlock, uint256 assetCount);
    event OracleUpdated(address indexed newOracle);
    event FeeBpsUpdated(uint16 newFeeBps);
    event LiquidityWithdrawn(address indexed token, address indexed to, uint256 amount);
    event StockPurchased(
        address indexed buyer,
        address indexed recipient,
        address indexed asset,
        uint256 usdcIn,
        uint256 tokenOut,
        uint256 price6Dec,
        uint256 multiplier
    );
    event StockSold(
        address indexed seller,
        address indexed recipient,
        address indexed asset,
        uint256 tokenIn,
        uint256 usdcOut,
        uint256 price6Dec,
        uint256 multiplier
    );

    error ZeroAddress();
    error ZeroAmount();
    error UnauthorizedOracle(address caller);
    error ArrayLengthMismatch();
    error EmptyAssetList();
    error InvalidPrice(address asset);
    error InvalidMultiplier(address asset);
    error InvalidFeeBps(uint16 feeBps);
    error PriceNotSet(address asset);
    error SlippageExceeded(uint256 actual, uint256 minimum);
    error InsufficientVenueLiquidity(address token, uint256 required, uint256 available);

    modifier onlyOracleOrOwner() {
        if (msg.sender != oracle && msg.sender != owner()) {
            revert UnauthorizedOracle(msg.sender);
        }
        _;
    }

    /// @param usdc_ Address of testnet USDC token.
    /// @param oracle_ Address authorized to sync live prices and multipliers.
    /// @param initialOwner_ Venue governance owner.
    constructor(
        address usdc_,
        address oracle_,
        address initialOwner_
    ) Ownable(initialOwner_) {
        if (usdc_ == address(0) || oracle_ == address(0)) {
            revert ZeroAddress();
        }
        usdc = IERC20(usdc_);
        oracle = oracle_;
    }

    /// @notice Syncs live 6-decimal USDC prices and 18-decimal token multipliers from Base Mainnet state.
    function syncPrices(
        address[] calldata assets,
        uint256[] calldata prices6Dec_,
        uint256[] calldata multipliers18Dec,
        uint64 mainnetBlock
    ) external onlyOracleOrOwner {
        uint256 len = assets.length;
        if (len == 0) {
            revert EmptyAssetList();
        }
        if (prices6Dec_.length != len || multipliers18Dec.length != len) {
            revert ArrayLengthMismatch();
        }

        for (uint256 i = 0; i < len; i++) {
            address asset = assets[i];
            if (asset == address(0)) {
                revert ZeroAddress();
            }
            if (prices6Dec_[i] == 0) {
                revert InvalidPrice(asset);
            }
            if (multipliers18Dec[i] == 0) {
                revert InvalidMultiplier(asset);
            }

            prices6Dec[asset] = prices6Dec_[i];
            MirroredB20Token(asset).setMultiplier(multipliers18Dec[i]);
        }

        lastMainnetBlock = mainnetBlock;
        lastSyncedAt = uint64(block.timestamp);
        emit PricesSynced(mainnetBlock, len);
    }

    /// @inheritdoc IStockExecutionAdapter
    function swapUsdcForStock(
        address asset,
        uint256 usdcIn,
        uint256 minTokenOut,
        address recipient
    ) external nonReentrant returns (uint256 tokenOut) {
        if (recipient == address(0)) {
            revert ZeroAddress();
        }
        if (usdcIn == 0) {
            revert ZeroAmount();
        }
        uint256 price6Dec = prices6Dec[asset];
        if (price6Dec == 0) {
            revert PriceNotSet(asset);
        }

        uint256 mult = _readMultiplier(asset);
        uint256 fee = Math.mulDiv(usdcIn, feeBps, BPS_DENOMINATOR);
        uint256 netUsdc = usdcIn - fee;
        uint256 effectiveShares = Math.mulDiv(netUsdc, WAD, price6Dec);
        tokenOut = Math.mulDiv(effectiveShares, WAD, mult);

        if (tokenOut < minTokenOut) {
            revert SlippageExceeded(tokenOut, minTokenOut);
        }
        uint256 available = IERC20(asset).balanceOf(address(this));
        if (available < tokenOut) {
            revert InsufficientVenueLiquidity(asset, tokenOut, available);
        }

        usdc.safeTransferFrom(msg.sender, address(this), usdcIn);
        IERC20(asset).safeTransfer(recipient, tokenOut);

        emit StockPurchased(msg.sender, recipient, asset, usdcIn, tokenOut, price6Dec, mult);
    }

    /// @inheritdoc IStockExecutionAdapter
    function swapStockForUsdc(
        address asset,
        uint256 tokenIn,
        uint256 minUsdcOut,
        address recipient
    ) external nonReentrant returns (uint256 usdcOut) {
        if (recipient == address(0)) {
            revert ZeroAddress();
        }
        if (tokenIn == 0) {
            revert ZeroAmount();
        }
        uint256 price6Dec = prices6Dec[asset];
        if (price6Dec == 0) {
            revert PriceNotSet(asset);
        }

        uint256 mult = _readMultiplier(asset);
        uint256 effectiveShares = Math.mulDiv(tokenIn, mult, WAD);
        uint256 grossUsdc = Math.mulDiv(effectiveShares, price6Dec, WAD);
        uint256 fee = Math.mulDiv(grossUsdc, feeBps, BPS_DENOMINATOR);
        usdcOut = grossUsdc - fee;

        if (usdcOut < minUsdcOut) {
            revert SlippageExceeded(usdcOut, minUsdcOut);
        }
        uint256 available = usdc.balanceOf(address(this));
        if (available < usdcOut) {
            revert InsufficientVenueLiquidity(address(usdc), usdcOut, available);
        }

        IERC20(asset).safeTransferFrom(msg.sender, address(this), tokenIn);
        usdc.safeTransfer(recipient, usdcOut);

        emit StockSold(msg.sender, recipient, asset, tokenIn, usdcOut, price6Dec, mult);
    }

    /// @inheritdoc IStockExecutionAdapter
    function quotePrice(address asset) external view returns (uint256 price6Dec) {
        return prices6Dec[asset];
    }

    /// @notice Updates the authorized price/multiplier oracle.
    function setOracle(address newOracle) external onlyOwner {
        if (newOracle == address(0)) {
            revert ZeroAddress();
        }
        oracle = newOracle;
        emit OracleUpdated(newOracle);
    }

    /// @notice Updates the venue execution fee in basis points (max 500 = 5%).
    function setFeeBps(uint16 newFeeBps) external onlyOwner {
        if (newFeeBps > MAX_FEE_BPS) {
            revert InvalidFeeBps(newFeeBps);
        }
        feeBps = newFeeBps;
        emit FeeBpsUpdated(newFeeBps);
    }

    /// @notice Withdraws liquidity held by the venue.
    function withdrawLiquidity(address token, address to, uint256 amount) external onlyOwner {
        if (token == address(0) || to == address(0)) {
            revert ZeroAddress();
        }
        IERC20(token).safeTransfer(to, amount);
        emit LiquidityWithdrawn(token, to, amount);
    }

    function _readMultiplier(address asset) internal view returns (uint256) {
        try IMirroredB20Token(asset).multiplier() returns (uint256 m) {
            return m == 0 ? WAD : m;
        } catch {
            return WAD;
        }
    }
}
