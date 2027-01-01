// Writes quotes.json: swap quotes, tick array walks, fee rates and tick math of
// the TypeScript SDK, which the Go tests compare with.
//
//   pnpm exec tsx go/dlmmpro/testdata/quotes.ts
import { writeFileSync } from "node:fs";
import { getAddressDecoder, type Address } from "@solana/kit";
import {
  extension,
  getMintDecoder,
  getMintEncoder,
} from "@solana-program/token-2022";
import {
  BaseFeeMode,
  encodeFixedBaseFeeData,
  encodeMarketCapSchedulerBaseFeeData,
  encodeTimeSchedulerBaseFeeData,
  getSqrtPriceFromTickId,
  PoolError,
  PoolErrorCode,
  quoteExactIn,
  quotePartialFill,
  tickArraysForSwap,
  tickIdFromSqrtPrice,
} from "../../../src";
import { encodeTimeBasedActivationData } from "../../../src/activation";
import {
  alignTickDown,
  isUsableTickId,
  tickIndexFromId,
} from "../../../src/helpers/tick_array";
import {
  getPoolDecoder,
  getPoolEncoder,
  getTickArrayBitmapExtensionDecoder,
  getTickArrayBitmapExtensionEncoder,
  getTickArrayEncoder,
} from "../../../src/generated";
import {
  POOL_ACTIVATION_LAYOUT,
  POOL_REWARD_LAYOUT,
  TICK_LAYOUT,
  TICK_WITH_REWARD_LAYOUT,
} from "../../../src/helpers/layouts";
import { deriveTickArray } from "../../../src/helpers/pda";
import {
  getTotalTradingFeeNumerator,
  isDynamicFeeEnabled,
  updateReferences,
  updateVolatilityAccumulator,
} from "../../../src/math";

// mulberry32
let state = 20270101;
function random(): number {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const int = (min: number, max: number) =>
  min + Math.floor(random() * (max - min + 1));
const chance = (p: number) => random() < p;
const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)];
/** A value of up to `digits` decimal digits, spread over the magnitudes. */
const magnitude = (digits: number) =>
  BigInt(Math.floor(10 ** (random() * digits)));

const bytes = (length: number) =>
  Uint8Array.from({ length }, () => int(0, 255));
const address = () => getAddressDecoder().decode(bytes(32));
const base64 = (data: ArrayLike<number>) =>
  Buffer.from(Uint8Array.from(data)).toString("base64");
const NO_ADDRESS = "11111111111111111111111111111111" as Address;

const MIN_TICK = -443636;
const MAX_TICK = 443636;
const MIN_SQRT = getSqrtPriceFromTickId(MIN_TICK);
const MAX_SQRT = getSqrtPriceFromTickId(MAX_TICK);

const ERRORS: Partial<Record<PoolErrorCode, string>> = {
  [PoolErrorCode.MathOverflow]: "overflow",
  [PoolErrorCode.TypeCastFailed]: "overflow",
  [PoolErrorCode.LiquidityIsZero]: "liquidity",
  [PoolErrorCode.InvalidActivationAccess]: "disabled",
  [PoolErrorCode.NothingFilled]: "nothing",
};

function errorKind(error: unknown): string {
  if (!(error instanceof PoolError)) {
    throw error;
  }
  return ERRORS[error.code] ?? "parameter";
}

/** Drops zero values: the Go side starts from them. */
const compact = (value: object) =>
  Object.fromEntries(
    Object.entries(value)
      .map(([key, v]) => [key, typeof v === "bigint" ? v.toString() : v])
      .filter(([, v]) => v !== "0" && v !== 0 && v !== false && v !== null),
  );

type Fee = { mode: BaseFeeMode; data: Uint8Array };

function baseFee(mode: BaseFeeMode, cliff?: number): Fee {
  const cliffFeeNumerator = BigInt(
    cliff ?? pick([100_000, 2_500_000, 10_000_000, int(100_000, 990_000_000)]),
  );
  const numberOfPeriod = int(1, 200);
  const linear =
    mode === BaseFeeMode.TimeSchedulerLinear ||
    mode === BaseFeeMode.MarketCapSchedulerLinear;
  const reductionFactor = linear
    ? cliffFeeNumerator / BigInt(numberOfPeriod * int(1, 3))
    : BigInt(int(1, 300));
  let data: Uint8Array;
  if (mode === BaseFeeMode.Fixed) {
    data = encodeFixedBaseFeeData(cliffFeeNumerator);
  } else if (mode <= BaseFeeMode.TimeSchedulerExponential) {
    data = encodeTimeSchedulerBaseFeeData({
      cliffFeeNumerator,
      reductionFactor,
      periodFrequency: int(1, 1000),
      numberOfPeriod,
    });
  } else {
    data = encodeMarketCapSchedulerBaseFeeData({
      cliffFeeNumerator,
      reductionFactor,
      sqrtPriceStepBps: int(1, 400),
      schedulerExpirationDuration: int(1, 200_000),
      numberOfPeriod,
    });
  }
  return { mode, data };
}

const NOW = { slot: 300_000_000n, timestamp: 1_800_000_000n, epoch: 700n };

