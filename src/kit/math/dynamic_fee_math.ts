import { getBaseFeeNumerator } from "../base_fee";
import {
  MAX_BASIS_POINT,
  MAX_FEE_NUMERATOR,
  MAX_REFERENCE_AGE,
  Q64,
} from "../constants";
import { PoolError } from "../errors";
import type { DynamicFeeConfig, FeeConfig } from "../generated";
import {
  U64_MAX,
  U128_MAX,
  maxBigInt,
  minBigInt,
  safeDiv,
  safeMul,
  tryCastU32,
  tryCastU64,
} from "./safe_math";

const DOUBLE_MAX_BASIS_POINT = BigInt(MAX_BASIS_POINT * 2);
const V_FEE_ROUNDING = 99999999999n;
const V_FEE_SCALE = 100000000000n;

export type WorkingVariableFee = {
  sqrtPriceReference: bigint;
  lastSignificantSwapTimestamp: bigint;
  lastReferenceTimestamp: bigint;
  volatilityAccumulator: number;
  volatilityReference: number;
};

export function isDynamicFeeEnabled(config: DynamicFeeConfig): boolean {
  return config.initialized !== 0;
}

// On-chain approximation: Δtick = sqrt(Pmax) × 20,000 / sqrt(Pmin) − 20,000.
function getDeltaTick(sqrtPriceA: bigint, sqrtPriceB: bigint): bigint {
  const [upper, lower] =
    sqrtPriceA > sqrtPriceB
      ? [sqrtPriceA, sqrtPriceB]
      : [sqrtPriceB, sqrtPriceA];

  let prod = upper * DOUBLE_MAX_BASIS_POINT;
  if (prod > U128_MAX) {
    prod = U128_MAX;
  }
  if (lower === 0n) {
    throw PoolError.mathOverflow();
  }
  const deltaTick = prod / lower - DOUBLE_MAX_BASIS_POINT;
  return deltaTick < 0n ? 0n : deltaTick;
}

function saturatingElapsed(current: bigint, previous: bigint): bigint {
  const elapsed = current - previous;
  return elapsed < 0n ? 0n : elapsed;
}

export function updateReferences(
  variableFee: WorkingVariableFee,
  sqrtPriceCurrent: bigint,
  currentTimestamp: bigint,
  dynamicFeeConfig: DynamicFeeConfig,
): void {
  const referenceAge = saturatingElapsed(
    currentTimestamp,
    variableFee.lastReferenceTimestamp,
  );
  if (referenceAge > MAX_REFERENCE_AGE) {
    variableFee.sqrtPriceReference = sqrtPriceCurrent;
    variableFee.volatilityReference = 0;
    variableFee.lastReferenceTimestamp = currentTimestamp;
    return;
  }

  const maxTimestamp = maxBigInt(
    variableFee.lastReferenceTimestamp,
    variableFee.lastSignificantSwapTimestamp,
  );
  const elapsed = saturatingElapsed(currentTimestamp, maxTimestamp);
  if (elapsed < BigInt(dynamicFeeConfig.filterPeriod)) {
    return;
  }

  variableFee.sqrtPriceReference = sqrtPriceCurrent;
  variableFee.lastReferenceTimestamp = currentTimestamp;
  if (elapsed < BigInt(dynamicFeeConfig.decayPeriod)) {
    const volatilityReference = safeDiv(
      safeMul(
        BigInt(variableFee.volatilityAccumulator),
        BigInt(dynamicFeeConfig.reductionFactor),
        U64_MAX,
      ),
      BigInt(MAX_BASIS_POINT),
      U64_MAX,
    );
    variableFee.volatilityReference = tryCastU32(volatilityReference);
  } else {
    variableFee.volatilityReference = 0;
  }
}

export function updateVolatilityAccumulator(
  variableFee: WorkingVariableFee,
  sqrtPrice: bigint,
  dynamicFeeConfig: DynamicFeeConfig,
): void {
  const deltaTick = getDeltaTick(sqrtPrice, variableFee.sqrtPriceReference);

  const volatilityAccumulator =
    deltaTick * BigInt(MAX_BASIS_POINT) +
    BigInt(variableFee.volatilityReference);

  if (
    volatilityAccumulator > BigInt(dynamicFeeConfig.maxVolatilityAccumulator)
  ) {
    variableFee.volatilityAccumulator =
      dynamicFeeConfig.maxVolatilityAccumulator;
  } else {
    variableFee.volatilityAccumulator = Number(volatilityAccumulator);
  }
}

