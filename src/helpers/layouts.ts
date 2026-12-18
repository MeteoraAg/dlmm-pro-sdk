import {
  fixCodecSize,
  getAddressCodec,
  getArrayCodec,
  getBytesCodec,
  getI32Codec,
  getI64Codec,
  getI128Codec,
  getStructCodec,
  getU8Codec,
  getU64Codec,
  getU128Codec,
  padRightCodec,
} from "@solana/kit";
import { NUM_REWARDS, NUMBER_OF_ACTIVATION_MODES } from "../constants";

export const POOL_REWARD_INFO_LAYOUT = getStructCodec([
  ["mint", getAddressCodec()],
  ["vault", getAddressCodec()],
  ["authority", getAddressCodec()],
  ["emissionPerSecond", getU128Codec()],
  ["openTime", getU64Codec()],
  ["endTime", getU64Codec()],
  ["lastUpdateTime", getU64Codec()],
  ["cumulativeSecondsWithEmptyLiquidityReward", getU64Codec()],
  ["rewardGrowthGlobal", getU128Codec()],
  ["rewardTokenFlag", padRightCodec(getU8Codec(), 15)],
]);

export const POOL_REWARD_LAYOUT = getStructCodec([
  ["rewards", getArrayCodec(POOL_REWARD_INFO_LAYOUT, { size: NUM_REWARDS })],
]);

const POOL_ACTIVATION_INFO_LAYOUT = getStructCodec([
  ["activationMode", getU8Codec()],
  ["data", fixCodecSize(getBytesCodec(), 15)],
]);

export const POOL_ACTIVATION_LAYOUT = getStructCodec([
  ["whitelistedSwap", getAddressCodec()],
  ["whitelistedAddLiquidity", getAddressCodec()],
  ["whitelistedRemoveLiquidity", getAddressCodec()],
  [
    "activations",
    getArrayCodec(POOL_ACTIVATION_INFO_LAYOUT, {
      size: NUMBER_OF_ACTIVATION_MODES,
    }),
  ],
]);

const POSITION_FIELDS = [
  ["unlockedLiquidity", getU128Codec()],
  ["permanentLockedLiquidity", getU128Codec()],
  ["vestingLiquidity", getU128Codec()],
  ["releasedVestingLiquidity", getU128Codec()],
  ["feeGrowthCheckpointX", getU128Codec()],
  ["feeGrowthCheckpointY", getU128Codec()],
  ["feePendingX", getU64Codec()],
  ["feePendingY", getU64Codec()],
  ["tickLowerId", getI32Codec()],
  ["tickUpperId", padRightCodec(getI32Codec(), 8)],
] as const;

export const POSITION_LAYOUT = getStructCodec(POSITION_FIELDS);

const POSITION_REWARD_INFO_LAYOUT = getStructCodec([
  ["growthInsideCheckpoint", getU128Codec()],
  ["pendingAmount", padRightCodec(getU64Codec(), 8)],
]);

export const POSITION_WITH_REWARD_LAYOUT = getStructCodec([
  ...POSITION_FIELDS,
  [
    "rewards",
    getArrayCodec(POSITION_REWARD_INFO_LAYOUT, { size: NUM_REWARDS }),
  ],
]);

const TICK_FIELDS = [
  ["sqrtPrice", getU128Codec()],
  ["liquidityNet", getI128Codec()],
  ["liquidityGross", getU128Codec()],
  ["feeGrowthOutsideX", getU128Codec()],
  ["feeGrowthOutsideY", getU128Codec()],
  ["refCount", getU64Codec()],
  ["tickId", padRightCodec(getI32Codec(), 3)],
  ["limitOrderAskSide", getU8Codec()],
  ["openOrderAmount", getU64Codec()],
  ["totalProcessingOrderAmount", getU64Codec()],
  ["processedOrderRemainingAmount", getU64Codec()],
  ["orderAge", getU64Codec()],
  ["fulfilledOrderAmountX", getU64Codec()],
  ["fulfilledOrderAmountY", getU64Codec()],
  ["limitOrderFeeAskSide", getU64Codec()],
  ["limitOrderFeeBidSide", getU64Codec()],
] as const;

export const TICK_LAYOUT = getStructCodec(TICK_FIELDS);

export const TICK_WITH_REWARD_LAYOUT = getStructCodec([
  ...TICK_FIELDS,
  [
    "rewardGrowthsOutside",
    getArrayCodec(getU128Codec(), { size: NUM_REWARDS }),
  ],
]);

export const LIMIT_ORDER_DATA_LAYOUT = getStructCodec([
  ["amount", getU64Codec()],
  ["age", getU64Codec()],
  ["tickId", getI32Codec()],
  ["isAsk", padRightCodec(getU8Codec(), 3)],
]);

export const OBSERVATION_LAYOUT = getStructCodec([
  ["lastUpdatedTimestamp", getU64Codec()],
  ["tickCumulative", getI64Codec()],
]);
