import {
  type Address,
  erc20Abi,
  formatUnits,
  type PublicClient,
  parseAbi,
  type Transport,
  zeroAddress,
} from 'viem';
import type { base } from 'viem/chains';
import type { TokenizedStock } from './tokenized-stocks-api.js';

const usdc = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const venues = [
  {
    address: '0xf8f2eB4940CFE7d13603DDDD87f123820Fc061Ef',
    quoter: '0x514c8B5f54112481E28028F1166Bd78501089259',
  },
  {
    address: '0xaDe65c38CD4849aDBA595a4323a8C7DdfE89716a',
    quoter: '0x3d4C22254F86f64B7eC90ab8F7aeC1FBFD271c6C',
  },
  {
    address: '0x5e7BB104d84c7CB9B682AaC2F3d509f5F406809A',
    quoter: '0x254cF9E1E6e233aa1AC962CB9B05b2cfeAaE15b0',
  },
] as const;
const factoryAbi = parseAbi([
  'function getPool(address tokenA, address tokenB, int24 tickSpacing) view returns (address)',
  'function tickSpacings() view returns (int24[])',
  'function getSwapFee(address pool) view returns (uint24)',
]);
const poolAbi = parseAbi([
  'function slot0() view returns (uint160 sqrtPriceX96)',
  'function liquidity() view returns (uint128)',
]);
const quoteAbi = parseAbi([
  'function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, int24 tickSpacing, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut)',
]);

export interface AerodromeMark {
  readonly ticker: string;
  readonly token: Address;
  readonly decimals: number;
  readonly pool: Address;
  readonly quoter: Address;
  readonly tickSpacing: number;
  readonly blockNumber: bigint;
  readonly observedAt: string;
  readonly sourceUrl: string;
  readonly spot: number;
  readonly quoteReserveUsdc: number;
  readonly swapFeeBps: number;
}

export function spotFromSqrtPrice(
  sqrtPriceX96: bigint,
  decimals: number,
  stockIsToken0: boolean,
) {
  const ratio = (Number(sqrtPriceX96) / 2 ** 96) ** 2;
  return (stockIsToken0 ? ratio : 1 / ratio) * 10 ** (decimals - 6);
}

export function createAerodromeReader(
  client: PublicClient<Transport, typeof base>,
) {
  return {
    async read(stocks: readonly TokenizedStock[]) {
      const block = await client.getBlock({ blockTag: 'latest' });
      const blockNumber = block.number;
      const observedAt = new Date(Number(block.timestamp) * 1000).toISOString();
      const spacings = await client.multicall({
        allowFailure: false,
        blockNumber,
        contracts: venues.map(({ address }) => ({
          address,
          abi: factoryAbi,
          functionName: 'tickSpacings' as const,
        })),
      });
      const candidates = venues.flatMap((venue, index) =>
        (spacings[index] ?? []).map((tickSpacing) => ({
          ...venue,
          tickSpacing,
        })),
      );

      const marks = await Promise.all(
        stocks.map(async (stock): Promise<AerodromeMark | null> => {
          const token = stock.contract_address;
          const addresses = await client.multicall({
            allowFailure: false,
            blockNumber,
            contracts: candidates.map((candidate) => ({
              address: candidate.address,
              abi: factoryAbi,
              functionName: 'getPool' as const,
              args: [token, usdc, candidate.tickSpacing] as const,
            })),
          });
          const pools = candidates.flatMap((candidate, index) => {
            const pool = addresses[index];
            return pool && pool !== zeroAddress ? [{ ...candidate, pool }] : [];
          });
          const depth = await Promise.all(
            pools.map(async (pool) => {
              const [sqrt, liquidity, reserve, fee] = await client.multicall({
                allowFailure: false,
                blockNumber,
                contracts: [
                  { address: pool.pool, abi: poolAbi, functionName: 'slot0' },
                  {
                    address: pool.pool,
                    abi: poolAbi,
                    functionName: 'liquidity',
                  },
                  {
                    address: usdc,
                    abi: erc20Abi,
                    functionName: 'balanceOf',
                    args: [pool.pool],
                  },
                  {
                    address: pool.address,
                    abi: factoryAbi,
                    functionName: 'getSwapFee',
                    args: [pool.pool],
                  },
                ],
              });
              return { ...pool, sqrt, liquidity, reserve, fee };
            }),
          );
          const best = depth
            .filter(
              (pool) =>
                pool.sqrt > 0n && pool.liquidity > 0n && pool.reserve > 0n,
            )
            .sort((a, b) =>
              a.reserve === b.reserve ? 0 : a.reserve > b.reserve ? -1 : 1,
            )[0];
          if (!best) return null;
          return {
            ticker: stock.symbol,
            token,
            decimals: stock.decimals,
            pool: best.pool,
            quoter: best.quoter,
            tickSpacing: best.tickSpacing,
            blockNumber,
            observedAt,
            sourceUrl: `https://basescan.org/address/${best.pool}#readContract`,
            spot: spotFromSqrtPrice(
              best.sqrt,
              stock.decimals,
              token.toLowerCase() < usdc.toLowerCase(),
            ),
            quoteReserveUsdc: Number(formatUnits(best.reserve, 6)),
            swapFeeBps: best.fee / 100,
          };
        }),
      );
      return {
        blockNumber,
        observedAt,
        marks: marks.filter((mark) => mark !== null),
      };
    },
    async quoteBuy(mark: AerodromeMark, amountUsdc: bigint) {
      const { result } = await client.simulateContract({
        address: mark.quoter,
        abi: quoteAbi,
        functionName: 'quoteExactInputSingle',
        blockNumber: mark.blockNumber,
        args: [
          {
            tokenIn: usdc,
            tokenOut: mark.token,
            amountIn: amountUsdc,
            tickSpacing: mark.tickSpacing,
            sqrtPriceLimitX96: 0n,
          },
        ],
      });
      const tokensOut = Number(formatUnits(result, mark.decimals));
      if (tokensOut <= 0) throw new Error('Aerodrome quote returned no tokens');
      const effectivePrice = Number(formatUnits(amountUsdc, 6)) / tokensOut;
      return (effectivePrice / mark.spot - 1) * 10_000;
    },
  };
}

export type AerodromeReader = ReturnType<typeof createAerodromeReader>;