function dynamicFee(enabled: boolean) {
  const filterPeriod = int(0, 60);
  return {
    maxVolatilityAccumulator: pick([int(1, 100_000), int(1, 20_000_000)]),
    variableFeeControl: pick([int(1, 10_000), int(1, 16_000_000)]),
    filterPeriod,
    decayPeriod: filterPeriod + int(1, 600),
    reductionFactor: int(0, 10_000),
    minDeltaTickForSignificantSwap: int(0, 100),
    initialized: enabled ? 1 : 0,
    padding0: new Uint8Array(15),
  };
}

function variableFee(
  sqrtPrice: bigint,
  { filterPeriod, decayPeriod }: ReturnType<typeof dynamicFee>,
) {
  // Ages on and next to the ends of the periods, and anywhere between.
  const ago = () =>
    NOW.timestamp -
    BigInt(
      pick([
        0,
        int(0, 700),
        int(0, 700),
        Math.max(filterPeriod - 1, 0),
        filterPeriod,
        decayPeriod - 1,
        decayPeriod,
        3600,
        3601,
        100_000,
      ]),
    );
  const moved = (sqrtPrice * BigInt(int(9_900, 10_100))) / 10_000n;
  return {
    sqrtPriceReference: moved,
    lastSignificantSwapTimestamp: ago(),
    lastReferenceTimestamp: ago(),
    volatilityAccumulator: int(0, 2_000_000),
    volatilityReference: int(0, 1_000_000),
    padding0: 0n,
  };
}

type Options = {
  name: string;
  spacing?: number;
  /** The current tick. */
  center?: number;
  /** Tick arrays with ticks, relative to the one of the current tick. */
  offsets?: number[];
  price?: "inside" | "on" | "cameDown";
  collectFeeMode?: number;
  mode?: BaseFeeMode;
  dynamic?: boolean;
  /** Limit orders on some ticks, on all of them, or large ones on all. */
  orders?: boolean | "all" | "large";
  gaps?: boolean;
  rewards?: boolean;
  activation?: "open" | "time" | "early" | "earlyCurve" | "unknown";
  launch?: boolean;
  partner?: boolean;
  feeX?: [number, bigint];
  feeY?: [number, bigint];
  status?: number;
  /** The fee numerator at the start of the base fee. */
  cliff?: number;
  /** Multiplies every amount of liquidity. */
  depth?: bigint;
  activationType?: number;
  extensionFlag?: boolean;
};

type Tick = {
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
  rewardGrowthsOutside: bigint[];
};

const emptyTick = (tickId: number): Tick => ({
  sqrtPrice: getSqrtPriceFromTickId(tickId),
  liquidityNet: 0n,
  liquidityGross: 0n,
  feeGrowthOutsideX: 0n,
  feeGrowthOutsideY: 0n,
  refCount: 0n,
  tickId,
  limitOrderAskSide: 0,
  openOrderAmount: 0n,
  totalProcessingOrderAmount: 0n,
  processedOrderRemainingAmount: 0n,
  orderAge: 0n,
  fulfilledOrderAmountX: 0n,
  fulfilledOrderAmountY: 0n,
  limitOrderFeeAskSide: 0n,
  limitOrderFeeBidSide: 0n,
  rewardGrowthsOutside: [0n, 0n],
});

const EXTENSION_ROWS = 6;

function bitmaps(indexes: number[]) {
  const inner = Array<bigint>(16).fill(0n);
  const positive = Array.from({ length: EXTENSION_ROWS }, () =>
    Array<bigint>(8).fill(0n),
  );
  const negative = positive.map((row) => [...row]);
  for (const index of indexes) {
    if (index >= -512 && index < 512) {
      const bit = index + 512;
      inner[bit >> 6] |= 1n << BigInt(bit % 64);
      continue;
    }
    const offset = (index < 0 ? -index - 1 : index) - 512;
    const row = (index < 0 ? negative : positive)[Math.floor(offset / 512)];
    row[(offset % 512) >> 6] |= 1n << BigInt(offset % 64);
  }
  return { inner, positive, negative };
}

function mint(fee: [number, bigint] | undefined) {
  const transferFee = (
    basisPoints: number,
    maximumFee: bigint,
    epoch = 0n,
  ) => ({
    epoch,
    maximumFee,
    transferFeeBasisPoints: basisPoints,
  });
  // The older fee applies until the epoch of the newer one.
  const later = chance(0.5);
  const data = getMintEncoder().encode({
    mintAuthority: null,
    supply: 0n,
    decimals: 6,
    isInitialized: true,
    freezeAuthority: null,
    extensions: fee
      ? [
          extension("TransferFeeConfig", {
            transferFeeConfigAuthority: NO_ADDRESS,
            withdrawWithheldAuthority: NO_ADDRESS,
            withheldAmount: 0n,
            olderTransferFee: later
              ? transferFee(...fee)
              : transferFee(1, 1_000n),
            newerTransferFee: later
              ? transferFee(9_000, 1_000_000n, NOW.epoch + 1n)
              : transferFee(...fee, NOW.epoch),
          }),
        ]
      : null,
  });
  return data;
}

