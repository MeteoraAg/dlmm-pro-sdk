// Writes accounts.json, which the Go tests compare with:
//   pnpm exec tsx go/dlmmpro/testdata/accounts.ts
import { writeFileSync } from "node:fs";
import { getAddressDecoder, type Address } from "@solana/kit";
import {
  deriveDynamicConfig,
  deriveLaunchPool,
  deriveLimitOrder,
  deriveOracle,
  derivePool,
  derivePoolAuthority,
  derivePosition,
  deriveReserve,
  deriveRewardVault,
  deriveStaticConfig,
  deriveTickArray,
  deriveTickArrayBitmapExtension,
  deriveTokenBadge,
} from "../../../src/helpers/pda";
import {
  getFeeGrowthInside,
  getPendingFees,
  positionTotalLiquidity,
} from "../../../src/helpers/position_fees";
import { findNftAccount } from "../../../src/helpers/token";
import { safeAdd, U64_MAX } from "../../../src/math/safe_math";
import { PoolError } from "../../../src";

const key = (byte: number): Address =>
  getAddressDecoder().decode(new Uint8Array(32).fill(byte));

let seed = 0x2545f4914f6cdd1dn;
const next = (): bigint => {
  seed = (seed * 6364136223846793005n + 1442695040888963407n) % (1n << 64n);
  return seed >> 16n;
};
const below = (n: number): number => Number(next() % BigInt(n));
const pick = <T>(values: T[]): T => values[below(values.length)];
const u128 = (): bigint =>
  ((next() << 80n) ^ (next() << 40n) ^ next()) % (1n << 128n);

async function pdas() {
  const [a, b, pool, mint, owner] = [key(1), key(2), key(3), key(4), key(5)];
  return {
    poolAuthority: await derivePoolAuthority(),
    // Both orders of the mints.
    pool: [await derivePool(pool, a, b), await derivePool(pool, b, a)],
    launchPool: [await deriveLaunchPool(a, b), await deriveLaunchPool(b, a)],
    staticConfig: await deriveStaticConfig(0x0102030405060708n),
    dynamicConfig: await deriveDynamicConfig(owner, 0x0102030405060708n),
    reserve: await deriveReserve(mint, pool),
    oracle: await deriveOracle(pool),
    bitmapExtension: await deriveTickArrayBitmapExtension(pool),
    tickArrays: await Promise.all(
      [0, 1, -1, -6934, 6933].map(async (index) => ({
        index,
        address: await deriveTickArray(pool, index),
      })),
    ),
    rewardVaults: [
      await deriveRewardVault(pool, 0),
      await deriveRewardVault(pool, 1),
    ],
    position: await derivePosition(mint),
    limitOrder: await deriveLimitOrder(mint),
    nftAccount: await findNftAccount(mint, owner),
    tokenBadge: await deriveTokenBadge(mint),
  };
}

// Too large a fee is part of the vectors too, as an error.
function attempt<T>(compute: () => T): T | { error: true } {
  try {
    return compute();
  } catch (error) {
    if (!(error instanceof PoolError)) throw error;
    return { error: true };
  }
}

