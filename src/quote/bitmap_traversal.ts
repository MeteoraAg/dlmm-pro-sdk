import type { Address } from "@solana/kit";
import { BITMAP_SIZE } from "../constants";
import { PoolError } from "../errors";
import { DLMM_PRO_PROGRAM_ADDRESS } from "../generated";
import { bitLength, trailingZeroBits } from "../math/safe_math";
import { deriveTickArray } from "../helpers/pda";
import {
  overflowsDefaultTickArrayBitmap,
  tickIndexFromId,
} from "../helpers/tick_array";
import { assertTickIdLimit } from "../helpers/validation";
import type { BitmapExtensionState, PoolBitmapState } from "../types";

const EXTENSION_BITMAP_SIZE = 6;
const U1024_BITS = BITMAP_SIZE * 2;
const MIN_BITMAP_INDEX = -BITMAP_SIZE;
const MAX_BITMAP_INDEX = BITMAP_SIZE - 1;

function fromLimbs(limbs: bigint[]): bigint {
  let value = 0n;
  for (let i = limbs.length - 1; i >= 0; i--) {
    value = (value << 64n) | limbs[i];
  }
  return value;
}

function leadingZeros(value: bigint, bits: number): number {
  return bits - bitLength(value);
}

function internalNextIndex(
  pool: PoolBitmapState,
  swapForY: boolean,
  fromTickIndex: number,
): [number, boolean] {
  const bitmap = fromLimbs(pool.tickArrayBitmap);
  const arrayOffset = fromTickIndex + BITMAP_SIZE;
  if (swapForY) {
    const bitmapRange = MAX_BITMAP_INDEX - MIN_BITMAP_INDEX;
    if (arrayOffset > bitmapRange) {
      throw PoolError.mathOverflow();
    }
    const offsetBitMap =
      (bitmap << BigInt(bitmapRange - arrayOffset)) &
      ((1n << BigInt(U1024_BITS)) - 1n);
    if (offsetBitMap === 0n) {
      return [MIN_BITMAP_INDEX - 1, false];
    }
    const nextBit = leadingZeros(offsetBitMap, U1024_BITS);
    return [fromTickIndex - nextBit, true];
  }
  const offsetBitMap = bitmap >> BigInt(arrayOffset);
  if (offsetBitMap === 0n) {
    return [MAX_BITMAP_INDEX + 1, false];
  }
  const nextBit = trailingZeroBits(offsetBitMap);
  return [fromTickIndex + nextBit, true];
}

function extensionBitmapOffset(index: number): number {
  const [minIndex, maxIndex] = extensionBitmapRange();
  if (
    index < minIndex ||
    index > maxIndex ||
    (index >= MIN_BITMAP_INDEX && index <= MAX_BITMAP_INDEX)
  ) {
    throw PoolError.invalidTickArray();
  }
  if (index > 0) {
    return Math.trunc(index / BITMAP_SIZE) - 1;
  }
  return Math.trunc(-(index + 1) / BITMAP_SIZE) - 1;
}

function extensionOffsetInBitmap(tickArrayIndex: number): number {
  if (tickArrayIndex > 0) {
    return tickArrayIndex % BITMAP_SIZE;
  }
  return -(tickArrayIndex + 1) % BITMAP_SIZE;
}

function extensionBitmapRange(): [number, number] {
  return [
    -BITMAP_SIZE * (EXTENSION_BITMAP_SIZE + 1),
    BITMAP_SIZE * (EXTENSION_BITMAP_SIZE + 1) - 1,
  ];
}

function toTickArrayIndex(
  offset: number,
  tickArrayOffset: number,
  isPositive: boolean,
): number {
  if (isPositive) {
    return (offset + 1) * BITMAP_SIZE + tickArrayOffset;
  }
  return -((offset + 1) * BITMAP_SIZE + tickArrayOffset) - 1;
}

function extensionBit(
  extension: BitmapExtensionState,
  tickArrayIndex: number,
): boolean {
  const offset = extensionBitmapOffset(tickArrayIndex);
  const limbs =
    tickArrayIndex < 0
      ? extension.negativeBitmap[offset]
      : extension.positiveBitmap[offset];
  const bitmap = fromLimbs(limbs);
  return (
    ((bitmap >> BigInt(extensionOffsetInBitmap(tickArrayIndex))) & 1n) === 1n
  );
}