function clockData() {
  const data = Buffer.alloc(40);
  data.writeBigUInt64LE(NOW.slot, 0);
  data.writeBigUInt64LE(NOW.epoch, 16);
  data.writeBigInt64LE(NOW.timestamp, 32);
  return data;
}

function activationParameters(kind: NonNullable<Options["activation"]>) {
  const time = (swapPoint: bigint) => ({
    activationMode: 2,
    data: encodeTimeBasedActivationData({
      swapPoint,
      addLiquidityPoint: 0n,
      removeLiquidityPoint: 0n,
    }),
  });
  const open = { activationMode: 0, data: new Uint8Array(15) };
  const curve = { activationMode: 1, data: new Uint8Array(15) };
  const infos = {
    open: [open, open],
    time: [open, time(NOW.timestamp)],
    early: [open, time(NOW.timestamp + 1n)],
    earlyCurve: [curve, time(NOW.timestamp + 1_000_000n)],
    unknown: [open, { activationMode: 3, data: new Uint8Array(15) }],
  }[kind];
  return {
    whitelistedSwap: address(),
    whitelistedAddLiquidity: NO_ADDRESS,
    whitelistedRemoveLiquidity: NO_ADDRESS,
    activations: infos,
  };
}

async function market(options: Options) {
  const spacing = options.spacing ?? pick([1, 10, 64]);
  const span = 128 * spacing;
  const center = options.center ?? int(-3000, 3000);
  const clamp = (tick: number) =>
    Math.max(
      Math.ceil(MIN_TICK / spacing) * spacing,
      Math.min(Math.floor(MAX_TICK / spacing) * spacing, tick),
    );
  const aligned = clamp(alignTickDown(center, spacing));
  const here = tickIndexFromId(center, spacing);

  const ids = new Set<number>();
  for (const offset of options.offsets ?? [-2, 0, 1]) {
    const start = (here + offset) * span;
    for (let i = int(1, 2); i > 0; i--) {
      ids.add(clamp(start + int(0, 127) * spacing));
    }
  }
  if ((options.offsets ?? [0]).includes(0)) {
    for (const step of [-7, -1, 0, 1, 6]) {
      ids.add(clamp(aligned + step * spacing));
    }
  }
  const ticks = new Map(
    [...ids].sort((a, b) => a - b).map((id) => [id, emptyTick(id)]),
  );
  const sorted = [...ticks.values()];

  const addLiquidity = (lower: Tick, upper: Tick, liquidity: bigint) => {
    lower.liquidityNet += liquidity;
    upper.liquidityNet -= liquidity;
    lower.liquidityGross += liquidity;
    upper.liquidityGross += liquidity;
  };
  const amount = () =>
    BigInt(int(1, 1000)) * 10n ** BigInt(int(7, 11)) * (options.depth ?? 1n);
  for (let i = 0; i + 1 < sorted.length; i++) {
    if (!options.gaps || chance(0.35)) {
      addLiquidity(sorted[i], sorted[i + 1], amount());
    }
  }
  for (let i = int(0, 2); i > 0 && sorted.length > 1; i--) {
    const a = int(0, sorted.length - 2);
    addLiquidity(sorted[a], sorted[int(a + 1, sorted.length - 1)], amount());
  }
  if (options.orders) {
    for (const tick of sorted) {
      if (options.orders === true && !chance(0.65)) {
        continue;
      }
      // Bids below the price and asks above it can be filled.
      const isAsk =
        tick.tickId > center !== (options.orders === true && chance(0.15));
      tick.limitOrderAskSide = isAsk ? 1 : 0;
      const size = () =>
        options.orders === "large"
          ? 10n ** 13n + magnitude(13)
          : magnitude(chance(0.2) ? 3 : 11);
      tick.openOrderAmount =
        options.orders !== true || chance(0.8) ? size() : 0n;
      tick.processedOrderRemainingAmount = chance(0.45) ? size() : 0n;
    }
  }

  const low = getSqrtPriceFromTickId(center);
  const high =
    center < MAX_TICK ? getSqrtPriceFromTickId(center + 1) : low + 1n;
  const price = options.price ?? "inside";
  let sqrtPrice = low + ((high - low) * BigInt(int(1, 999))) / 1000n;
  if (price === "on") {
    sqrtPrice = low;
  } else if (price === "cameDown") {
    sqrtPrice = high;
  }
  const liquidity = sorted
    .filter((tick) => tick.tickId <= center)
    .reduce((sum, tick) => sum + tick.liquidityNet, 0n);

  const indexes = [
    ...new Set(
      sorted
        .filter(
          (tick) =>
            tick.liquidityGross > 0n ||
            tick.openOrderAmount > 0n ||
            tick.processedOrderRemainingAmount > 0n,
        )
        .map((tick) => tickIndexFromId(tick.tickId, spacing)),
    ),
  ];
  const { inner, positive, negative } = bitmaps(indexes);
  const flag =
    options.extensionFlag ??
    indexes.some((index) => index < -512 || index >= 512);

  const poolAddress = address();
  const tokenXFlag = options.feeX || chance(0.2) ? 1 : 0;
  const tokenYFlag = options.feeY || chance(0.2) ? 1 : 0;
  const mode = options.mode ?? BaseFeeMode.Fixed;
  const fee = baseFee(mode, options.cliff);
  const initSqrtPrice = (sqrtPrice * BigInt(int(5_000, 11_000))) / 10_000n;
  const activation = options.activation
    ? activationParameters(options.activation)
    : null;
  const extensions = (options.rewards ? 1 : 0) | (activation ? 2 : 0);

  const dynamic = dynamicFee(options.dynamic ?? false);
  const head = getPoolEncoder().encode({
    tokenXMint: address(),
    tokenYMint: address(),
    reserveX: address(),
    reserveY: address(),
    creator: address(),
    feeConfig: {
      baseFee: { baseFeeMode: fee.mode, data: fee.data },
      dynamicFee: dynamic,
    },
    variableFee: variableFee(sqrtPrice, dynamic),
    poolPartner: {
      partner: options.partner ? address() : NO_ADDRESS,
      pendingFeeX: 0n,
      pendingFeeY: 0n,
    },
    liquidity,
    initSqrtPrice,
    sqrtPrice,
    feeGrowthGlobalX: 0n,
    feeGrowthGlobalY: 0n,
    tickArrayBitmap: inner,
    activationPoint:
      (options.activationType === 0 ? NOW.slot : NOW.timestamp) -
      BigInt(pick([-100, 0, int(1, 100), int(100, 150_000)])),
    protocolFeeX: 0n,
    protocolFeeY: 0n,
    tickCurrentId: center,
    tickSpacing: spacing,
    poolStatus: options.status ?? 0,
    partnerFeeBps: options.partner ? int(0, 10_000) : 0,
    poolType: options.launch ? 2 : int(0, 1),
    tokenXFlag,
    tokenYFlag,
    activationType: options.activationType ?? 1,
    collectFeeMode: options.collectFeeMode ?? 0,
    extensions,
    isBitmapExtensionInitialized: flag ? 1 : 0,
    padding0: new Uint8Array(7),
    padding1: new Uint8Array(32),
    padding2: new Uint8Array(32),
  });
  const poolBytes = [...head];
  if (options.rewards) {
    const reward = {
      mint: NO_ADDRESS,
      vault: NO_ADDRESS,
      authority: NO_ADDRESS,
      emissionPerSecond: 0n,
      openTime: 0n,
      endTime: 0n,
      lastUpdateTime: 0n,
      cumulativeSecondsWithEmptyLiquidityReward: 0n,
      rewardGrowthGlobal: 0n,
      rewardTokenFlag: 0,
    };
    poolBytes.push(
      ...POOL_REWARD_LAYOUT.encode({ rewards: [reward, reward] } as never),
    );
  }
  if (activation) {
    poolBytes.push(...POOL_ACTIVATION_LAYOUT.encode(activation));
  }
  const pool = getPoolDecoder().decode(head);

  const extensionBytes = flag
    ? getTickArrayBitmapExtensionEncoder().encode({
        pool: poolAddress,
        positiveBitmap: positive,
        negativeBitmap: negative,
      })
    : null;
  const extensionState = extensionBytes
    ? getTickArrayBitmapExtensionDecoder().decode(extensionBytes)
    : null;

  const layout = options.rewards ? TICK_WITH_REWARD_LAYOUT : TICK_LAYOUT;
  const arrays = new Map<
    Address,
    { tickIndex: number; ticks: Tick[]; data: string }
  >();
  for (const tickIndex of indexes) {
    const own = sorted.filter(
      (tick) => tickIndexFromId(tick.tickId, spacing) === tickIndex,
    );
    const items = own.map((tick) => layout.encode(tick as never));
    arrays.set(await deriveTickArray(poolAddress, tickIndex), {
      tickIndex,
      ticks: items.map((item) => layout.decode(item) as Tick),
      data: base64([
        ...getTickArrayEncoder().encode({
          pool: poolAddress,
          tickIndex,
          padding0: new Uint8Array(20),
        }),
        ...items.flatMap((item) => [...item]),
      ]),
    });
  }

  const mintX = mint(options.feeX);
  const mintY = mint(options.feeY);
  const account = (mintAddress: Address, data: ArrayLike<number>) => ({
    address: mintAddress,
    data: getMintDecoder().decode(Uint8Array.from(data)),
  });

  return {
    options,
    spacing,
    center,
    poolAddress,
    pool,
    activation,
    extensionState,
    arrays,
    ticks: sorted,
    inputX: account(pool.tokenXMint, mintX) as never,
    inputY: account(pool.tokenYMint, mintY) as never,
    json: {
      name: options.name,
      address: poolAddress,
      pool: base64(poolBytes),
      extension: extensionBytes ? base64(extensionBytes) : undefined,
      mintX: base64(mintX),
      mintY: base64(mintY),
      arrays: Object.fromEntries(
        [...arrays.values()].map((array) => [array.tickIndex, array.data]),
      ),
    },
  };
}