function claimableFees() {
  const cases = [];
  for (let i = 0; i < 80; i++) {
    const spacing = pick([1, 10, 100]);
    // Ticks in up to several tick arrays, shared between ranges.
    const ids = [-300, -129, -128, -1, 0, 1, 127, 128, 300].map(
      (id) => id * spacing,
    );
    const currentTick =
      pick(ids) + pick([-1, 0, 0, 1, -1000 * spacing, 1000 * spacing]);
    // Growth counters small enough to pay out, anywhere in the 128 bits.
    const origin = pick([0n, (1n << 128n) - (1n << 68n), u128()]);
    const growth = (limit: bigint) =>
      (origin + (u128() % limit)) % (1n << 128n);
    const global = [growth(1n << 70n), growth(1n << 70n)];
    const ticks = ids.map((tickId) => {
      const empty = below(5) === 0;
      return {
        tickId,
        liquidityGross: empty ? 0n : 1n + (u128() % (1n << 60n)),
        feeGrowthOutsideX: u128() % (1n << 70n),
        feeGrowthOutsideY: u128() % (1n << 70n),
      };
    });
    // Large liquidity or pending fees end over a u64.
    const huge = i % 12 === 0;
    const positions = Array.from({ length: 1 + below(4) }, () => {
      const lower = below(ids.length - 1);
      const upper = lower + 1 + below(ids.length - 1 - lower);
      const part = (): bigint =>
        below(3) === 0 ? 0n : u128() % (1n << (huge ? 120n : 56n));
      const empty = below(5) === 0;
      const inside = getFeeGrowthInside({
        tickCurrentId: currentTick,
        tickLower: ticks[lower],
        tickLowerId: ids[lower],
        tickUpper: ticks[upper],
        tickUpperId: ids[upper],
        feeGrowthGlobalX: global[0],
        feeGrowthGlobalY: global[1],
      });
      // A checkpoint a little behind the growth inside, which wraps around
      // zero. Now and then one ahead of it, which makes the fee overflow.
      const checkpoint = (growth: bigint): bigint => {
        const behind = u128() % (1n << 68n);
        const ahead = below(30) === 0;
        return (
          (growth + (1n << 128n) + (ahead ? behind : -behind)) % (1n << 128n)
        );
      };
      return {
        tickLowerId: ids[lower],
        tickUpperId: ids[upper],
        unlockedLiquidity: empty ? 0n : part(),
        vestingLiquidity: empty ? 0n : part(),
        permanentLockedLiquidity: empty ? 0n : part(),
        releasedVestingLiquidity: 0n,
        feeGrowthCheckpointX: checkpoint(inside.feeGrowthInsideX),
        feeGrowthCheckpointY: checkpoint(inside.feeGrowthInsideY),
        feePendingX: below(40) === 0 ? (1n << 64n) - 1n : next(),
        feePendingY: next(),
        inside,
      };
    });
    // Mostly every range, else some of them.
    const bitmap = below(3) === 0 ? 1 + below((1 << positions.length) - 1) : 0;
    const result = attempt(() => {
      const fees = positions.map((position, index) => {
        const isRefreshed = bitmap === 0 || (bitmap >> index) & 1;
        // A refresh skips a range without liquidity.
        if (!isRefreshed || positionTotalLiquidity(position) === 0n) {
          return { feeX: position.feePendingX, feeY: position.feePendingY };
        }
        return getPendingFees(position, position.inside);
      });
      return {
        x: fees.reduce((sum, { feeX }) => safeAdd(sum, feeX, U64_MAX), 0n),
        y: fees.reduce((sum, { feeY }) => safeAdd(sum, feeY, U64_MAX), 0n),
        fees: fees.map(({ feeX, feeY }) => [feeX, feeY]),
      };
    });
    cases.push({
      spacing,
      currentTick,
      global,
      ticks: ticks
        .filter((tick) =>
          positions.some(
            (p) =>
              p.tickLowerId === tick.tickId || p.tickUpperId === tick.tickId,
          ),
        )
        .map((tick) => [
          tick.tickId,
          tick.liquidityGross,
          tick.feeGrowthOutsideX,
          tick.feeGrowthOutsideY,
        ]),
      ranges: positions.map((p) => [
        p.tickLowerId,
        p.tickUpperId,
        p.unlockedLiquidity,
        p.vestingLiquidity,
        p.permanentLockedLiquidity,
        p.feeGrowthCheckpointX,
        p.feeGrowthCheckpointY,
        p.feePendingX,
        p.feePendingY,
      ]),
      bitmap: String(bitmap),
      ...result,
    });
  }
  return cases;
}

async function main() {
  const vectors = {
    pdas: await pdas(),
    claimableFees: claimableFees(),
  };
  // Every number that may not fit a double is a string.
  writeFileSync(
    new URL("accounts.json", import.meta.url),
    JSON.stringify(vectors, (_, value) =>
      typeof value === "bigint" ? value.toString() : value,
    ) + "\n",
  );
}

void main();