export function volatilityAccumulatorForPriceChange(
  maxPriceChangeBps: number,
): number {
  if (
    !Number.isInteger(maxPriceChangeBps) ||
    maxPriceChangeBps < 1 ||
    maxPriceChangeBps > MAX_BASIS_POINT
  ) {
    throw PoolError.invalidParameters(
      "maxPriceChangeBps must be an integer in 1..=MAX_BASIS_POINT",
    );
  }
  const volatility =
    getDeltaTick(floorSqrtPriceRatioQ64(maxPriceChangeBps), Q64) *
    BigInt(MAX_BASIS_POINT);
  if (volatility > 0xffffffn) {
    throw PoolError.invalidParameters("maxVolatilityAccumulator exceeds a u24");
  }
  return Number(volatility);
}

export function variableFeeControlForCap(
  maxFeeNumerator: bigint,
  volatilityAccumulator: number,
): number {
  if (
    !Number.isInteger(volatilityAccumulator) ||
    volatilityAccumulator < 1 ||
    volatilityAccumulator > 0xffffff
  ) {
    throw PoolError.invalidParameters(
      "volatilityAccumulator must be a non-zero u24",
    );
  }
  if (maxFeeNumerator < 0n || maxFeeNumerator > MAX_FEE_NUMERATOR) {
    throw PoolError.invalidParameters(
      "maxFeeNumerator must be in 0..=MAX_FEE_NUMERATOR",
    );
  }
  const control =
    (maxFeeNumerator * V_FEE_SCALE) /
    (BigInt(volatilityAccumulator) * BigInt(volatilityAccumulator));
  if (control > 0xffffffn) {
    throw PoolError.invalidParameters("variableFeeControl exceeds a u24");
  }
  return Number(control);
}

// floor(sqrt(1 + bps/MAX_BASIS_POINT) << 64). The price ratio is at most 2.
function floorSqrtPriceRatioQ64(priceChangeBps: number): bigint {
  const limit = Q64 * Q64 * BigInt(MAX_BASIS_POINT + priceChangeBps);
  let lo = Q64;
  let hi = Q64 * 2n;
  while (lo < hi) {
    const mid = (lo + hi + 1n) >> 1n;
    if (mid * mid * BigInt(MAX_BASIS_POINT) <= limit) {
      lo = mid;
    } else {
      hi = mid - 1n;
    }
  }
  return lo;
}

export function calculateTradingFeeNumerator(
  variableFeeControl: number,
  volatilityAccumulator: number,
): bigint {
  const squareVfaTick =
    BigInt(volatilityAccumulator) * BigInt(volatilityAccumulator);
  // Damm-v2's (vol_acc × bin_step)² × vfc / 1e11 with the fixed 1 bps price
  // step folded into Δtick; ceil so any non-zero fee is at least 1.
  const vFee = BigInt(variableFeeControl) * squareVfaTick;
  return tryCastU64((vFee + V_FEE_ROUNDING) / V_FEE_SCALE);
}

function getDynamicFeeNumerator(
  dynamicFeeConfig: DynamicFeeConfig,
  variableFee: WorkingVariableFee,
): bigint {
  if (!isDynamicFeeEnabled(dynamicFeeConfig)) {
    return 0n;
  }
  return calculateTradingFeeNumerator(
    dynamicFeeConfig.variableFeeControl,
    variableFee.volatilityAccumulator,
  );
}

export function getTotalTradingFeeNumerator(
  feeConfig: FeeConfig,
  variableFee: WorkingVariableFee,
  currentPoint: bigint,
  activationPoint: bigint,
  initSqrtPrice: bigint,
  currentSqrtPrice: bigint,
): bigint {
  const baseFeeNumerator = getBaseFeeNumerator(
    feeConfig.baseFee,
    currentPoint,
    activationPoint,
    initSqrtPrice,
    currentSqrtPrice,
  );

  const dynamicFeeNumerator = getDynamicFeeNumerator(
    feeConfig.dynamicFee,
    variableFee,
  );

  return minBigInt(baseFeeNumerator + dynamicFeeNumerator, MAX_FEE_NUMERATOR);
}