type Market = Awaited<ReturnType<typeof market>>;

type Case = {
  swapForY: boolean;
  amount: bigint;
  partial?: boolean;
  limit?: number | null;
  /** The limit the accounts are read for, by default `limit`. */
  fetchLimit?: number | null;
  maxTickArrays?: number;
  referral?: boolean;
  whitelisted?: boolean;
  slippage?: number;
};

async function quote(m: Market, c: Case) {
  const slippage = c.slippage ?? pick([0, 50, 100, int(0, 10_000)]);
  const partial = c.partial ?? false;
  const limit = c.limit ?? null;
  const fetchLimit = c.fetchLimit === undefined ? limit : c.fetchLimit;
  const maxTickArrays = c.maxTickArrays ?? 0;
  const swapper =
    c.whitelisted && m.activation ? m.activation.whitelistedSwap : null;

  let want: Record<string, unknown>;
  try {
    const selection = await tickArraysForSwap({
      pool: m.poolAddress,
      poolState: m.pool,
      extensionState: m.extensionState,
      swapForY: c.swapForY,
      tickIdLimit: fetchLimit,
      maxTickArrays: maxTickArrays || 3,
    });
    const params = {
      poolAddress: m.poolAddress,
      pool: m.pool,
      poolActivation: m.activation,
      tickArrays: selection.tickArrays.map((key) => {
        const array = m.arrays.get(key)!;
        return {
          pool: m.poolAddress,
          tickIndex: array.tickIndex,
          ticks: array.ticks,
        };
      }),
      bitmapExtension: m.extensionState
        ? { ...m.extensionState, pool: m.poolAddress }
        : null,
      inputAmount: c.amount,
      swapForY: c.swapForY,
      hasReferral: c.referral ?? false,
      swapper,
      currentSlot: NOW.slot,
      currentTimestamp: NOW.timestamp,
      epoch: NOW.epoch,
      inputMint: c.swapForY ? m.inputX : m.inputY,
      outputMint: c.swapForY ? m.inputY : m.inputX,
    };
    const result = partial
      ? quotePartialFill({ ...params, tickIdLimit: limit })
      : quoteExactIn(params);
    if (!partial && result.amountLeft !== 0n) {
      want = { error: "liquidity" };
    } else {
      want = compact({
        in: "amountIn" in result ? result.amountIn : c.amount,
        out: result.transferFeeExcludedOutAmount,
        min:
          (result.transferFeeExcludedOutAmount * BigInt(10_000 - slippage)) /
          10_000n,
        left: result.amountLeft,
        feeIn: result.transferFeeIn,
        feeOut: result.transferFeeOut,
        lp: result.mmFee,
        order: result.limitOrderFee,
        protocol: result.protocolFee,
        referral: result.hostFee,
        partner: result.partnerFee,
        inX: result.feesOnTokenX,
        sqrtPrice: result.nextSqrtPrice,
        tickId: result.nextTickId,
        liquidity: result.nextLiquidity,
        arrays: result.consumedTickArrayIndexes.length
          ? result.consumedTickArrayIndexes
          : null,
      });
    }
  } catch (error) {
    want = { error: errorKind(error) };
  }
  return {
    ...compact({
      swapForY: c.swapForY,
      partial,
      referral: c.referral ?? false,
      whitelisted: c.whitelisted ?? false,
      slippage,
      maxTickArrays,
    }),
    amount: c.amount.toString(),
    limit: limit ?? undefined,
    fetchLimit: fetchLimit ?? undefined,
    want,
  };
}

