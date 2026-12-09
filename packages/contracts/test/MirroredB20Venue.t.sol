// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { Math } from "@openzeppelin/contracts/utils/math/Math.sol";

import { MirroredB20Token } from "../contracts/venue/MirroredB20Token.sol";
import { MirroredB20Venue } from "../contracts/venue/MirroredB20Venue.sol";
import { MockUsdc } from "./mocks/MockUsdc.sol";
import { TestBase } from "./utils/TestBase.sol";

contract MirroredB20VenueTest is TestBase {
    uint256 internal constant WAD = 1e18;
    uint256 internal constant BPS_DENOMINATOR = 10_000;

    address internal owner = address(0xA11CE);
    address internal oracle = address(0x04AC);
    address internal trader = address(0x74AD);
    address internal stranger = address(0xDEAD);

    MockUsdc internal usdc;
    MirroredB20Token internal nvdac;
    MirroredB20Token internal aaplc;
    MirroredB20Venue internal venue;

    function setUp() public {
        vm.startPrank(owner);
        usdc = new MockUsdc();
        nvdac = new MirroredB20Token("NVIDIA Mirrored B20", "NVDAc", owner, address(0));
        aaplc = new MirroredB20Token("Apple Mirrored B20", "AAPLc", owner, address(0));
        venue = new MirroredB20Venue(address(usdc), oracle, owner);

        nvdac.setOracle(address(venue));
        aaplc.setOracle(address(venue));

        nvdac.mint(address(venue), 10_000_000 * WAD);
        aaplc.mint(address(venue), 10_000_000 * WAD);
        usdc.mint(address(venue), 50_000_000e6);
        vm.stopPrank();
    }

    function test_syncPrices_UpdatesPricesMultipliersAndMetadata() public {
        address[] memory assets = new address[](2);
        assets[0] = address(nvdac);
        assets[1] = address(aaplc);

        uint256[] memory prices = new uint256[](2);
        prices[0] = 140e6;
        prices[1] = 225e6;

        uint256[] memory mults = new uint256[](2);
        mults[0] = 2 * WAD;
        mults[1] = 15e17; // 1.5x

        vm.expectEmit(true, false, false, true, address(venue));
        emit MirroredB20Venue.PricesSynced(26_000_123, 2);

        vm.prank(oracle);
        venue.syncPrices(assets, prices, mults, 26_000_123);

        assertEq(venue.quotePrice(address(nvdac)), 140e6);
        assertEq(venue.quotePrice(address(aaplc)), 225e6);
        assertEq(nvdac.multiplier(), 2 * WAD);
        assertEq(aaplc.multiplier(), 15e17);
        assertEq(venue.lastMainnetBlock(), 26_000_123);
        assertEq(venue.lastSyncedAt(), uint64(block.timestamp));
    }

    function test_syncPrices_RevertOnUnauthorizedAndInvalidInputs() public {
        address[] memory assets = new address[](1);
        assets[0] = address(nvdac);
        uint256[] memory prices = new uint256[](1);
        prices[0] = 100e6;
        uint256[] memory mults = new uint256[](1);
        mults[0] = WAD;

        vm.expectRevert(
            abi.encodeWithSelector(MirroredB20Venue.UnauthorizedOracle.selector, stranger)
        );
        vm.prank(stranger);
        venue.syncPrices(assets, prices, mults, 1);

        prices[0] = 0;
        vm.expectRevert(
            abi.encodeWithSelector(MirroredB20Venue.InvalidPrice.selector, address(nvdac))
        );
        vm.prank(oracle);
        venue.syncPrices(assets, prices, mults, 1);

        prices[0] = 100e6;
        mults[0] = 0;
        vm.expectRevert(
            abi.encodeWithSelector(MirroredB20Venue.InvalidMultiplier.selector, address(nvdac))
        );
        vm.prank(oracle);
        venue.syncPrices(assets, prices, mults, 1);
    }

    function test_swapUsdcForStock_ExactMathWithFeeAndMultiplier() public {
        // Price = $200, multiplier = 2.0x, feeBps = 5 (0.05%)
        _syncSingle(address(nvdac), 200e6, 2 * WAD);

        uint256 usdcIn = 1_000e6;
        // fee = 1000e6 * 5 / 10000 = 0.5e6 (500_000)
        // netUsdc = 999.5e6
        // effectiveShares = 999.5e6 * 1e18 / 200e6 = 4.9975e18
        // tokenOut = 4.9975e18 * 1e18 / 2e18 = 2.49875e18
        uint256 expectedOut = 2_498_750_000_000_000_000;

        usdc.mint(trader, usdcIn);
        vm.startPrank(trader);
        usdc.approve(address(venue), usdcIn);
        uint256 actualOut = venue.swapUsdcForStock(address(nvdac), usdcIn, expectedOut, trader);
        vm.stopPrank();

        assertEq(actualOut, expectedOut);
        assertEq(nvdac.balanceOf(trader), expectedOut);
        assertEq(usdc.balanceOf(trader), 0);
    }

    function test_swapStockForUsdc_ExactMathWithFeeAndMultiplier() public {
        // Price = $150, multiplier = 0.5x (5e17), feeBps = 100 (1%)
        _syncSingle(address(aaplc), 150e6, 5e17);
        vm.prank(owner);
        venue.setFeeBps(100);

        uint256 tokenIn = 10 * WAD;
        // effectiveShares = 10e18 * 0.5e18 / 1e18 = 5e18
        // grossUsdc = 5e18 * 150e6 / 1e18 = 750e6
        // fee = 750e6 * 100 / 10000 = 7.5e6
        // usdcOut = 742.5e6
        uint256 expectedUsdc = 742_500_000;

        vm.prank(owner);
        aaplc.mint(trader, tokenIn);

        vm.startPrank(trader);
        aaplc.approve(address(venue), tokenIn);
        uint256 actualUsdc = venue.swapStockForUsdc(address(aaplc), tokenIn, expectedUsdc, trader);
        vm.stopPrank();

        assertEq(actualUsdc, expectedUsdc);
        assertEq(usdc.balanceOf(trader), expectedUsdc);
        assertEq(aaplc.balanceOf(trader), 0);
    }

    function test_swap_RevertOnSlippageAndInsufficientLiquidity() public {
        _syncSingle(address(nvdac), 100e6, WAD);

        uint256 usdcIn = 100e6;
        usdc.mint(trader, usdcIn);

        // Slippage check: ask for full 1e18 tokens when 5 bps fee gives 0.9995e18.
        vm.startPrank(trader);
        usdc.approve(address(venue), usdcIn);
        vm.expectRevert();
        venue.swapUsdcForStock(address(nvdac), usdcIn, 1 * WAD, trader);
        vm.stopPrank();

        // Drain venue NVDAc liquidity and verify InsufficientVenueLiquidity revert.
        uint256 venueBal = nvdac.balanceOf(address(venue));
        vm.prank(owner);
        venue.withdrawLiquidity(address(nvdac), owner, venueBal);

        vm.startPrank(trader);
        vm.expectRevert();
        venue.swapUsdcForStock(address(nvdac), usdcIn, 0, trader);
        vm.stopPrank();

        // Drain venue USDC liquidity and verify swapStockForUsdc InsufficientVenueLiquidity revert.
        uint256 venueUsdcBal = usdc.balanceOf(address(venue));
        vm.prank(owner);
        venue.withdrawLiquidity(address(usdc), owner, venueUsdcBal);

        vm.prank(owner);
        nvdac.mint(trader, 1 * WAD);
        vm.startPrank(trader);
        nvdac.approve(address(venue), 1 * WAD);
        vm.expectRevert();
        venue.swapStockForUsdc(address(nvdac), 1 * WAD, 0, trader);
        vm.stopPrank();
    }

    function testFuzz_swapRoundTrip_RespectsFeeAndMultiplier(
        uint256 rawUsdcIn,
        uint256 rawPrice,
        uint256 rawMult,
        uint16 rawFeeBps
    ) public {
        uint256 usdcIn = (rawUsdcIn % 50_000e6) + 1e6; // $1 .. $50,000
        uint256 price6Dec = (rawPrice % 4_999e6) + 1e6; // $1 .. $5,000
        uint256 mult = (rawMult % 45e17) + 5e17; // 0.5e18 .. 5.0e18
        uint16 feeBps = uint16(uint256(rawFeeBps) % 501); // 0 .. 500 bps

        vm.prank(owner);
        venue.setFeeBps(feeBps);
        _syncSingle(address(nvdac), price6Dec, mult);

        // Compute exact expected buy output.
        uint256 buyFee = Math.mulDiv(usdcIn, feeBps, BPS_DENOMINATOR);
        uint256 netUsdc = usdcIn - buyFee;
        uint256 expectedTokenOut = Math.mulDiv(
            Math.mulDiv(netUsdc, WAD, price6Dec),
            WAD,
            mult
        );
        vm.assume(expectedTokenOut > 0);

        usdc.mint(trader, usdcIn);
        vm.startPrank(trader);
        usdc.approve(address(venue), usdcIn);
        uint256 tokenOut = venue.swapUsdcForStock(address(nvdac), usdcIn, expectedTokenOut, trader);
        assertEq(tokenOut, expectedTokenOut);

        // Compute exact expected sell output.
        uint256 grossUsdc = Math.mulDiv(
            Math.mulDiv(tokenOut, mult, WAD),
            price6Dec,
            WAD
        );
        uint256 sellFee = Math.mulDiv(grossUsdc, feeBps, BPS_DENOMINATOR);
        uint256 expectedUsdcOut = grossUsdc - sellFee;

        nvdac.approve(address(venue), tokenOut);
        uint256 usdcOut = venue.swapStockForUsdc(address(nvdac), tokenOut, expectedUsdcOut, trader);
        vm.stopPrank();

        assertEq(usdcOut, expectedUsdcOut);
        assertLe(usdcOut, usdcIn, "round trip cannot create USDC");
    }

    function _syncSingle(address asset, uint256 price6Dec, uint256 mult) internal {
        address[] memory assets = new address[](1);
        assets[0] = asset;
        uint256[] memory prices = new uint256[](1);
        prices[0] = price6Dec;
        uint256[] memory mults = new uint256[](1);
        mults[0] = mult;

        vm.prank(oracle);
        venue.syncPrices(assets, prices, mults, 26_000_000);
    }
}
