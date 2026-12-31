import type { ReadonlyUint8Array } from "@solana/kit";
import { MAX_BASIS_POINT } from "../constants";
import { PoolError } from "../errors";
import {
  decodePodUint,
  encodePodU16,
  encodePodU32,
  encodePodU64,
  toPodBytes,
} from "../helpers/pod";
import { baseFeeNumeratorByPeriod } from "../math/base_fee_math";
import {
  safeAdd,
  safeDiv,
  safeMul,
  safeSub,
  tryCastU16,
  U64_MAX,
  U256_MAX,
} from "../math/safe_math";
import type { BaseFeeConfig, BaseFeeConfigParameters } from "../generated";
import { BaseFeeMode } from "../types";
import { getSchedulerFeeNumerators } from "./fee_bps";
import { validateFeeBounds, validateSchedulerFields } from "./fee_bounds";

export type PodAlignedFeeMarketCapScheduler = {
  baseFeeMode: number;
  cliffFeeNumerator: bigint;
  reductionFactor: bigint;
  sqrtPriceStepBps: number;
  schedulerExpirationDuration: number;
  numberOfPeriod: number;
  padding: ReadonlyUint8Array;
};

export function decodePodAlignedFeeMarketCapScheduler(
  baseFee: BaseFeeConfig,
): PodAlignedFeeMarketCapScheduler {
  const data = toPodBytes(baseFee.data, 31);
  return {
    baseFeeMode: baseFee.baseFeeMode,
    cliffFeeNumerator: decodePodUint(data.subarray(0, 8)),
    reductionFactor: decodePodUint(data.subarray(8, 16)),
    sqrtPriceStepBps: Number(decodePodUint(data.subarray(16, 20))),
    schedulerExpirationDuration: Number(decodePodUint(data.subarray(20, 24))),
    numberOfPeriod: Number(decodePodUint(data.subarray(24, 26))),
    padding: data.subarray(26, 31),
  };
}

export type MarketCapSchedulerParams = {
  cliffFeeNumerator: bigint | number;
  reductionFactor: bigint | number;
  sqrtPriceStepBps: number;
  schedulerExpirationDuration: number;
  numberOfPeriod: number;
};

export function encodeMarketCapSchedulerBaseFeeData(
  params: MarketCapSchedulerParams,
): Uint8Array {
  const buf = new Uint8Array(31);
  buf.set(encodePodU64(params.cliffFeeNumerator, "cliffFeeNumerator"), 0);
  buf.set(encodePodU64(params.reductionFactor, "reductionFactor"), 8);
  buf.set(encodePodU32(params.sqrtPriceStepBps, "sqrtPriceStepBps"), 16);
  buf.set(
    encodePodU32(
      params.schedulerExpirationDuration,
      "schedulerExpirationDuration",
    ),
    20,
  );
  buf.set(encodePodU16(params.numberOfPeriod, "numberOfPeriod"), 24);
  return buf;
}

function getPassedPeriod(
  inner: PodAlignedFeeMarketCapScheduler,
  currentPoint: bigint,
  activationPoint: bigint,
  initSqrtPrice: bigint,
  currentSqrtPrice: bigint,
): number {
  const schedulerExpirationPoint = safeAdd(
    activationPoint,
    BigInt(inner.schedulerExpirationDuration),
    U64_MAX,
  );

  if (
    currentPoint > schedulerExpirationPoint ||
    currentPoint < activationPoint
  ) {
    return inner.numberOfPeriod;
  }

  if (currentSqrtPrice <= initSqrtPrice) {
    return 0;
  }

  const passedPeriod = safeDiv(
    safeDiv(
      safeMul(
        safeSub(currentSqrtPrice, initSqrtPrice, U256_MAX),
        BigInt(MAX_BASIS_POINT),
        U256_MAX,
      ),
      initSqrtPrice,
      U256_MAX,
    ),
    BigInt(inner.sqrtPriceStepBps),
    U256_MAX,
  );

  if (passedPeriod > BigInt(inner.numberOfPeriod)) {
    return inner.numberOfPeriod;
  }

  return tryCastU16(passedPeriod);
}

