import type { ReadonlyUint8Array } from "@solana/kit";
import { PoolError } from "../errors";
import {
  decodePodUint,
  encodePodU16,
  encodePodU64,
  toPodBytes,
} from "../helpers/pod";
import { isIntegerIn } from "../helpers/validation";
import { baseFeeNumeratorByPeriod } from "../math/base_fee_math";
import { safeDiv, safeSub, tryCastU16, U64_MAX } from "../math/safe_math";
import type { BaseFeeConfig, BaseFeeConfigParameters } from "../generated";
import { BaseFeeMode } from "../types";
import { getSchedulerFeeNumerators } from "./fee_bps";
import { validateFeeBounds, validateSchedulerFields } from "./fee_bounds";

export type PodAlignedFeeTimeScheduler = {
  baseFeeMode: number;
  cliffFeeNumerator: bigint;
  periodFrequency: bigint;
  reductionFactor: bigint;
  numberOfPeriod: number;
  padding: ReadonlyUint8Array;
};

export function decodePodAlignedFeeTimeScheduler(
  baseFee: BaseFeeConfig,
): PodAlignedFeeTimeScheduler {
  const data = toPodBytes(baseFee.data, 31);
  return {
    baseFeeMode: baseFee.baseFeeMode,
    cliffFeeNumerator: decodePodUint(data.subarray(0, 8)),
    periodFrequency: decodePodUint(data.subarray(8, 16)),
    reductionFactor: decodePodUint(data.subarray(16, 24)),
    numberOfPeriod: Number(decodePodUint(data.subarray(24, 26))),
    padding: data.subarray(26, 31),
  };
}

export type TimeSchedulerParams = {
  cliffFeeNumerator: bigint | number;
  periodFrequency: bigint | number;
  reductionFactor: bigint | number;
  numberOfPeriod: number;
};

export function encodeTimeSchedulerBaseFeeData(
  params: TimeSchedulerParams,
): Uint8Array {
  const buf = new Uint8Array(31);
  buf.set(encodePodU64(params.cliffFeeNumerator, "cliffFeeNumerator"), 0);
  buf.set(encodePodU64(params.periodFrequency, "periodFrequency"), 8);
  buf.set(encodePodU64(params.reductionFactor, "reductionFactor"), 16);
  buf.set(encodePodU16(params.numberOfPeriod, "numberOfPeriod"), 24);
  return buf;
}

function getPassedPeriod(
  inner: PodAlignedFeeTimeScheduler,
  currentPoint: bigint,
  activationPoint: bigint,
): number {
  if (currentPoint < activationPoint) {
    return inner.numberOfPeriod;
  }

  const period = safeDiv(
    safeSub(currentPoint, activationPoint, U64_MAX),
    inner.periodFrequency,
    U64_MAX,
  );
  if (period > BigInt(inner.numberOfPeriod)) {
    return inner.numberOfPeriod;
  }
  return tryCastU16(period);
}

export class FeeTimeScheduler {
  readonly inner: PodAlignedFeeTimeScheduler;

  constructor(inner: PodAlignedFeeTimeScheduler) {
    this.inner = inner;
  }

  static fromBaseFeeConfig(baseFee: BaseFeeConfig): FeeTimeScheduler {
    return new FeeTimeScheduler(decodePodAlignedFeeTimeScheduler(baseFee));
  }

  getBaseFeeNumeratorByPeriod(period: number): bigint {
    return baseFeeNumeratorByPeriod(
      this.inner.baseFeeMode === BaseFeeMode.TimeSchedulerLinear,
      this.inner.cliffFeeNumerator,
      this.inner.reductionFactor,
      period,
    );
  }

  validate(): void {
    validateSchedulerFields(this.inner);
    if (this.inner.periodFrequency === 0n) {
      throw PoolError.invalidParameters("periodFrequency must be non-zero");
    }
    validateFeeBounds(
      this.getBaseFeeNumeratorByPeriod(this.inner.numberOfPeriod),
      this.inner.cliffFeeNumerator,
    );
  }

  getBaseFeeNumerator(
    currentPoint: bigint,
    activationPoint: bigint,
    _initSqrtPrice: bigint,
    _currentSqrtPrice: bigint,
  ): bigint {
    const period = getPassedPeriod(this.inner, currentPoint, activationPoint);
    return this.getBaseFeeNumeratorByPeriod(period);
  }
}

export type TimeSchedulerBpsParams = {
  baseFeeMode:
    BaseFeeMode.TimeSchedulerLinear | BaseFeeMode.TimeSchedulerExponential;
  startingBaseFeeBps: number;
  endingBaseFeeBps: number;
  numberOfPeriod: number;
  totalDuration: number; // slots or seconds, per the pool's activation type; the fee settles earlier unless it is a multiple of numberOfPeriod
};

export function timeSchedulerBaseFeeParameters(
  params: TimeSchedulerBpsParams,
): BaseFeeConfigParameters {
  const { baseFeeMode, numberOfPeriod, totalDuration } = params;
  if (
    baseFeeMode !== BaseFeeMode.TimeSchedulerLinear &&
    baseFeeMode !== BaseFeeMode.TimeSchedulerExponential
  ) {
    throw PoolError.invalidBaseFeeMode();
  }
  const { cliffFeeNumerator, reductionFactor } = getSchedulerFeeNumerators(
    baseFeeMode === BaseFeeMode.TimeSchedulerLinear,
    params.startingBaseFeeBps,
    params.endingBaseFeeBps,
    numberOfPeriod,
  );
  if (!isIntegerIn(totalDuration, numberOfPeriod, Number.MAX_SAFE_INTEGER)) {
    throw PoolError.invalidParameters(
      "totalDuration must be an integer of at least numberOfPeriod",
    );
  }
  const baseFee = {
    baseFeeMode,
    data: encodeTimeSchedulerBaseFeeData({
      cliffFeeNumerator,
      periodFrequency: Math.floor(totalDuration / numberOfPeriod),
      reductionFactor,
      numberOfPeriod,
    }),
  };
  FeeTimeScheduler.fromBaseFeeConfig(baseFee).validate();
  return baseFee;
}
