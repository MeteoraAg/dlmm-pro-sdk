import type { ReadonlyUint8Array } from "@solana/kit";
import { MAX_FEE_NUMERATOR, MIN_FEE_NUMERATOR } from "../constants";
import { PoolError } from "../errors";
import { assertZeroPadding } from "../helpers/validation";

export function validateFeeBounds(
  minFeeNumerator: bigint,
  maxFeeNumerator: bigint,
): void {
  if (
    minFeeNumerator < MIN_FEE_NUMERATOR ||
    maxFeeNumerator > MAX_FEE_NUMERATOR
  ) {
    throw PoolError.invalidParameters(
      "fee numerators must be in MIN_FEE_NUMERATOR..=MAX_FEE_NUMERATOR",
    );
  }
}

export function validateSchedulerFields(inner: {
  reductionFactor: bigint;
  numberOfPeriod: number;
  padding: ReadonlyUint8Array;
}): void {
  if (inner.reductionFactor === 0n) {
    throw PoolError.invalidParameters("reductionFactor must be non-zero");
  }
  if (inner.numberOfPeriod === 0) {
    throw PoolError.invalidParameters("numberOfPeriod must be non-zero");
  }
  assertZeroPadding(inner.padding);
}