function extensionIterBitmap(
  extension: BitmapExtensionState,
  startIndex: number,
  endIndex: number,
): number | null {
  if (startIndex === endIndex) {
    return extensionBit(extension, startIndex) ? startIndex : null;
  }
  const offset = extensionBitmapOffset(startIndex);
  const tickArrayOffset = extensionOffsetInBitmap(startIndex);
  if (startIndex < 0) {
    if (startIndex < endIndex) {
      for (let i = offset; i >= 0; i--) {
        let bitmap = fromLimbs(extension.negativeBitmap[i]);
        if (i === offset) {
          bitmap =
            (bitmap << BigInt(BITMAP_SIZE - tickArrayOffset - 1)) &
            ((1n << BigInt(BITMAP_SIZE)) - 1n);
          if (bitmap === 0n) {
            continue;
          }
          const tickArrayOffsetInBitmap =
            tickArrayOffset - leadingZeros(bitmap, BITMAP_SIZE);
          return toTickArrayIndex(i, tickArrayOffsetInBitmap, false);
        }
        if (bitmap === 0n) {
          continue;
        }
        const tickArrayOffsetInBitmap =
          BITMAP_SIZE - leadingZeros(bitmap, BITMAP_SIZE) - 1;
        return toTickArrayIndex(i, tickArrayOffsetInBitmap, false);
      }
    } else {
      for (let i = offset; i < EXTENSION_BITMAP_SIZE; i++) {
        let bitmap = fromLimbs(extension.negativeBitmap[i]);
        if (i === offset) {
          bitmap = bitmap >> BigInt(tickArrayOffset);
          if (bitmap === 0n) {
            continue;
          }
          const tickArrayOffsetInBitmap =
            tickArrayOffset + trailingZeroBits(bitmap);
          return toTickArrayIndex(i, tickArrayOffsetInBitmap, false);
        }
        if (bitmap === 0n) {
          continue;
        }
        return toTickArrayIndex(i, trailingZeroBits(bitmap), false);
      }
    }
  } else {
    if (startIndex < endIndex) {
      for (let i = offset; i < EXTENSION_BITMAP_SIZE; i++) {
        let bitmap = fromLimbs(extension.positiveBitmap[i]);
        if (i === offset) {
          bitmap = bitmap >> BigInt(tickArrayOffset);
          if (bitmap === 0n) {
            continue;
          }
          const tickArrayOffsetInBitmap =
            tickArrayOffset + trailingZeroBits(bitmap);
          return toTickArrayIndex(i, tickArrayOffsetInBitmap, true);
        }
        if (bitmap === 0n) {
          continue;
        }
        return toTickArrayIndex(i, trailingZeroBits(bitmap), true);
      }
    } else {
      for (let i = offset; i >= 0; i--) {
        let bitmap = fromLimbs(extension.positiveBitmap[i]);
        if (i === offset) {
          bitmap =
            (bitmap << BigInt(BITMAP_SIZE - tickArrayOffset - 1)) &
            ((1n << BigInt(BITMAP_SIZE)) - 1n);
          if (bitmap === 0n) {
            continue;
          }
          const tickArrayOffsetInBitmap =
            tickArrayOffset - leadingZeros(bitmap, BITMAP_SIZE);
          return toTickArrayIndex(i, tickArrayOffsetInBitmap, true);
        }
        if (bitmap === 0n) {
          continue;
        }
        const tickArrayOffsetInBitmap =
          BITMAP_SIZE - leadingZeros(bitmap, BITMAP_SIZE) - 1;
        return toTickArrayIndex(i, tickArrayOffsetInBitmap, true);
      }
    }
  }
  return null;
}

function extensionNextIndex(
  extension: BitmapExtensionState | null | undefined,
  swapForY: boolean,
  startIndex: number,
): [number, boolean] {
  if (!extension) {
    throw PoolError.bitmapExtensionAccountIsNotProvided();
  }
  const [minBitmapId, maxBitmapId] = extensionBitmapRange();
  if (startIndex > 0) {
    if (swapForY) {
      const value = extensionIterBitmap(extension, startIndex, BITMAP_SIZE);
      return value !== null ? [value, true] : [BITMAP_SIZE - 1, false];
    }
    const value = extensionIterBitmap(extension, startIndex, maxBitmapId);
    return value !== null ? [value, true] : [maxBitmapId, false];
  }
  if (swapForY) {
    const value = extensionIterBitmap(extension, startIndex, minBitmapId);
    return value !== null ? [value, true] : [minBitmapId, false];
  }
  const value = extensionIterBitmap(extension, startIndex, -BITMAP_SIZE - 1);
  return value !== null ? [value, true] : [-BITMAP_SIZE, false];
}

function internalToExtension(
  pool: PoolBitmapState,
  swapForY: boolean,
  fromArrayIndex: number,
  extension: BitmapExtensionState | null | undefined,
): number | null {
  const [tickArrayIndex, isNonZeroLiquidityFlag] = internalNextIndex(
    pool,
    swapForY,
    fromArrayIndex,
  );
  if (isNonZeroLiquidityFlag) {
    return tickArrayIndex;
  }
  if (pool.isBitmapExtensionInitialized === 1) {
    const [extensionIndex, extensionFlag] = extensionNextIndex(
      extension,
      swapForY,
      tickArrayIndex,
    );
    return extensionFlag ? extensionIndex : null;
  }
  return null;
}

