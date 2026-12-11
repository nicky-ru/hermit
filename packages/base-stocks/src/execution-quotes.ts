import {
  type Address,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  type PublicClient,
  parseAbi,
  type Transport,
  zeroAddress,
} from 'viem';
import type { base } from 'viem/chains';
import { type AerodromeMark, spotFromSqrtPrice } from './aerodrome-reader.js';

export const baseUsdc = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const aeroRouters = {
  '0x514c8b5f54112481e28028f1166bd78501089259':
    '0x698Cb2b6dd822994581fEa6eA4Fc755d1363A92F',
  '0x3d4c22254f86f64b7ec90ab8f7aec1fbfd271c6c':
    '0xcbBb8035cAc7D4B3Ca7aBb74cF7BdF900215Ce0D',
  '0x254cf9e1e6e233aa1ac962cb9b05b2cfeaae15b0':
    '0xBE6D8f0d05cC4be24d5167a3eF062215bE6D18a5',
} as Record<string, Address>;
const uni = {
  factory: '0x33128a8fC17869897dcE68Ed026d694621f6FDfD',
  quoter: '0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a',
  router: '0x2626664c2603336E57B271c5C0b26F421741e481',
} as const;
const priceAbi = parseAbi([
  'function getPool(address tokenA, address tokenB, uint24 fee) view returns (address)',
  'function slot0() view returns (uint160 sqrtPriceX96)',
]);
const aeroQuoteAbi = parseAbi([
  'function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, int24 tickSpacing, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut)',
]);
const uniQuoteAbi = parseAbi([
  'function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)',
]);
const aeroSwapAbi = parseAbi([
  'function exactOutputSingle((address tokenIn, address tokenOut, int24 tickSpacing, address recipient, uint256 deadline, uint256 amountOut, uint256 amountInMaximum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountIn)',
  'function exactInputSingle((address tokenIn, address tokenOut, int24 tickSpacing, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)',
]);
const uniSwapAbi = parseAbi([
  'function exactOutputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountOut, uint256 amountInMaximum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountIn)',
  'function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)',
  'function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)',
]);

interface Route {
  venue: 'Aerodrome' | 'Uniswap v3';
  pool: Address;
  router: Address;
  parameter: number;
  spot: number;
}

export interface ExecutionQuote extends Route {
  tokenIn: Address;
  tokenOut: Address;
  amountIn: bigint;
  amountOut: bigint;
  impactBps: number;
}

export function unsignedSwap(
  quote: ExecutionQuote,
  recipient: Address,
  deadline: bigint,
  slippageBps: number,
) {
  const amountOutMinimum =
    (quote.amountOut * BigInt(10_000 - slippageBps)) / 10_000n;
  if (amountOutMinimum <= 0n)
    throw new Error('Minimum output must be positive');
  const common = {
    tokenIn: quote.tokenIn,
    tokenOut: quote.tokenOut,
    recipient,
    sqrtPriceLimitX96: 0n,
  };
  const exactOutput = quote.tokenIn.toLowerCase() === baseUsdc.toLowerCase();
  const sell = { ...common, amountIn: quote.amountIn, amountOutMinimum };
  const buy = {
    ...common,
    amountOut: amountOutMinimum,
    amountInMaximum: quote.amountIn,
  };
  const swap =
    quote.venue === 'Aerodrome'
      ? exactOutput
        ? encodeFunctionData({
            abi: aeroSwapAbi,
            functionName: 'exactOutputSingle',
            args: [{ ...buy, tickSpacing: quote.parameter, deadline }],
          })
        : encodeFunctionData({
            abi: aeroSwapAbi,
            functionName: 'exactInputSingle',
            args: [{ ...sell, tickSpacing: quote.parameter, deadline }],
          })
      : exactOutput
        ? encodeFunctionData({
            abi: uniSwapAbi,
            functionName: 'exactOutputSingle',
            args: [{ ...buy, fee: quote.parameter }],
          })
        : encodeFunctionData({
            abi: uniSwapAbi,
            functionName: 'exactInputSingle',
            args: [{ ...sell, fee: quote.parameter }],
          });
  const data =
    quote.venue === 'Aerodrome'
      ? swap
      : encodeFunctionData({
          abi: uniSwapAbi,
          functionName: 'multicall',
          args: [deadline, [swap]],
        });
  return {
    to: quote.router,
    from: recipient,
    data,
    value: '0x0' as const,
    chainId: 8453,
    amountOutMinimum,
  };
}

