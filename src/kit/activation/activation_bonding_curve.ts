import { DEFAULT_ADDRESS, MAX_BASIS_POINT, MAX_TICK_ID } from "../constants";
import { PoolError } from "../errors";
import type { PoolActivationInfoParameters } from "../generated";
import { decodePodUint, encodePodU64, toPodBytes } from "../helpers/pod";
import { assertZeroPadding } from "../helpers/validation";
import { alignTickDown } from "../helpers/tick_array";
import { getSqrtPriceFromTickId } from "../math/tick_math";
import { mulDivU192 } from "../math/safe_math";
import { ActivationMode } from "../types";
import type { ActivationInitializeContext } from ".";

export type PodAlignedActivationBondingCurve = {
  activationMode: number;
  isReachTarget: number;
  padding: Uint8Array;
  targetIncreaseBps: bigint;
};

export function decodePodAlignedActivationBondingCurve(
  info: PoolActivationInfoParameters,
): PodAlignedActivationBondingCurve {
  const data = toPodBytes(info.data, 15);
  return {
    activationMode: info.activationMode,
    isReachTarget: data[0],
    padding: data.slice(1, 7),
    targetIncreaseBps: decodePodUint(data.subarray(7, 15)),
  };
}

export type BondingCurveActivationParams = {
  targetIncreaseBps: bigint | number;
};

export function encodeBondingCurveActivationData(
  params: BondingCurveActivationParams,
): Uint8Array {
  const buf = new Uint8Array(15);
  buf.set(encodePodU64(params.targetIncreaseBps, "targetIncreaseBps"), 7);
  return buf;
}

export class ActivationBondingCurveHandler {
  readonly inner: PodAlignedActivationBondingCurve;

  constructor(inner: PodAlignedActivationBondingCurve) {
    this.inner = inner;
  }

  static fromPoolActivationInfo(
    info: PoolActivationInfoParameters,
  ): ActivationBondingCurveHandler {
    return new ActivationBondingCurveHandler(
      decodePodAlignedActivationBondingCurve(info),
    );
  }

  validateInitialize({
    initSqrtPrice,
    tickSpacing,
    whitelistedAddLiquidity,
  }: ActivationInitializeContext): void {
    if (this.inner.isReachTarget !== 0) {
      throw PoolError.invalidParameters("isReachTarget must be 0");
    }
    assertZeroPadding(this.inner.padding);
    // Without a whitelisted depositor the pool can never be seeded, so it can
    // never reach the target price that opens up public deposits.
    if (whitelistedAddLiquidity === DEFAULT_ADDRESS) {
      throw PoolError.invalidParameters(
        "whitelistedAddLiquidity must not be the default public key",
      );
    }
    if (this.inner.targetIncreaseBps <= BigInt(MAX_BASIS_POINT)) {
      throw PoolError.invalidParameters(
        "targetIncreaseBps must be above MAX_BASIS_POINT",
      );
    }

    const target = mulDivU192(
      initSqrtPrice,
      this.inner.targetIncreaseBps,
      BigInt(MAX_BASIS_POINT),
    );
    const alignedMaxTickId = alignTickDown(MAX_TICK_ID, tickSpacing);
    if (target > getSqrtPriceFromTickId(alignedMaxTickId)) {
      throw PoolError.invalidParameters(
        "initSqrtPrice * targetIncreaseBps must not exceed the aligned max tick price",
      );
    }
  }

  canSwap(_currentPoint: bigint): boolean {
    return true;
  }

  canAddLiquidity(_currentPoint: bigint): boolean {
    return this.inner.isReachTarget === 1;
  }

  canRemoveLiquidity(_currentPoint: bigint): boolean {
    return this.inner.isReachTarget === 1;
  }
}

export function bondingCurveActivationParameters(
  params: BondingCurveActivationParams,
): PoolActivationInfoParameters {
  return {
    activationMode: ActivationMode.BondingCurve,
    data: encodeBondingCurveActivationData(params),
  };
}
