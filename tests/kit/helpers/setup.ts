import type { Address } from "@solana/kit";
import {
  ActivationType,
  BaseFeeMode,
  CollectFeeMode,
  DEFAULT_ADDRESS,
  encodeFixedBaseFeeData,
  type DynamicFeeParameters,
  type InitializePoolWithDynamicParameters,
  type NullableOptions,
  type StaticConfigParameters,
} from "../../../src/kit";

let configIndex = 0n;

/** Config PDAs are seeded by an index, so each config takes the next one. */
export function nextConfigIndex(): bigint {
  configIndex += 1n;
  return configIndex;
}

export function defaultStaticConfigArgs(
  poolCreatorAuthority: Address | null = DEFAULT_ADDRESS,
): NullableOptions<StaticConfigParameters> {
  return {
    poolFees: {
      baseFeeParameter: {
        baseFeeMode: BaseFeeMode.Fixed,
        data: encodeFixedBaseFeeData(1_000_000),
      },
      dynamicFeeParameter: null,
    },
    tickSpacing: 1,
    collectFeeMode: CollectFeeMode.OutputToken,
    activationType: ActivationType.Timestamp,
    extensions: 0,
    poolCreatorAuthority,
  };
}

export function defaultDynamicPoolParameters(
  initialSqrtPrice: bigint,
): NullableOptions<InitializePoolWithDynamicParameters> {
  return {
    poolFees: {
      baseFeeParameter: {
        baseFeeMode: BaseFeeMode.Fixed,
        data: encodeFixedBaseFeeData(1_000_000),
      },
      dynamicFeeParameter: null,
    },
    tickSpacing: 1,
    collectFeeMode: CollectFeeMode.OutputToken,
    initialSqrtPrice,
    activationType: ActivationType.Timestamp,
    activationPoint: null,
    extensions: 0,
    poolActivation: null,
  };
}

export const DYNAMIC_FEE_PARAMETERS: DynamicFeeParameters = {
  maxVolatilityAccumulator: 350_000,
  variableFeeControl: 2_000_000,
  filterPeriod: 30,
  decayPeriod: 600,
  reductionFactor: 5_000,
  minDeltaTickForSignificantSwap: 4,
};