export function createExecutionQuotes(
  client: PublicClient<Transport, typeof base>,
) {
  async function uniswapRoute(
    mark: AerodromeMark,
    fee: number,
  ): Promise<Route | null> {
    try {
      const pool = await client.readContract({
        address: uni.factory,
        abi: priceAbi,
        functionName: 'getPool',
        args: [mark.token, baseUsdc, fee],
        blockNumber: mark.blockNumber,
      });
      if (pool === zeroAddress) return null;
      const sqrt = await client.readContract({
        address: pool,
        abi: priceAbi,
        functionName: 'slot0',
        blockNumber: mark.blockNumber,
      });
      if (sqrt === 0n) return null;
      const spot = spotFromSqrtPrice(
        sqrt,
        mark.decimals,
        mark.token.toLowerCase() < baseUsdc.toLowerCase(),
      );
      return {
        venue: 'Uniswap v3',
        pool,
        router: uni.router,
        spot,
        parameter: fee,
      };
    } catch {
      return null;
    }
  }

  async function quote(
    mark: AerodromeMark,
    route: Route,
    buy: boolean,
    amountIn: bigint,
  ): Promise<ExecutionQuote | null> {
    const [tokenIn, tokenOut]: [Address, Address] = buy
      ? [baseUsdc, mark.token]
      : [mark.token, baseUsdc];
    const params = { tokenIn, tokenOut, amountIn, sqrtPriceLimitX96: 0n };
    try {
      const amountOut =
        route.venue === 'Aerodrome'
          ? (
              await client.simulateContract({
                address: mark.quoter,
                abi: aeroQuoteAbi,
                functionName: 'quoteExactInputSingle',
                args: [{ ...params, tickSpacing: route.parameter }],
                blockNumber: mark.blockNumber,
              })
            ).result
          : (
              await client.simulateContract({
                address: uni.quoter,
                abi: uniQuoteAbi,
                functionName: 'quoteExactInputSingle',
                args: [{ ...params, fee: route.parameter }],
                blockNumber: mark.blockNumber,
              })
            ).result[0];
      if (amountOut <= 0n) return null;
      const input = Number(formatUnits(amountIn, buy ? 6 : mark.decimals));
      const output = Number(formatUnits(amountOut, buy ? mark.decimals : 6));
      const impactBps = Math.max(
        0,
        Math.ceil(
          10_000 *
            (buy
              ? input / output / route.spot - 1
              : 1 - output / input / route.spot),
        ),
      );
      if (!Number.isFinite(impactBps)) return null;
      return { ...route, tokenIn, tokenOut, amountIn, amountOut, impactBps };
    } catch {
      return null;
    }
  }

  return {
    async quoteSizes(
      mark: AerodromeMark,
      buy: boolean,
      sizes: readonly bigint[],
    ) {
      const router = aeroRouters[mark.quoter.toLowerCase()];
      const routes = (
        await Promise.all(
          [100, 500, 3000, 10_000].map((fee) => uniswapRoute(mark, fee)),
        )
      ).filter((route) => route !== null);
      if (router)
        routes.push({
          venue: 'Aerodrome',
          pool: mark.pool,
          router,
          parameter: mark.tickSpacing,
          spot: mark.spot,
        });
      const quotes = await Promise.all(
        routes.flatMap((route) =>
          sizes.map((size) => quote(mark, route, buy, size)),
        ),
      );
      return quotes.filter((item) => item !== null);
    },
    balance(token: Address, wallet: Address, blockNumber: bigint) {
      return client.readContract({
        address: token,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [wallet],
        blockNumber,
      });
    },
    allowance(
      token: Address,
      owner: Address,
      router: Address,
      blockNumber: bigint,
    ) {
      return client.readContract({
        address: token,
        abi: erc20Abi,
        functionName: 'allowance',
        args: [owner, router],
        blockNumber,
      });
    },
    async simulate(
      transaction: ReturnType<typeof unsignedSwap>,
      blockNumber: bigint,
    ) {
      await client.call({
        to: transaction.to,
        account: transaction.from,
        data: transaction.data,
        blockNumber,
      });
    },
  };
}

export type ExecutionQuotes = ReturnType<typeof createExecutionQuotes>;
