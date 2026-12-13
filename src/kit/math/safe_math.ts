import { PoolError } from "../errors";
import { ActivationMode, ActivationType, CollectFeeMode } from "../types";

export const U16_MAX = 65535n;
export const U32_MAX = 4294967295n;
export const U64_MAX = (1n << 64n) - 1n;
export const U128_MAX = (1n << 128n) - 1n;
export const U192_MAX = (1n << 192n) - 1n;
export const U256_MAX = (1n << 256n) - 1n;
export const U320_MAX = (1n << 320n) - 1n;

export const I32_MIN = -2147483648;
export const I32_MAX = 2147483647;
export const I128_MAX = (1n << 127n) - 1n;

export function minBigInt(lhs: bigint, rhs: bigint): bigint {
  return lhs < rhs ? lhs : rhs;
}

export function maxBigInt(lhs: bigint, rhs: bigint): bigint {
  return lhs > rhs ? lhs : rhs;
}

/** Bits needed for the magnitude of `value`; zero has none. */
export function bitLength(value: bigint): number {
  const magnitude = value < 0n ? -value : value;
  return magnitude === 0n ? 0 : magnitude.toString(2).length;
}

/** Trailing zero bits of `value`; zero has none. */
export function trailingZeroBits(value: bigint): number {
  if (value === 0n) {
    return 0;
  }
  const magnitude = value < 0n ? -value : value;
  return bitLength(magnitude & -magnitude) - 1;
}

export function isUnsigned(value: bigint, max: bigint): boolean {
  return value >= 0n && value <= max;
}

function assertUnsigned(value: bigint, max: bigint): bigint {
  if (!isUnsigned(value, max)) {
    throw PoolError.mathOverflow();
  }
  return value;
}

export function safeAdd(lhs: bigint, rhs: bigint, max: bigint): bigint {
  return assertUnsigned(lhs + rhs, max);
}

export function safeSub(lhs: bigint, rhs: bigint, max: bigint): bigint {
  return assertUnsigned(lhs - rhs, max);
}

export function safeMul(lhs: bigint, rhs: bigint, max: bigint): bigint {
  return assertUnsigned(lhs * rhs, max);
}

export function safeDiv(lhs: bigint, rhs: bigint, max: bigint): bigint {
  if (rhs === 0n) {
    throw PoolError.mathOverflow();
  }
  return assertUnsigned(lhs / rhs, max);
}

/** `a × b / c` through U192, cast back to u128. */
export function mulDivU192(a: bigint, b: bigint, c: bigint): bigint {
  return tryCastU128(safeDiv(safeMul(a, b, U192_MAX), c, U192_MAX));
}

export function safeShl(lhs: bigint, offset: number, max: bigint): bigint {
  const width = bitLength(max);
  if (offset < 0 || offset >= width) {
    throw PoolError.mathOverflow();
  }
  return (lhs << BigInt(offset)) & max;
}

export function wrappingSub(lhs: bigint, rhs: bigint, max: bigint): bigint {
  const modulus = max + 1n;
  return (((lhs - rhs) % modulus) + modulus) % modulus;
}

export function downScaleCeil(value: bigint, shift: number): bigint {
  const quotient = value >> BigInt(shift);
  // Any set bit below shift means a non zero remainder.
  if (trailingZeroBits(value) < shift && value !== 0n) {
    return quotient + 1n;
  }
  return quotient;
}

export function divCeil(lhs: bigint, rhs: bigint): bigint {
  if (rhs === 0n) {
    throw PoolError.mathOverflow();
  }
  const quotient = lhs / rhs;
  if (lhs % rhs !== 0n) {
    return quotient + 1n;
  }
  return quotient;
}

export function checkedMul(
  lhs: bigint,
  rhs: bigint,
  max: bigint,
): bigint | null {
  const product = lhs * rhs;
  if (!isUnsigned(product, max)) {
    return null;
  }
  return product;
}

export function checkedDiv(
  lhs: bigint,
  rhs: bigint,
  max: bigint,
): bigint | null {
  if (rhs === 0n) {
    return null;
  }
  const result = lhs / rhs;
  if (!isUnsigned(result, max)) {
    return null;
  }
  return result;
}

export function tryCastU16(value: bigint): number {
  if (!isUnsigned(value, U16_MAX)) {
    throw PoolError.typeCastFailed();
  }
  return Number(value);
}

export function tryCastU32(value: bigint): number {
  if (!isUnsigned(value, U32_MAX)) {
    throw PoolError.typeCastFailed();
  }
  return Number(value);
}

export function tryCastU64(value: bigint): bigint {
  if (!isUnsigned(value, U64_MAX)) {
    throw PoolError.typeCastFailed();
  }
  return value;
}

export function tryCastU128(value: bigint): bigint {
  if (!isUnsigned(value, U128_MAX)) {
    throw PoolError.typeCastFailed();
  }
  return value;
}

export function tryCastI32(value: bigint): number {
  if (value < BigInt(I32_MIN) || value > BigInt(I32_MAX)) {
    throw PoolError.typeCastFailed();
  }
  return Number(value);
}

export function tryCastCollectFeeMode(value: number): CollectFeeMode {
  if (value === CollectFeeMode.OutputToken || value === CollectFeeMode.OnlyY) {
    return value;
  }
  throw PoolError.typeCastFailed();
}

export function tryCastActivationType(value: number): ActivationType {
  if (value === ActivationType.Slot || value === ActivationType.Timestamp) {
    return value;
  }
  throw PoolError.invalidActivationType();
}

export function tryCastActivationMode(value: number): ActivationMode {
  switch (value) {
    case ActivationMode.Open:
    case ActivationMode.BondingCurve:
    case ActivationMode.TimeBased:
      return value;
    default:
      throw PoolError.invalidActivationAccess();
  }
}
