import {
  safeAdd,
  tryCastU64,
  U64_MAX,
  U128_MAX,
  wrappingSub,
} from "../math/safe_math";
import type { DecodedPosition, DecodedTick } from "../types";

export type TickFeeGrowth = Pick<
  DecodedTick,
  "liquidityGross" | "feeGrowthOutsideX" | "feeGrowthOutsideY"
>;

export type FeeGrowthInside = {
  feeGrowthInsideX: bigint;
  feeGrowthInsideY: bigint;
};

export type PendingFees = {
  feeX: bigint;
  feeY: bigint;
};

export function positionTotalLiquidity(position: DecodedPosition): bigint {
  return safeAdd(
    safeAdd(
      position.permanentLockedLiquidity,
      position.unlockedLiquidity,
      U128_MAX,
    ),
    position.vestingLiquidity,
    U128_MAX,
  );
}

/**
 * Q64.64 fee growth per unit of liquidity accrued inside a tick range. Values
 * wrap at 2^128 like the program's counters, and an empty tick counts all
 * growth as below it (lower) or none as above it (upper).
 */
export function getFeeGrowthInside(args: {
  tickCurrentId: number;
  tickLower: TickFeeGrowth;
  tickLowerId: number;
  tickUpper: TickFeeGrowth;
  tickUpperId: number;
  feeGrowthGlobalX: bigint;
  feeGrowthGlobalY: bigint;
}): FeeGrowthInside {
  const { tickLower, tickUpper, feeGrowthGlobalX, feeGrowthGlobalY } = args;

  let belowX: bigint;
  let belowY: bigint;
  if (tickLower.liquidityGross === 0n) {
    belowX = feeGrowthGlobalX;
    belowY = feeGrowthGlobalY;
  } else if (args.tickCurrentId < args.tickLowerId) {
    belowX = wrappingSub(
      feeGrowthGlobalX,
      tickLower.feeGrowthOutsideX,
      U128_MAX,
    );
    belowY = wrappingSub(
      feeGrowthGlobalY,
      tickLower.feeGrowthOutsideY,
      U128_MAX,
    );
  } else {
    belowX = tickLower.feeGrowthOutsideX;
    belowY = tickLower.feeGrowthOutsideY;
  }

  let aboveX: bigint;
  let aboveY: bigint;
  if (tickUpper.liquidityGross === 0n) {
    aboveX = 0n;
    aboveY = 0n;
  } else if (args.tickCurrentId < args.tickUpperId) {
    aboveX = tickUpper.feeGrowthOutsideX;
    aboveY = tickUpper.feeGrowthOutsideY;
  } else {
    aboveX = wrappingSub(
      feeGrowthGlobalX,
      tickUpper.feeGrowthOutsideX,
      U128_MAX,
    );
    aboveY = wrappingSub(
      feeGrowthGlobalY,
      tickUpper.feeGrowthOutsideY,
      U128_MAX,
    );
  }

  return {
    feeGrowthInsideX: wrappingSub(
      wrappingSub(feeGrowthGlobalX, belowX, U128_MAX),
      aboveX,
      U128_MAX,
    ),
    feeGrowthInsideY: wrappingSub(
      wrappingSub(feeGrowthGlobalY, belowY, U128_MAX),
      aboveY,
      U128_MAX,
    ),
  };
}

/**
 * Fees a refresh would leave pending on one position slot: the amount already
 * pending plus `liquidity * (growthInside - checkpoint) >> 64`.
 */
export function getPendingFees(
  position: DecodedPosition,
  feeGrowthInside: FeeGrowthInside,
): PendingFees {
  const liquidity = positionTotalLiquidity(position);
  const delta = (inside: bigint, checkpoint: bigint): bigint =>
    (liquidity * wrappingSub(inside, checkpoint, U128_MAX)) >> 64n;
  return {
    feeX: safeAdd(
      position.feePendingX,
      tryCastU64(
        delta(feeGrowthInside.feeGrowthInsideX, position.feeGrowthCheckpointX),
      ),
      U64_MAX,
    ),
    feeY: safeAdd(
      position.feePendingY,
      tryCastU64(
        delta(feeGrowthInside.feeGrowthInsideY, position.feeGrowthCheckpointY),
      ),
      U64_MAX,
    ),
  };
}