/** Tick ids around what a partial fill of the market can reach. */
function limits(m: Market, swapForY: boolean): number[] {
  const step = swapForY ? -1 : 1;
  const bounded = (tick: number) =>
    Math.max(MIN_TICK, Math.min(MAX_TICK, tick));
  const ahead = m.ticks.filter((tick) =>
    swapForY ? tick.tickId <= m.center : tick.tickId > m.center,
  );
  const ordered = swapForY ? ahead.reverse() : ahead;
  const near = ordered.slice(0, 4).flatMap((tick) => {
    return [tick.tickId - step, tick.tickId, tick.tickId + step];
  });
  const last = ordered[ordered.length - 1]?.tickId ?? m.center;
  return [
    m.center - step,
    m.center,
    m.center + step,
    ...(near.length ? [pick(near), pick(near), pick(near)] : []),
    last + step * int(1, 50),
    last + step * 128 * m.spacing * int(1, 3),
    swapForY ? MIN_TICK : MAX_TICK,
  ].map(bounded);
}

async function cases(m: Market, thorough: boolean) {
  const out = [];
  for (const swapForY of [true, false]) {
    const common = () => ({
      swapForY,
      referral: chance(0.5),
      maxTickArrays: pick([0, 0, 1, 2, 5, 10]),
    });
    const amount = () => pick([magnitude(9), magnitude(12), magnitude(15)]);
    const exact = [1n, magnitude(12)];
    for (const a of thorough ? [...exact, magnitude(8), 10n ** 18n] : exact) {
      out.push(await quote(m, { ...common(), amount: a }));
    }
    out.push(await quote(m, { ...common(), partial: true, amount: amount() }));
    out.push(
      await quote(m, {
        ...common(),
        partial: true,
        amount: 10n ** 18n,
        maxTickArrays: 10,
      }),
    );
    const all = limits(m, swapForY);
    const count = thorough ? 3 : 1;
    const chosen = Array.from({ length: count }, () => pick(all));
    for (const limit of [...chosen, all[all.length - 1]]) {
      out.push(
        await quote(m, {
          ...common(),
          partial: true,
          amount: pick([amount(), 10n ** 18n, 1n]),
          limit,
          fetchLimit: chance(0.25) ? null : limit,
        }),
      );
    }
  }
  return out;
}

