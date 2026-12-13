import type { ReadonlyUint8Array } from "@solana/kit";
import { decodePodUint, encodePodU64, toPodBytes } from "../helpers/pod";
import { assertBps, assertZeroPadding } from "../helpers/validation";
import type { BaseFeeConfig, BaseFeeConfigParameters } from "../generated";
import { BaseFeeMode } from "../types";
import { bpsToFeeNumerator } from "./fee_bps";
import { validateFeeBounds } from "./fee_bounds";

export type PodAlignedFixedFee = {
  baseFeeMode: number;
  cliffFeeNumerator: bigint;
  padding: ReadonlyUint8Array;
};

export function decodePodAlignedFixedFee(
  baseFee: BaseFeeConfig,
): PodAlignedFixedFee {
  const data = toPodBytes(baseFee.data, 31);
  return {
    baseFeeMode: baseFee.baseFeeMode,
    cliffFeeNumerator: decodePodUint(data.subarray(0, 8)),
    padding: data.subarray(8, 31),
  };
}

export function encodeFixedBaseFeeData(
  cliffFeeNumerator: bigint | number,
): Uint8Array {
  const buf = new Uint8Array(31);
  buf.set(encodePodU64(cliffFeeNumerator, "cliffFeeNumerator"), 0);
  return buf;
}

export class FixedBaseFeeHandler {
  readonly inner: PodAlignedFixedFee;

  constructor(inner: PodAlignedFixedFee) {
    this.inner = inner;
  }

  static fromBaseFeeConfig(baseFee: BaseFeeConfig): FixedBaseFeeHandler {
    return new FixedBaseFeeHandler(decodePodAlignedFixedFee(baseFee));
  }

  validate(): void {
    validateFeeBounds(
      this.inner.cliffFeeNumerator,
      this.inner.cliffFeeNumerator,
    );
    assertZeroPadding(this.inner.padding);
  }

  getBaseFeeNumerator(
    _currentPoint: bigint,
    _activationPoint: bigint,
    _initSqrtPrice: bigint,
    _currentSqrtPrice: bigint,
  ): bigint {
    return this.inner.cliffFeeNumerator;
  }
}

export function fixedBaseFeeParameters(
  feeBps: number,
): BaseFeeConfigParameters {
  assertBps(feeBps, "feeBps");
  const baseFee = {
    baseFeeMode: BaseFeeMode.Fixed,
    data: encodeFixedBaseFeeData(bpsToFeeNumerator(feeBps)),
  };
  FixedBaseFeeHandler.fromBaseFeeConfig(baseFee).validate();
  return baseFee;
}