export class FeeMarketCapScheduler {
  readonly inner: PodAlignedFeeMarketCapScheduler;

  constructor(inner: PodAlignedFeeMarketCapScheduler) {
    this.inner = inner;
  }

  static fromBaseFeeConfig(baseFee: BaseFeeConfig): FeeMarketCapScheduler {
    return new FeeMarketCapScheduler(
      decodePodAlignedFeeMarketCapScheduler(baseFee),
    );
  }

  getBaseFeeNumeratorByPeriod(period: number): bigint {
    return baseFeeNumeratorByPeriod(
      this.inner.baseFeeMode === BaseFeeMode.MarketCapSchedulerLinear,
      this.inner.cliffFeeNumerator,
      this.inner.reductionFactor,
      period,
    );
  }

  validate(): void {
    validateSchedulerFields(this.inner);
    if (this.inner.sqrtPriceStepBps === 0) {
      throw PoolError.invalidParameters("sqrtPriceStepBps must be non-zero");
    }
    if (this.inner.schedulerExpirationDuration === 0) {
      throw PoolError.invalidParameters(
        "schedulerExpirationDuration must be non-zero",
      );
    }
    validateFeeBounds(
      this.getBaseFeeNumeratorByPeriod(this.inner.numberOfPeriod),
      this.inner.cliffFeeNumerator,
    );
  }

  getBaseFeeNumerator(
    currentPoint: bigint,
    activationPoint: bigint,
    initSqrtPrice: bigint,
    currentSqrtPrice: bigint,
  ): bigint {
    const period = getPassedPeriod(
      this.inner,
      currentPoint,
      activationPoint,
      initSqrtPrice,
      currentSqrtPrice,
    );
    return this.getBaseFeeNumeratorByPeriod(period);
  }
}

export type MarketCapSchedulerBpsParams = {
  baseFeeMode:
    | BaseFeeMode.MarketCapSchedulerLinear
    | BaseFeeMode.MarketCapSchedulerExponential;
  startingBaseFeeBps: number;
  endingBaseFeeBps: number;
  numberOfPeriod: number;
  priceMultiple: number; // spot-price multiple of the initial price at which the fee settles at the latest, > 1
  schedulerExpirationDuration: number; // slots or seconds after activation when the fee settles regardless of price
};

export function marketCapSchedulerBaseFeeParameters(
  params: MarketCapSchedulerBpsParams,
): BaseFeeConfigParameters {
  const { baseFeeMode, numberOfPeriod, priceMultiple } = params;
  if (
    baseFeeMode !== BaseFeeMode.MarketCapSchedulerLinear &&
    baseFeeMode !== BaseFeeMode.MarketCapSchedulerExponential
  ) {
    throw PoolError.invalidBaseFeeMode();
  }
  const { cliffFeeNumerator, reductionFactor } = getSchedulerFeeNumerators(
    baseFeeMode === BaseFeeMode.MarketCapSchedulerLinear,
    params.startingBaseFeeBps,
    params.endingBaseFeeBps,
    numberOfPeriod,
  );
  if (!(Number.isFinite(priceMultiple) && priceMultiple > 1)) {
    throw PoolError.invalidParameters("priceMultiple must be greater than 1");
  }
  const sqrtPriceStepBps = Math.floor(
    ((Math.sqrt(priceMultiple) - 1) * MAX_BASIS_POINT) / numberOfPeriod,
  );
  if (sqrtPriceStepBps === 0) {
    throw PoolError.invalidParameters(
      "priceMultiple is too small for numberOfPeriod: sqrtPriceStepBps rounds to zero",
    );
  }
  const baseFee = {
    baseFeeMode,
    data: encodeMarketCapSchedulerBaseFeeData({
      cliffFeeNumerator,
      reductionFactor,
      sqrtPriceStepBps,
      schedulerExpirationDuration: params.schedulerExpirationDuration,
      numberOfPeriod,
    }),
  };
  FeeMarketCapScheduler.fromBaseFeeConfig(baseFee).validate();
  return baseFee;
}
