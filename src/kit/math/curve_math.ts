import { PoolError } from "../errors";
import { Rounding } from "../types";
import {
  divCeil,
  downScaleCeil,
  safeAdd,
  safeDiv,
  safeMul,
  safeShl,
  safeSub,
  tryCastU64,
  tryCastU128,
  U128_MAX,
  U256_MAX,
  U320_MAX,
} from "./safe_math";

/** Δx = L * (√P_upper - √P_lower) / (√P_upper * √P_lower) */
export function getDeltaAmountXUnchecked(
  lowerSqrtPrice: bigint,
  upperSqrtPrice: bigint,
  liquidity: bigint,
  round: Rounding,
): bigint {
  tryCastU128(lowerSqrtPrice);
  tryCastU128(upperSqrtPrice);
  tryCastU128(liquidity);
  if (lowerSqrtPrice === 0n) {
    throw PoolError.mathOverflow();
  }
  // (L << 64) * (√P_upper - √P_lower) passes 2^256 at the per-tick liquidity cap.
  const numerator1 = safeShl(liquidity, 64, U320_MAX);
  const numerator2 = safeSub(upperSqrtPrice, lowerSqrtPrice, U128_MAX);
  const prod = safeMul(numerator1, numerator2, U320_MAX);
  const denominator = safeMul(lowerSqrtPrice, upperSqrtPrice, U320_MAX);

  if (round === Rounding.Up) {
    return divCeil(prod, denominator);
  }
  return safeDiv(prod, denominator, U320_MAX);
}

export function getDeltaAmountX(
  lowerSqrtPrice: bigint,
  upperSqrtPrice: bigint,
  liquidity: bigint,
  round: Rounding,
): bigint {
  return tryCastU64(
    getDeltaAmountXUnchecked(lowerSqrtPrice, upperSqrtPrice, liquidity, round),
  );
}

/** Δy = L * (√P_upper - √P_lower) */
export function getDeltaAmountYUnchecked(
  lowerSqrtPrice: bigint,
  upperSqrtPrice: bigint,
  liquidity: bigint,
  round: Rounding,
): bigint {
  tryCastU128(lowerSqrtPrice);
  tryCastU128(upperSqrtPrice);
  tryCastU128(liquidity);
  const deltaSqrtPrice = safeSub(upperSqrtPrice, lowerSqrtPrice, U128_MAX);
  // u128 liquidity * Q64.64 delta overflows U192 at the per-tick liquidity cap.
  const prod = safeMul(liquidity, deltaSqrtPrice, U256_MAX);

  if (round === Rounding.Up) {
    return downScaleCeil(prod, 64);
  }
  return prod >> 64n;
}

export function getDeltaAmountY(
  lowerSqrtPrice: bigint,
  upperSqrtPrice: bigint,
  liquidity: bigint,
  round: Rounding,
): bigint {
  return tryCastU64(
    getDeltaAmountYUnchecked(lowerSqrtPrice, upperSqrtPrice, liquidity, round),
  );
}

export function getNextSqrtPriceFromInput(
  sqrtPrice: bigint,
  liquidity: bigint,
  amountIn: bigint,
  swapForY: boolean,
): bigint {
  tryCastU128(sqrtPrice);
  tryCastU128(liquidity);
  tryCastU64(amountIn);
  if (amountIn === 0n) {
    return sqrtPrice;
  }

  if (swapForY) {
    return getNextSqrtPriceFromAmountInXRoundingUp(
      sqrtPrice,
      liquidity,
      amountIn,
    );
  }
  return getNextSqrtPriceFromAmountInYRoundingDown(
    sqrtPrice,
    liquidity,
    amountIn,
  );
}

/** `√P' = √P × L / (L + Δx × √P)`, rounded up. */
function getNextSqrtPriceFromAmountInXRoundingUp(
  sqrtPrice: bigint,
  liquidity: bigint,
  amount: bigint,
): bigint {
  const shiftedLiquidity = safeShl(liquidity, 64, U320_MAX);
  const product = safeMul(amount, sqrtPrice, U320_MAX);
  const denominator = safeAdd(shiftedLiquidity, product, U320_MAX);
  const result = divCeil(
    safeMul(shiftedLiquidity, sqrtPrice, U320_MAX),
    denominator,
  );
  return tryCastU128(result);
}

/** `√P' = √P + Δy / L`, rounded down. */
function getNextSqrtPriceFromAmountInYRoundingDown(
  sqrtPrice: bigint,
  liquidity: bigint,
  amount: bigint,
): bigint {
  const quotient = safeDiv(safeShl(amount, 64, U128_MAX), liquidity, U128_MAX);
  const result = sqrtPrice + quotient;

  if (result > U128_MAX) {
    return U128_MAX;
  }
  return result;
}

/** L = Δx * √P_lower * √P_upper / (√P_upper - √P_lower); null when there is no X side. */
export function getLiquidityFromAmountX(
  lowerSqrtPrice: bigint,
  upperSqrtPrice: bigint,
  amountX: bigint,
): bigint | null {
  tryCastU128(lowerSqrtPrice);
  tryCastU128(upperSqrtPrice);
  tryCastU64(amountX);
  if (lowerSqrtPrice >= upperSqrtPrice) {
    return null;
  }

  const prod = safeMul(
    safeMul(amountX, lowerSqrtPrice, U320_MAX),
    upperSqrtPrice,
    U320_MAX,
  );
  const denominator = safeSub(upperSqrtPrice, lowerSqrtPrice, U128_MAX);
  return safeDiv(prod, denominator, U320_MAX) >> 64n;
}

/** L = (Δy << 64) / (√P_upper - √P_lower); null when there is no Y side. */
export function getLiquidityFromAmountY(
  lowerSqrtPrice: bigint,
  upperSqrtPrice: bigint,
  amountY: bigint,
): bigint | null {
  tryCastU128(lowerSqrtPrice);
  tryCastU128(upperSqrtPrice);
  tryCastU64(amountY);
  if (lowerSqrtPrice >= upperSqrtPrice) {
    return null;
  }
  const deltaSqrtPrice = safeSub(upperSqrtPrice, lowerSqrtPrice, U128_MAX);
  const prod = safeShl(amountY, 64, U128_MAX);
  return safeDiv(prod, deltaSqrtPrice, U128_MAX);
}
