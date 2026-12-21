import { FEE_DENOMINATOR, MAX_BASIS_POINT } from "../constants";
import { PoolError } from "../errors";
import {
  assertBps,
  assertNonZeroU16,
  isIntegerIn,
} from "../helpers/validation";
import { baseFeeNumeratorByPeriod } from "../math/base_fee_math";

export function bpsToFeeNumerator(bps: number): bigint {
  if (!isIntegerIn(bps, 0, MAX_BASIS_POINT)) {
    throw PoolError.invalidParameters(
      "bps must be an integer in 0..=MAX_BASIS_POINT",
    );
  }
  return (BigInt(bps) * FEE_DENOMINATOR) / BigInt(MAX_BASIS_POINT);
}

export function getSchedulerFeeNumerators(
  linear: boolean,
  startingBaseFeeBps: number,
  endingBaseFeeBps: number,
  numberOfPeriod: number,
): { cliffFeeNumerator: bigint; reductionFactor: bigint } {
  assertBps(startingBaseFeeBps, "startingBaseFeeBps");
  assertBps(endingBaseFeeBps, "endingBaseFeeBps");
  assertNonZeroU16(numberOfPeriod, "numberOfPeriod");
  if (startingBaseFeeBps <= endingBaseFeeBps) {
    throw PoolError.invalidParameters(
      "startingBaseFeeBps must be greater than endingBaseFeeBps; use fixedBaseFeeParameters for a constant fee",
    );
  }

  const cliffFeeNumerator = bpsToFeeNumerator(startingBaseFeeBps);
  const minFeeNumerator = bpsToFeeNumerator(endingBaseFeeBps);

  let reductionFactor = linear
    ? (cliffFeeNumerator - minFeeNumerator) / BigInt(numberOfPeriod)
    : BigInt(
        Math.floor(
          MAX_BASIS_POINT *
            (1 -
              Math.pow(
                endingBaseFeeBps / startingBaseFeeBps,
                1 / numberOfPeriod,
              )),
        ),
      );

  // Float rounding and the program's Q64 pow can leave the settled fee a unit
  // under the ending fee, which fails on chain when the ending fee is 1 bps.
  while (
    reductionFactor !== 0n &&
    baseFeeNumeratorByPeriod(
      linear,
      cliffFeeNumerator,
      reductionFactor,
      numberOfPeriod,
    ) < minFeeNumerator
  ) {
    reductionFactor = reductionFactor - 1n;
  }

  if (reductionFactor === 0n) {
    throw PoolError.invalidParameters(
      "numberOfPeriod is too large for the fee range: reductionFactor rounds to zero",
    );
  }
  return { cliffFeeNumerator, reductionFactor };
}
