import { MAX_SLOT_BUFFER, MAX_TIME_BUFFER } from "../constants";
import { PoolError } from "../errors";
import type { PoolActivationInfoParameters } from "../generated";
import { decodePodUint, encodePodU64, toPodBytes } from "../helpers/pod";
import { bitLength, safeAdd, U64_MAX } from "../math/safe_math";
import { ActivationMode, ActivationType } from "../types";
import type { ActivationInitializeContext } from ".";

export type PodAlignedActivationTimeBased = {
  activationMode: number;
  swapPoint: bigint;
  addLiquidityPoint: bigint;
  removeLiquidityPoint: bigint;
};

function readZ40(data: Uint8Array, offset: number): bigint {
  return decodePodUint(data.subarray(offset, offset + 5));
}

function writeZ40(
  buf: Uint8Array,
  offset: number,
  value: bigint,
  name: string,
): void {
  if (value < 0n || bitLength(value) > 40) {
    throw PoolError.invalidParameters(`${name} must fit in 40 bits`);
  }
  buf.set(encodePodU64(value, name).subarray(0, 5), offset);
}

export function decodePodAlignedActivationTimeBased(
  info: PoolActivationInfoParameters,
): PodAlignedActivationTimeBased {
  const data = Uint8Array.from(toPodBytes(info.data, 15));
  return {
    activationMode: info.activationMode,
    swapPoint: readZ40(data, 0),
    addLiquidityPoint: readZ40(data, 5),
    removeLiquidityPoint: readZ40(data, 10),
  };
}

export type TimeBasedActivationParams = {
  swapPoint: bigint;
  addLiquidityPoint: bigint;
  removeLiquidityPoint: bigint;
};

export function encodeTimeBasedActivationData(
  params: TimeBasedActivationParams,
): Uint8Array {
  const buf = new Uint8Array(15);
  writeZ40(buf, 0, params.swapPoint, "swapPoint");
  writeZ40(buf, 5, params.addLiquidityPoint, "addLiquidityPoint");
  writeZ40(buf, 10, params.removeLiquidityPoint, "removeLiquidityPoint");
  return buf;
}

export class ActivationTimeBasedHandler {
  readonly inner: PodAlignedActivationTimeBased;

  constructor(inner: PodAlignedActivationTimeBased) {
    this.inner = inner;
  }

  static fromPoolActivationInfo(
    info: PoolActivationInfoParameters,
  ): ActivationTimeBasedHandler {
    return new ActivationTimeBasedHandler(
      decodePodAlignedActivationTimeBased(info),
    );
  }

  validateInitialize({
    activationPoint,
    currentPoint,
    activationType,
  }: ActivationInitializeContext): void {
    const farthestFuture = safeAdd(
      currentPoint,
      BigInt(
        activationType === ActivationType.Slot
          ? MAX_SLOT_BUFFER
          : MAX_TIME_BUFFER,
      ),
      U64_MAX,
    );

    if (activationPoint !== this.inner.swapPoint) {
      throw PoolError.invalidParameters("activationPoint must equal swapPoint");
    }

    if (
      currentPoint > this.inner.swapPoint ||
      currentPoint > this.inner.addLiquidityPoint ||
      currentPoint > this.inner.removeLiquidityPoint
    ) {
      throw PoolError.invalidParameters(
        "swapPoint, addLiquidityPoint and removeLiquidityPoint must not be before currentPoint",
      );
    }

    if (
      farthestFuture < this.inner.swapPoint ||
      farthestFuture < this.inner.addLiquidityPoint ||
      farthestFuture < this.inner.removeLiquidityPoint
    ) {
      throw PoolError.invalidParameters(
        "swapPoint, addLiquidityPoint and removeLiquidityPoint must be at most MAX_TIME_BUFFER or MAX_SLOT_BUFFER after currentPoint",
      );
    }
  }

  canSwap(currentPoint: bigint): boolean {
    return currentPoint >= this.inner.swapPoint;
  }

  canAddLiquidity(currentPoint: bigint): boolean {
    return currentPoint >= this.inner.addLiquidityPoint;
  }

  canRemoveLiquidity(currentPoint: bigint): boolean {
    return currentPoint >= this.inner.removeLiquidityPoint;
  }
}

export function timeBasedActivationParameters(
  params: TimeBasedActivationParams,
): PoolActivationInfoParameters {
  return {
    activationMode: ActivationMode.TimeBased,
    data: encodeTimeBasedActivationData(params),
  };
}