export function getNonZeroLiquidityNextIndex(
  pool: PoolBitmapState,
  swapForY: boolean,
  fromTickIndex: number,
  extension: BitmapExtensionState | null | undefined,
): number | null {
  if (overflowsDefaultTickArrayBitmap(fromTickIndex)) {
    if (pool.isBitmapExtensionInitialized !== 1) {
      // With no extension there is no liquidity outside the internal bitmap, so
      // a swap heading back into it resumes from the boundary. `tickCurrentId`
      // can sit outside the internal range because crossing a tick moves it to
      // `tick.tickId - 1`.
      const towardsInternal = swapForY
        ? fromTickIndex > MAX_BITMAP_INDEX
        : fromTickIndex < MIN_BITMAP_INDEX;
      if (!towardsInternal) {
        return null;
      }
      return internalToExtension(
        pool,
        swapForY,
        swapForY ? MAX_BITMAP_INDEX : MIN_BITMAP_INDEX,
        extension,
      );
    }
    const [tickArrayIndex, isNonZeroLiquidityFlag] = extensionNextIndex(
      extension,
      swapForY,
      fromTickIndex,
    );
    if (isNonZeroLiquidityFlag) {
      return tickArrayIndex;
    }
    if (!overflowsDefaultTickArrayBitmap(tickArrayIndex)) {
      return internalToExtension(pool, swapForY, tickArrayIndex, extension);
    }
    return null;
  }
  return internalToExtension(pool, swapForY, fromTickIndex, extension);
}

/**
 * Tick arrays for a swap, ordered for the program's single forward pass: descending indices when `swapForY`, ascending otherwise, starting from the current tick's array.
 * With a `tickIdLimit`, for `swapPartialFill`, the walk ends at the tick array holding it.
 */
export async function tickArraysForSwap(args: {
  pool: Address;
  poolState: PoolBitmapState;
  extensionState?: BitmapExtensionState | null;
  swapForY: boolean;
  tickIdLimit?: number | null;
  maxTickArrays?: number;
  programAddress?: Address;
}): Promise<{ tickArrays: Address[]; requiresBitmapExtension: boolean }> {
  const programAddress = args.programAddress ?? DLMM_PRO_PROGRAM_ADDRESS;
  const maxTickArrays = args.maxTickArrays ?? 3;
  if (!Number.isInteger(maxTickArrays) || maxTickArrays <= 0) {
    throw PoolError.invalidParameters(
      "maxTickArrays must be a positive integer",
    );
  }
  const requiresBitmapExtension =
    args.poolState.isBitmapExtensionInitialized === 1;
  // Without the extension's bitmap the arrays it tracks would be skipped.
  if (requiresBitmapExtension && !args.extensionState) {
    throw PoolError.bitmapExtensionAccountIsNotProvided();
  }

  const tickIdLimit = args.tickIdLimit ?? null;
  assertTickIdLimit(tickIdLimit);
  const tickIdLimitArrayIndex =
    tickIdLimit === null
      ? null
      : tickIndexFromId(tickIdLimit, args.poolState.tickSpacing);

  const tickArrayIndexes: number[] = [];
  let index = getNonZeroLiquidityNextIndex(
    args.poolState,
    args.swapForY,
    tickIndexFromId(args.poolState.tickCurrentId, args.poolState.tickSpacing),
    args.extensionState,
  );
  while (index !== null) {
    if (
      tickIdLimitArrayIndex !== null &&
      (args.swapForY
        ? index < tickIdLimitArrayIndex
        : index > tickIdLimitArrayIndex)
    ) {
      break;
    }
    tickArrayIndexes.push(index);
    if (tickArrayIndexes.length === maxTickArrays) {
      break;
    }
    index = getNonZeroLiquidityNextIndex(
      args.poolState,
      args.swapForY,
      args.swapForY ? index - 1 : index + 1,
      args.extensionState,
    );
  }

  const tickArrays = await Promise.all(
    tickArrayIndexes.map((tickArrayIndex) =>
      deriveTickArray(args.pool, tickArrayIndex, programAddress),
    ),
  );

  return {
    tickArrays,
    // The program reads the extension account only while the pool flag is
    // set, and then whenever the internal bitmap runs out mid-traversal, so
    // the flag alone decides: pass it when set even if every selected array
    // is internal, never when clear even if the current index overflows.
    requiresBitmapExtension,
  };
}