const MODES = [
  BaseFeeMode.Fixed,
  BaseFeeMode.TimeSchedulerLinear,
  BaseFeeMode.TimeSchedulerExponential,
  BaseFeeMode.MarketCapSchedulerLinear,
  BaseFeeMode.MarketCapSchedulerExponential,
];
const MAX = (1n << 64n) - 1n;
/** Ticks near the ends of the pool's own bitmap, at tick spacing 1. */
const EDGE = 512 * 128;

const scenarios: [Options, boolean][] = [
  [{ name: "plain" }, true],
  [{ name: "only y", collectFeeMode: 1, price: "on" }, true],
  [{ name: "came down", price: "cameDown", dynamic: true }, false],
  ...MODES.map((mode): [Options, boolean] => [
    {
      name: `base fee ${mode}`,
      mode,
      collectFeeMode: mode % 2,
      dynamic: mode % 2 === 1,
      orders: mode % 2 === 0,
      activationType: mode % 2,
    },
    false,
  ]),
  [{ name: "limit orders", orders: true, spacing: 10 }, true],
  [{ name: "limit orders, only y", orders: true, collectFeeMode: 1 }, false],
  [{ name: "limit orders on the price", orders: true, price: "on" }, false],
  [{ name: "limit orders came down", orders: true, price: "cameDown" }, false],
  [{ name: "gaps", gaps: true, offsets: [-9, -4, -2, 0, 3, 7, 12] }, true],
  [
    {
      name: "gaps with orders",
      gaps: true,
      orders: true,
      dynamic: true,
      collectFeeMode: 1,
      offsets: [-6, -2, 2, 6],
    },
    false,
  ],
  [{ name: "only below", offsets: [-4, -2], orders: true }, false],
  [{ name: "only above", offsets: [2, 4], collectFeeMode: 1 }, false],
  [{ name: "no liquidity", offsets: [] }, false],
  [{ name: "rewards", rewards: true, orders: true }, false],
  [{ name: "launch pool", launch: true, orders: true, partner: true }, true],
  [{ name: "partner", partner: true, orders: true, collectFeeMode: 1 }, false],
  [{ name: "transfer fee x", feeX: [500, MAX], orders: true }, false],
  [{ name: "transfer fee y", feeY: [300, MAX], collectFeeMode: 1 }, false],
  [{ name: "transfer fees", feeX: [100, MAX], feeY: [250, MAX] }, false],
  [
    { name: "maximum transfer fee", feeX: [2_000, 1_000n], feeY: [50, 7n] },
    false,
  ],
  [
    { name: "whole transfer fee", feeX: [10_000, 5_000n], feeY: [10_000, MAX] },
    false,
  ],
  [
    {
      name: "bitmap extension above",
      spacing: 1,
      center: EDGE - 150,
      offsets: [-2, 0, 1, 2, 5, 600, 1100],
      orders: true,
    },
    true,
  ],
  [
    {
      name: "bitmap extension below",
      spacing: 1,
      center: -EDGE + 150,
      offsets: [-1100, -600, -5, -2, -1, 0, 2],
      collectFeeMode: 1,
    },
    true,
  ],
  [
    {
      name: "price in the extension above",
      spacing: 1,
      center: EDGE + 900,
      offsets: [-9, -7, -1, 0, 1, 520],
    },
    false,
  ],
  [
    {
      name: "price in the extension below",
      spacing: 1,
      center: -EDGE - 900,
      offsets: [-520, -1, 0, 1, 7, 9],
      orders: true,
    },
    false,
  ],
  [{ name: "empty bitmap extension", extensionFlag: true }, false],
  [
    {
      name: "widest spacing",
      spacing: 256,
      center: MAX_TICK - 40_000,
      offsets: [-1, 0, 1],
    },
    false,
  ],
  [
    {
      name: "lowest price",
      spacing: 64,
      center: MIN_TICK + 20_000,
      offsets: [-2, -1, 0, 1],
    },
    false,
  ],
  [{ name: "activation open", activation: "open", rewards: true }, false],
  [{ name: "activated now", activation: "time" }, false],
  [{ name: "before activation", activation: "early" }, false],
  [
    { name: "bonding curve before activation", activation: "earlyCurve" },
    false,
  ],
  [{ name: "unknown activation", activation: "unknown" }, false],
  [{ name: "swap disabled", status: 1 }, false],
  [{ name: "deposits disabled", status: 2 }, false],
];

