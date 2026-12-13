import {
  containsBytes,
  type FixedSizeDecoder,
  type ReadonlyUint8Array,
} from "@solana/kit";
import { POOL_EXTENSION_VARIANT_COUNT } from "../constants";
import { PoolError } from "../errors";
import {
  getLimitOrderSize,
  getOracleSize,
  getPoolDecoder,
  getPoolSize,
  getPositionArraySize,
  getTickArraySize,
  LIMIT_ORDER_DISCRIMINATOR,
  ORACLE_DISCRIMINATOR,
  POOL_DISCRIMINATOR,
  POSITION_ARRAY_DISCRIMINATOR,
  TICK_ARRAY_DISCRIMINATOR,
  type CircuitBreaker,
  type PoolActivationParameters,
} from "../generated";
import {
  PoolExtension,
  type ActionGroup,
  type DecodedLimitOrderData,
  type DecodedObservation,
  type DecodedPoolExtensions,
  type DecodedPoolRewardInfo,
  type DecodedPosition,
  type DecodedPositionWithReward,
  type DecodedTick,
  type DecodedTickWithReward,
} from "../types";
import {
  LIMIT_ORDER_DATA_LAYOUT,
  OBSERVATION_LAYOUT,
  POOL_ACTIVATION_LAYOUT,
  POOL_REWARD_LAYOUT,
  POSITION_LAYOUT,
  POSITION_WITH_REWARD_LAYOUT,
  TICK_LAYOUT,
  TICK_WITH_REWARD_LAYOUT,
} from "./layouts";
import { isIntegerIn } from "./validation";

const POOL_HEADER_SIZE = getPoolSize();
const POSITION_ARRAY_HEADER_SIZE = getPositionArraySize();
const TICK_ARRAY_HEADER_SIZE = getTickArraySize();
const LIMIT_ORDER_HEADER_SIZE = getLimitOrderSize();
const ORACLE_HEADER_SIZE = getOracleSize();

export function assertAccountDiscriminator(
  data: ReadonlyUint8Array,
  discriminator: ReadonlyUint8Array,
  accountName: string,
): void {
  if (!containsBytes(data, discriminator, 0)) {
    throw new Error(`Account data is not a ${accountName} account`);
  }
}

function decodeSeq<T>(
  layout: FixedSizeDecoder<T>,
  data: ReadonlyUint8Array,
  // Includes the 8-byte account discriminator.
  offset: number,
  discriminator: ReadonlyUint8Array,
  accountName: string,
): T[] {
  assertAccountDiscriminator(data, discriminator, accountName);
  if (data.length < offset) {
    throw new Error(`Account data shorter than ${accountName} header size`);
  }
  if ((data.length - offset) % layout.fixedSize !== 0) {
    throw new Error(
      `Account data length does not align to ${accountName} element size`,
    );
  }
  const count = (data.length - offset) / layout.fixedSize;
  return Array.from({ length: count }, (_, i) =>
    layout.decode(data, offset + i * layout.fixedSize),
  );
}

export function isSupportExtension(
  extensions: number,
  extension: PoolExtension,
): boolean {
  return (extensions & (1 << extension)) !== 0;
}

/**
 * The program's circuit breaker check for one group of user instructions.
 * Pass `null` while the pool authority holds no circuit breaker: every action
 * is enabled until an operator initializes it.
 */
export function isActionEnabled(
  circuitBreaker: CircuitBreaker | null,
  action: ActionGroup,
): boolean {
  return (
    circuitBreaker === null ||
    ((circuitBreaker.disabledActions >> BigInt(action)) & 1n) !== 1n
  );
}

export function encodePoolExtensions(extensions: PoolExtension[]): number {
  for (const extension of extensions) {
    if (!isIntegerIn(extension, 0, POOL_EXTENSION_VARIANT_COUNT - 1)) {
      throw PoolError.invalidParameters(
        "extensions must be PoolExtension variants",
      );
    }
  }
  return extensions.reduce((acc, extension) => acc | (1 << extension), 0);
}

export function decodePoolExtensionsFromData(
  data: ReadonlyUint8Array,
): DecodedPoolExtensions {
  if (data.length < POOL_HEADER_SIZE) {
    throw new Error("Account data shorter than Pool header size");
  }
  assertAccountDiscriminator(data, POOL_DISCRIMINATOR, "Pool");
  const { extensions } = getPoolDecoder().decode(data);

  let offset = POOL_HEADER_SIZE;
  let rewards: DecodedPoolRewardInfo[] | undefined;
  let activation: PoolActivationParameters | undefined;

  if (isSupportExtension(extensions, PoolExtension.LiquidityMining)) {
    if (data.length < offset + POOL_REWARD_LAYOUT.fixedSize) {
      throw new Error("Pool account missing liquidity mining extension data");
    }
    rewards = POOL_REWARD_LAYOUT.decode(data, offset).rewards;
    offset += POOL_REWARD_LAYOUT.fixedSize;
  }

  if (isSupportExtension(extensions, PoolExtension.ActivationAccess)) {
    if (data.length < offset + POOL_ACTIVATION_LAYOUT.fixedSize) {
      throw new Error("Pool account missing activation access extension data");
    }
    activation = POOL_ACTIVATION_LAYOUT.decode(data, offset);
  }

  return { extensions, rewards, activation };
}

export function decodePositionsFromData(
  data: ReadonlyUint8Array,
  withReward: boolean,
): DecodedPosition[] | DecodedPositionWithReward[] {
  if (withReward) {
    return decodeSeq<DecodedPositionWithReward>(
      POSITION_WITH_REWARD_LAYOUT,
      data,
      POSITION_ARRAY_HEADER_SIZE,
      POSITION_ARRAY_DISCRIMINATOR,
      "PositionArray",
    );
  }
  return decodeSeq<DecodedPosition>(
    POSITION_LAYOUT,
    data,
    POSITION_ARRAY_HEADER_SIZE,
    POSITION_ARRAY_DISCRIMINATOR,
    "PositionArray",
  );
}

export function decodeTicksFromData(
  data: ReadonlyUint8Array,
  withReward: boolean,
): DecodedTick[] | DecodedTickWithReward[] {
  if (withReward) {
    return decodeSeq<DecodedTickWithReward>(
      TICK_WITH_REWARD_LAYOUT,
      data,
      TICK_ARRAY_HEADER_SIZE,
      TICK_ARRAY_DISCRIMINATOR,
      "TickArray",
    );
  }
  return decodeSeq<DecodedTick>(
    TICK_LAYOUT,
    data,
    TICK_ARRAY_HEADER_SIZE,
    TICK_ARRAY_DISCRIMINATOR,
    "TickArray",
  );
}

export function decodeLimitOrderDataFromData(
  data: ReadonlyUint8Array,
): DecodedLimitOrderData[] {
  return decodeSeq<DecodedLimitOrderData>(
    LIMIT_ORDER_DATA_LAYOUT,
    data,
    LIMIT_ORDER_HEADER_SIZE,
    LIMIT_ORDER_DISCRIMINATOR,
    "LimitOrder",
  );
}

export function decodeObservationsFromData(
  data: ReadonlyUint8Array,
): DecodedObservation[] {
  return decodeSeq<DecodedObservation>(
    OBSERVATION_LAYOUT,
    data,
    ORACLE_HEADER_SIZE,
    ORACLE_DISCRIMINATOR,
    "Oracle",
  );
}
