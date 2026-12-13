import { address, type Address } from "@solana/kit";
import AccessRegistryIDL from "../idl/access-registry/access_registry.json";
import DlmmProIDL from "../idl/dlmm-pro/dlmm_pro.json";

function idlConstant(name: string): string {
  const constant = DlmmProIDL.constants.find((c) => c.name === name);
  if (!constant) {
    throw new Error(`IDL constant not found: ${name}`);
  }
  return constant.value;
}

export const ACCESS_REGISTRY_PROGRAM_ADDRESS = address(
  AccessRegistryIDL.address,
);
/** The all-zero address, which the program stores for a key that is not set. */
export const DEFAULT_ADDRESS = address("11111111111111111111111111111111");
export const NATIVE_MINT = address(
  "So11111111111111111111111111111111111111112",
);
const USDC_MINT = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
export const WHITELISTED_QUOTE_MINTS: readonly Address[] = [
  NATIVE_MINT,
  USDC_MINT,
];

export const OPERATOR_PREFIX = "operator";
export const STATIC_CONFIG_PREFIX = "s_config";
export const DYNAMIC_CONFIG_PREFIX = "d_config";
export const POOL_PREFIX = "pool";
export const LAUNCH_POOL_PREFIX = "l_pool";
export const POOL_AUTHORITY_PREFIX = "pool_auth";
export const RESERVE_PREFIX = "reserve";
export const TICK_ARRAY_BITMAP_EXTENSION_PREFIX = "bitmap";
export const ORACLE_PREFIX = "oracle";
export const TICK_ARRAY_PREFIX = "tick_array";
export const POSITION_PREFIX = "position";
export const LIMIT_ORDER_PREFIX = "limit_order";
export const REWARD_VAULT_PREFIX = "reward";
export const EVENT_AUTHORITY_PREFIX = "__event_authority";

// Seed under ACCESS_REGISTRY_PROGRAM_ADDRESS, not the dlmm-pro program.
export const TOKEN_BADGE_PREFIX = "token_badge";

export const BITMAP_SIZE = Number(idlConstant("BITMAP_SIZE"));
export const MAX_TICKS_PER_ARRAY = Number(
  idlConstant("MAX_TICKS_PER_ARRAY_U64"),
);
export const NUM_REWARDS = Number(idlConstant("NUM_REWARDS_U64"));
/** The only reward slot the pool creator may initialize and re-assign; the rest are operator-managed. */
export const CREATOR_REWARD_INDEX = 0;
export const MAX_TICK_SPACING = Number(idlConstant("MAX_TICK_SPACING"));
export const MAX_BASIS_POINT = Number(idlConstant("MAX_BASIS_POINT"));
export const FEE_DENOMINATOR = BigInt(idlConstant("FEE_DENOMINATOR"));
export const HOST_FEE_BPS = Number(idlConstant("HOST_FEE_BPS"));
export const MM_PROTOCOL_FEE_BPS = Number(idlConstant("MM_PROTOCOL_FEE_BPS"));
export const MAX_PARTNER_FEE_BPS = Number(idlConstant("MAX_PARTNER_FEE_BPS"));
export const MM_LAUNCH_POOL_PROTOCOL_FEE_BPS = Number(
  idlConstant("MM_LAUNCH_POOL_PROTOCOL_FEE_BPS"),
);
export const LIMIT_ORDER_PROTOCOL_FEE_BPS = Number(
  idlConstant("LIMIT_ORDER_PROTOCOL_FEE_BPS"),
);
export const LIMIT_ORDER_REFERRAL_FEE_BPS = Number(
  idlConstant("LIMIT_ORDER_REFERRAL_FEE_BPS"),
);
export const LIMIT_ORDER_MAX_TICK = Number(
  idlConstant("LIMIT_ORDER_MAX_TICK_U64"),
);
export const MAX_FEE_NUMERATOR = BigInt(idlConstant("MAX_FEE_NUMERATOR"));
export const MIN_FEE_NUMERATOR = BigInt(idlConstant("MIN_FEE_NUMERATOR"));
export const MIN_REWARD_DURATION = BigInt(idlConstant("MIN_REWARD_DURATION"));
export const MAX_REWARD_DURATION = BigInt(idlConstant("MAX_REWARD_DURATION"));
export const MAX_REWARD_START_DELAY = BigInt(
  idlConstant("MAX_REWARD_START_DELAY"),
);
export const POSITION_MAX_RANGE = Number(idlConstant("POSITION_MAX_RANGE_U64"));
export const MIN_SQRT_PRICE = BigInt(idlConstant("MIN_SQRT_PRICE"));
export const MAX_SQRT_PRICE = BigInt(idlConstant("MAX_SQRT_PRICE"));
export const MAX_LIQUIDITY_WEIGHT = 255;

export const NUMBER_OF_ACTIVATION_MODES = 2;
export const POOL_EXTENSION_VARIANT_COUNT = 2;
export const MS_PER_SLOT = 200;
export const MAX_TIME_BUFFER = 2_592_000;
export const MAX_SLOT_BUFFER = (MAX_TIME_BUFFER * 1000) / MS_PER_SLOT;
export const MAX_TICK_ID = 443636;
export const MIN_TICK_ID = -443636;
export const MAX_OBSERVATION_LENGTH = 500;
export const MAX_REFERENCE_AGE = 3600n;
export const MAX_VESTING_DURATION = 86400n * 365n * 10n;
export const MAX_VESTING_DURATION_SLOT =
  (MAX_VESTING_DURATION * 1000n) / BigInt(MS_PER_SLOT);

export const Q64 = 1n << 64n;
export const SCALE_OFFSET = 64;
export const MAX_EXPONENTIAL = 0x80000;
