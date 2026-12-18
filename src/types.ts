import type { Address, None, ReadonlyUint8Array, Some } from "@solana/kit";
import type {
  Pool,
  PoolActivationParameters,
  TickArrayBitmapExtension,
} from "./generated";

/**
 * A generated parameter struct as the builders take it: `null` where the
 * struct has a Kit `Option`.
 */
export type NullableOptions<T> = T extends None
  ? null
  : T extends Some<infer TValue>
    ? NullableOptions<TValue>
    : T extends ReadonlyUint8Array | bigint | boolean | number | string
      ? T
      : T extends (infer TItem)[]
        ? NullableOptions<TItem>[]
        : T extends object
          ? { [K in keyof T]: NullableOptions<T[K]> }
          : T;

// Fields the tick-array bitmap walk reads.
export type PoolBitmapState = Pick<
  Pool,
  | "tickCurrentId"
  | "tickSpacing"
  | "tickArrayBitmap"
  | "isBitmapExtensionInitialized"
>;
export type BitmapExtensionState = Pick<
  TickArrayBitmapExtension,
  "positiveBitmap" | "negativeBitmap"
>;

export type DecodedPoolRewardInfo = {
  mint: Address;
  vault: Address;
  authority: Address;
  emissionPerSecond: bigint;
  openTime: bigint;
  endTime: bigint;
  lastUpdateTime: bigint;
  cumulativeSecondsWithEmptyLiquidityReward: bigint;
  rewardGrowthGlobal: bigint;
  rewardTokenFlag: number;
};

export type DecodedPoolExtensions = {
  extensions: number;
  rewards?: DecodedPoolRewardInfo[];
  activation?: PoolActivationParameters;
};

export type DecodedPosition = {
  unlockedLiquidity: bigint;
  permanentLockedLiquidity: bigint;
  vestingLiquidity: bigint;
  releasedVestingLiquidity: bigint;
  feeGrowthCheckpointX: bigint;
  feeGrowthCheckpointY: bigint;
  feePendingX: bigint;
  feePendingY: bigint;
  tickLowerId: number;
  tickUpperId: number;
};

export type DecodedPositionRewardInfo = {
  growthInsideCheckpoint: bigint;
  pendingAmount: bigint;
};

export type DecodedPositionWithReward = DecodedPosition & {
  rewards: DecodedPositionRewardInfo[];
};

export type DecodePositionsOpts = {
  withReward?: boolean;
};

export type DecodedTick = {
  sqrtPrice: bigint;
  liquidityNet: bigint;
  liquidityGross: bigint;
  feeGrowthOutsideX: bigint;
  feeGrowthOutsideY: bigint;
  refCount: bigint;
  tickId: number;
  limitOrderAskSide: number;
  openOrderAmount: bigint;
  totalProcessingOrderAmount: bigint;
  processedOrderRemainingAmount: bigint;
  orderAge: bigint;
  fulfilledOrderAmountX: bigint;
  fulfilledOrderAmountY: bigint;
  limitOrderFeeAskSide: bigint;
  limitOrderFeeBidSide: bigint;
};

export type DecodedTickWithReward = DecodedTick & {
  rewardGrowthsOutside: bigint[];
};

export type DecodeTicksOpts = {
  withReward: boolean;
};

export type DecodedLimitOrderData = {
  amount: bigint;
  age: bigint;
  tickId: number;
  isAsk: number;
};

export type DecodedObservation = {
  lastUpdatedTimestamp: bigint;
  tickCumulative: bigint;
};

export enum Rounding {
  Up,
  Down,
}

export enum TokenProgramFlags {
  TokenProgram = 0,
  TokenProgram2022 = 1,
}

export enum CollectFeeMode {
  OutputToken = 0,
  OnlyY = 1,
}

export enum BaseFeeMode {
  Fixed = 0,
  TimeSchedulerLinear = 1,
  TimeSchedulerExponential = 2,
  MarketCapSchedulerLinear = 3,
  MarketCapSchedulerExponential = 4,
}

export enum ActivationType {
  Slot = 0,
  Timestamp = 1,
}

export enum ActivationMode {
  Open = 0,
  BondingCurve = 1,
  TimeBased = 2,
}

export enum PoolType {
  Static = 0,
  Dynamic = 1,
  LaunchPool = 2,
}

export enum PoolExtension {
  LiquidityMining = 0,
  ActivationAccess = 1,
}

export enum PoolStatus {
  Swap = 0,
  AddLiquidity = 1,
}

export enum StrategyType {
  Spot = 0,
  Curve = 1,
  BidAsk = 2,
  Custom = 3,
  Wave = 4,
}

export enum LiquiditySide {
  Bid = 0,
  Ask = 1,
  Active = 2,
}

export enum LiquidityLayout {
  Vertical = 0,
  Horizontal = 1,
}

export enum DynamicConfigPermission {
  CreatePoolWithoutMintValidation = 0,
}

export enum OperatorPermission {
  CreateConfigKey = 0,
  RemoveConfigKey = 1,
  SetPoolStatus = 2,
  InitializeReward = 3,
  UpdateRewardAuthority = 4,
  UpdatePartnerFee = 5,
  CircuitBreaker = 6,
}

/** Bit of `CircuitBreaker.disabledActions` for each group of user instructions. */
export enum ActionGroup {
  /** `swap`, `swapPartialFill` */
  Swap = 0,
  /**
   * `openPosition`, `expandPosition`, `addLiquidity`, `addLiquidityByWeight`,
   * `addLiquidityImbalance`
   */
  AddLiquidity = 1,
  /** `removeLiquidity`, `removeLiquidityByBps` */
  RemoveLiquidity = 2,
  /** `openLimitOrder` */
  OpenLimitOrder = 3,
  /** `cancelLimitOrder`, `closeLimitOrder` */
  CloseLimitOrder = 4,
  /** `claimFee`, `claimProtocolFee2`, `claimPartnerFee` */
  ClaimFee = 5,
  /** `claimReward` */
  ClaimReward = 6,
  /**
   * `closePosition`, `removePosition`, `lockPermanentPosition`,
   * `lockVestingPosition`, `updatePositionDelegatePermission`,
   * `updateLimitOrderDelegatePermission`
   */
  PositionManagement = 7,
  /**
   * `initializeReward`, `setRewardEmission`, `withdrawIneligibleRewards`,
   * `updateRewardAuthority`
   */
  RewardManagement = 8,
  /**
   * `initializePoolWithStaticConfig`, `initializePoolWithDynamicConfig`,
   * `initializeLaunchPool`
   */
  CreatePool = 9,
  /**
   * `initializeTickArray`, `initializeTickBitmapExtension`,
   * `increaseOracleLength`, `refreshFeesAndRewards`
   */
  Maintenance = 10,
}

export enum AccessRegistryOperatorPermission {
  CreateTokenBadge = 0,
  CloseTokenBadge = 1,
}

export enum PositionDelegatePermission {
  AddLiquidity = 0,
  RemoveLiquidity = 1,
  ClaimFee = 2,
  ClaimReward = 3,
  UpdatePositionRange = 4,
}

export enum LimitOrderDelegatePermission {
  CancelLimitOrder = 0,
}
