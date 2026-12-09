// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

/// @title IStockExecutionAdapter
/// @notice Pluggable stock swap execution adapter interface for HermitTreasury.
interface IStockExecutionAdapter {
    /// @notice Swaps USDC for a mirrored or tokenized stock asset.
    /// @param asset Token address of the stock asset to buy.
    /// @param usdcIn Amount of USDC (6 decimals) supplied.
    /// @param minTokenOut Minimum acceptable stock tokens (18 decimals) received.
    /// @param recipient Address receiving the purchased stock tokens.
    /// @return tokenOut Actual amount of stock tokens transferred to recipient.
    function swapUsdcForStock(
        address asset,
        uint256 usdcIn,
        uint256 minTokenOut,
        address recipient
    ) external returns (uint256 tokenOut);

    /// @notice Swaps a mirrored or tokenized stock asset for USDC.
    /// @param asset Token address of the stock asset to sell.
    /// @param tokenIn Amount of stock tokens (18 decimals) supplied.
    /// @param minUsdcOut Minimum acceptable USDC (6 decimals) received.
    /// @param recipient Address receiving the USDC proceeds.
    /// @return usdcOut Actual amount of USDC transferred to recipient.
    function swapStockForUsdc(
        address asset,
        uint256 tokenIn,
        uint256 minUsdcOut,
        address recipient
    ) external returns (uint256 usdcOut);

    /// @notice Quotes the current 6-decimal USDC price per 1e18 effective share of an asset.
    /// @param asset Token address of the stock asset.
    /// @return price6Dec Current reference price in 6-decimal USDC.
    function quotePrice(address asset) external view returns (uint256 price6Dec);
}