const DUST: Options[] = [
  {
    name: "dust into orders",
    center: 30_000,
    offsets: [2, 4],
    orders: "all",
    collectFeeMode: 1,
    cliff: 100_000,
  },
  { name: "dust without liquidity", offsets: [], collectFeeMode: 1 },
  { name: "dust in a deep pool", price: "cameDown", depth: 10n ** 11n },
  {
    name: "dust on the next tick's price",
    price: "cameDown",
    collectFeeMode: 1,
    offsets: [-2, 3],
  },
];

/** Markets whose nearest orders are larger than what is swapped. */
const DEEP_ORDERS: Options[] = [
  { name: "inside large orders", orders: "large", center: 30_000 },
  { name: "inside large orders, only y", orders: "large", collectFeeMode: 1 },
];

function feeVectors() {
  return Array.from({ length: 72 }, (_, i) => {
    const mode = MODES[i % MODES.length];
    const fee = baseFee(mode);
    const dynamic = dynamicFee(i % 2 === 0);
    const initSqrtPrice = getSqrtPriceFromTickId(int(-100_000, 100_000));
    const sqrtPrice = (initSqrtPrice * BigInt(int(9_000, 30_000))) / 10_000n;
    const variable = variableFee(sqrtPrice, dynamic);
    // The oldest age that keeps the references, and one past it, after a
    // recent swap.
    if (i % 9 === 0) {
      variable.lastReferenceTimestamp = NOW.timestamp - BigInt(3600 + (i % 2));
      variable.lastSignificantSwapTimestamp = NOW.timestamp;
    }
    // On the ends of the filter and decay periods.
    if (i % 9 === 2 || i % 9 === 4) {
      const period = i % 9 === 2 ? dynamic.filterPeriod : dynamic.decayPeriod;
      variable.lastReferenceTimestamp = NOW.timestamp - BigInt(period);
      variable.lastSignificantSwapTimestamp = variable.lastReferenceTimestamp;
    }
    const activationType = int(0, 1);
    const now = activationType === 0 ? NOW.slot : NOW.timestamp;
    const activationPoint =
      now - BigInt(pick([-100, 0, int(1, 100), int(100, 300_000)]));
    const working = { ...variable };
    if (isDynamicFeeEnabled(dynamic)) {
      updateReferences(working, sqrtPrice, NOW.timestamp, dynamic);
      updateVolatilityAccumulator(working, sqrtPrice, dynamic);
    }
    let want: string | undefined;
    try {
      want = getTotalTradingFeeNumerator(
        { baseFee: { baseFeeMode: mode, data: fee.data }, dynamicFee: dynamic },
        working,
        now,
        activationPoint,
        initSqrtPrice,
        sqrtPrice,
      ).toString();
    } catch (error) {
      errorKind(error);
    }
    const { padding0, ...dynamicFields } = dynamic;
    return {
      mode,
      data: base64(fee.data),
      dynamic: dynamicFields,
      sqrtPriceReference: variable.sqrtPriceReference.toString(),
      lastSignificantSwap: variable.lastSignificantSwapTimestamp.toString(),
      lastReference: variable.lastReferenceTimestamp.toString(),
      volatilityAccumulator: variable.volatilityAccumulator,
      volatilityReference: variable.volatilityReference,
      initSqrtPrice: initSqrtPrice.toString(),
      sqrtPrice: sqrtPrice.toString(),
      activationType,
      activationPoint: activationPoint.toString(),
      want,
    };
  });
}

async function walkVectors() {
  const out = [];
  const edges = [
    -3467, -3466, -1025, -1024, -1023, -514, -513, -512, -511, -2, -1, 0, 1, 2,
    510, 511, 512, 513, 1023, 1024, 1025, 3465, 3466,
  ];
  const poolAddress = address();
  for (let i = 0; i < 180; i++) {
    const spacing = i % 4 === 0 ? pick([2, 64, 256]) : 1;
    const span = 128 * spacing;
    const maxIndex = tickIndexFromId(MAX_TICK, spacing);
    const index = () =>
      Math.max(
        -maxIndex - 1,
        Math.min(
          maxIndex,
          chance(0.6) ? pick(edges) : int(-maxIndex - 1, maxIndex),
        ),
      );
    const current = Math.max(
      MIN_TICK - 1,
      Math.min(MAX_TICK, index() * span + int(0, span - 1)),
    );
    const set = [...new Set(Array.from({ length: int(0, 12) }, index))];
    const { inner, positive, negative } = bitmaps(set);
    const flag = set.some((n) => n < -512 || n >= 512) ? 1 : +chance(0.3);
    // An extension bit of a pool without one is never read.
    const pool = {
      tickCurrentId: current,
      tickSpacing: spacing,
      tickArrayBitmap: inner,
      isBitmapExtensionInitialized: chance(0.07) ? 0 : flag,
    };
    const hasExtension = !chance(0.08);
    const swapForY = i % 2 === 0;
    const limit = chance(0.05) ? 0 : pick([1, 3, 100]);
    const tickIdLimit = chance(0.6)
      ? null
      : chance(0.05)
        ? MAX_TICK + 1
        : Math.max(
            MIN_TICK,
            Math.min(MAX_TICK, index() * span + int(0, span - 1)),
          );
    let want: number[] | undefined;
    let error: string | undefined;
    try {
      const { tickArrays } = await tickArraysForSwap({
        pool: poolAddress,
        poolState: pool,
        extensionState: hasExtension
          ? { positiveBitmap: positive, negativeBitmap: negative }
          : null,
        swapForY,
        tickIdLimit,
        maxTickArrays: limit,
      });
      const byAddress = new Map(
        await Promise.all(
          set.map(
            async (n) =>
              [await deriveTickArray(poolAddress, n), n] as [Address, number],
          ),
        ),
      );
      want = tickArrays.map((key) => byAddress.get(key)!);
    } catch (e) {
      error = errorKind(e);
    }
    out.push({
      spacing,
      current,
      set,
      flag: pool.isBitmapExtensionInitialized,
      hasExtension,
      swapForY,
      limit,
      tickIdLimit: tickIdLimit ?? undefined,
      want,
      error,
    });
  }
  return out;
}

