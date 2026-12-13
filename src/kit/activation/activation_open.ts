import { toPodBytes } from "../helpers/pod";
import { assertZeroPadding } from "../helpers/validation";
import type { PoolActivationInfoParameters } from "../generated";
import { ActivationMode } from "../types";
import type { ActivationInitializeContext } from ".";

export type PodAlignedActivationOpen = {
  activationMode: number;
  padding: Uint8Array;
};

export function decodePodAlignedActivationOpen(
  info: PoolActivationInfoParameters,
): PodAlignedActivationOpen {
  return {
    activationMode: info.activationMode,
    padding: Uint8Array.from(toPodBytes(info.data, 15)),
  };
}

export class ActivationOpenHandler {
  readonly inner: PodAlignedActivationOpen;

  constructor(inner: PodAlignedActivationOpen) {
    this.inner = inner;
  }

  static fromPoolActivationInfo(
    info: PoolActivationInfoParameters,
  ): ActivationOpenHandler {
    return new ActivationOpenHandler(decodePodAlignedActivationOpen(info));
  }

  validateInitialize(_context: ActivationInitializeContext): void {
    assertZeroPadding(this.inner.padding);
  }

  canSwap(_currentPoint: bigint): boolean {
    return true;
  }

  canAddLiquidity(_currentPoint: bigint): boolean {
    return true;
  }

  canRemoveLiquidity(_currentPoint: bigint): boolean {
    return true;
  }
}

export function openActivationParameters(): PoolActivationInfoParameters {
  return {
    activationMode: ActivationMode.Open,
    data: new Uint8Array(15),
  };
}