function tickVectors() {
  const ids = new Set<number>();
  for (const tick of [
    MIN_TICK,
    MAX_TICK,
    0,
    ...Array.from({ length: 19 }, (_, i) => 1 << i),
  ]) {
    for (const delta of [-1, 0, 1]) {
      ids.add(tick + delta);
      ids.add(-tick + delta);
    }
  }
  for (let i = 0; i < 100; i++) {
    ids.add(int(MIN_TICK, MAX_TICK));
  }
  const prices = [...ids]
    .sort((a, b) => a - b)
    .map((tick) => {
      if (tick < MIN_TICK || tick > MAX_TICK) {
        return { tick };
      }
      const sqrtPrice = getSqrtPriceFromTickId(tick);
      const at = [-1n, 0n, 1n].map((delta) => {
        const p = sqrtPrice + delta;
        return p < MIN_SQRT || p > MAX_SQRT ? null : tickIdFromSqrtPrice(p);
      });
      return { tick, sqrtPrice: sqrtPrice.toString(), at };
    });
  const spacings = [1, 2, 3, 10, 64, 100, 255, 256];
  const aligned = [...ids]
    .filter((_, i) => i % 2 === 0)
    .map((tick) => {
      const spacing = pick(spacings);
      const value = chance(0.3) ? alignTickDown(tick, spacing) : tick;
      return [
        value,
        spacing,
        tickIndexFromId(value, spacing),
        alignTickDown(value, spacing),
        +isUsableTickId(value, spacing),
      ];
    });
  return { prices, aligned };
}

async function main() {
  const markets = [];
  for (const [options, thorough] of scenarios) {
    const m = await market(options);
    let list = await cases(m, thorough);
    if (options.activation) {
      for (const swapForY of [true, false]) {
        list = [
          ...list.slice(0, 6),
          await quote(m, { swapForY, amount: 1_000_000n }),
          await quote(m, { swapForY, amount: 1_000_000n, whitelisted: true }),
          await quote(m, {
            swapForY,
            amount: 1_000_000n,
            partial: true,
            whitelisted: true,
          }),
        ];
      }
    }
    if (options.name === "swap disabled" || options.name === "no liquidity") {
      list = list.slice(0, 20);
    }
    // Accounts read for a limit on the current tick have no tick array when the
    // liquidity starts further away, so a partial fill fills nothing.
    if (options.name.startsWith("only ")) {
      for (const swapForY of [true, false]) {
        const rest = { partial: true, fetchLimit: m.center };
        list.push(await quote(m, { swapForY, amount: 1_000n, ...rest }));
      }
    }
    markets.push({ ...m.json, cases: list });
  }
  for (const options of DUST) {
    const m = await market(options);
    const list = [];
    for (const swapForY of [true, false]) {
      for (const amount of [1n, 2n, 3n, 7n, 1_000n]) {
        const ahead = m.center + (swapForY ? -1 : 1);
        const far = m.center + (swapForY ? -2_000 : 2_000);
        list.push(await quote(m, { swapForY, amount }));
        for (const limit of [ahead, far]) {
          list.push(await quote(m, { swapForY, amount, partial: true, limit }));
        }
      }
    }
    markets.push({ ...m.json, cases: list });
  }

  for (const options of DEEP_ORDERS) {
    const m = await market(options);
    const list = [];
    for (const swapForY of [true, false]) {
      for (let digits = 9; digits <= 14; digits++) {
        const amount = 10n ** BigInt(digits) + magnitude(digits);
        list.push(await quote(m, { swapForY, amount, referral: true }));
      }
    }
    markets.push({ ...m.json, cases: list });
  }
  const vectors = {
    slot: NOW.slot.toString(),
    timestamp: NOW.timestamp.toString(),
    epoch: NOW.epoch.toString(),
    clock: base64(clockData()),
    markets,
    fees: feeVectors(),
    walks: await walkVectors(),
    ticks: tickVectors(),
  };
  writeFileSync(
    new URL("quotes.json", import.meta.url),
    JSON.stringify(vectors) + "\n",
  );
}

void main();
