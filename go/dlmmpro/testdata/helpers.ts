// Writes helpers.json, which the Go tests compare with:
//   pnpm exec tsx go/dlmmpro/testdata/helpers.ts
import { writeFileSync } from "node:fs";
import { address, some, type Account, type Address } from "@solana/kit";
import type { Mint } from "@solana-program/token-2022";
import {
  ActivationBondingCurveHandler,
  bondingCurveActivationParameters,
  getActivationHandler,
  openActivationParameters,
  timeBasedActivationParameters,
  validateActivationCombination,
} from "../../../src/activation";
import {
  baseFeeParameters,
  fixedBaseFeeParameters,
  getBaseFeeHandler,
  marketCapSchedulerBaseFeeParameters,
  timeSchedulerBaseFeeParameters,
} from "../../../src/base_fee";
import {
  getAmountsFromLiquidity,
  getLiquidityFromAmounts,
} from "../../../src/helpers/liquidity";
import {
  getDynamicFeeParams,
  validateDynamicFeeParameters,
} from "../../../src/helpers/pool_fees";
import { calculateRewardAmount } from "../../../src/helpers/reward";
import { getSqrtPriceFromTickId } from "../../../src/math/tick_math";
import {
  limitOrderTicksFromShape,
  relativeTickFromSlippage,
} from "../../../src/strategy/limit_order";
import { stackWeightLevels } from "../../../src/strategy/layers";
import {
  amountsFromShape,
  buildLiquidityShape,
  multiplierFromAmounts,
  tickPrice,
  tickUiPrice,
  type LiquidityRange,
  type LiquidityShape,
} from "../../../src/strategy/shape";
import { quantizeWeights } from "../../../src/strategy/weights";
import { Rounding } from "../../../src/types";

let seed = 20_270_101n;
function random(min: number, max: number): number {
  seed =
    (seed * 6_364_136_223_846_793_005n + 1_442_695_040_888_963_407n) %
    (1n << 64n);
  return min + Number((seed >> 16n) % BigInt(max - min + 1));
}

function randomBig(bits: number): bigint {
  let value = 0n;
  for (let i = 0; i < 5; i++) {
    value = (value << 32n) | BigInt(random(0, 0xffffffff));
  }
  return value & ((1n << BigInt(random(1, bits))) - 1n);
}

function pick<T>(values: T[]): T {
  return values[random(0, values.length - 1)];
}

// A valid value nine times out of ten, so that most cases get past the checks.
function mostly<T>(valid: T, odd: T[]): T {
  return random(0, 9) === 0 ? pick(odd) : valid;
}

const MAX_TICK = 443636;
const U64 = (1n << 64n) - 1n;

// A failed computation is part of the vectors too, as an error.
function attempt<T>(compute: () => T): T | { error: true } {
  try {
    return compute();
  } catch {
    return { error: true };
  }
}

const hex = (data: ArrayLike<number>) =>
  Buffer.from(data as never).toString("hex");

const encoded = (compute: () => { data: ArrayLike<number> }) =>
  attempt(() => ({ data: hex(compute().data) }));

// Base fees.

const fixed = [
  0, 1, 2, 25, 100, 5000, 9899, 9900, 9901, 10000, 10001, 65535,
].map((bps) => ({ bps, want: encoded(() => fixedBaseFeeParameters(bps)) }));

function feePair(): [number, number] {
  const start = mostly(
    pick([random(2, 9900), random(2, 500), 9900]),
    [9901, 10000, 10001, 1],
  );
  const end = mostly(pick([random(1, start), random(1, start), 1]), [
    start,
    start + 1,
    0,
  ]);
  return [start, end];
}

function periods(): number {
  return mostly(pick([1, 2, 3, random(1, 20), random(1, 200)]), [
    random(1, 65535),
    65535,
    0,
  ]);
}

// An ending fee that is an exact power of the starting fee, where the last bit of
// the root decides the reduction.
function exactRoot(): { start: number; end: number; n: number } {
  for (;;) {
    const q = pick([2, 4, 5, 8, 10, 16, 20, 25, 40, 50, 80, 100]);
    const n = random(2, 13);
    if (q ** n > 9900) continue;
    const p = random(1, q - 1);
    const c = random(1, Math.floor(9900 / q ** n));
    return { start: c * q ** n, end: c * p ** n, n };
  }
}

const timeScheduler = Array.from({ length: 120 }, (_, i) => {
  let [start, end] = feePair();
  let n = periods();
  let mode = i % 2 === 0 ? 1 : 2;
  if (i >= 70) {
    ({ start, end, n } = exactRoot());
    mode = i % 5 === 0 ? 1 : 2;
  }
  if (i === 7) mode = 0;
  if (i === 9) mode = 3;
  const duration = mostly(
    pick([n * random(1, 1000), n * random(1, 1000) + random(0, n), n, 86400]),
    [n - 1, Number.MAX_SAFE_INTEGER],
  );
  return {
    mode,
    start,
    end,
    n,
    duration: String(Math.max(duration, 0)),
    want: encoded(() =>
      timeSchedulerBaseFeeParameters({
        baseFeeMode: mode as 1,
        startingBaseFeeBps: start,
        endingBaseFeeBps: end,
        numberOfPeriod: n,
        totalDuration: Math.max(duration, 0),
      }),
    ),
  };
});

const marketCap = Array.from({ length: 80 }, (_, i) => {
  const [start, end] = feePair();
  const n = periods();
  let mode = i % 2 === 0 ? 3 : 4;
  if (i === 5) mode = 1;
  const multiple = mostly(
    pick([2, 4, 100, 1 + random(100, 100_000) / 1000, random(2, 1000), 1e4]),
    [1.5, 1.0001, 1, 0.5, -3, 1e14, 1e30],
  );
  const expiration = mostly(
    pick([86400, random(1, 1_000_000), 0xffffffff]),
    [1, 0],
  );
  return {
    mode,
    start,
    end,
    n,
    multiple,
    expiration,
    want: encoded(() =>
      marketCapSchedulerBaseFeeParameters({
        baseFeeMode: mode as 3,
        startingBaseFeeBps: start,
        endingBaseFeeBps: end,
        numberOfPeriod: n,
        priceMultiple: multiple,
        schedulerExpirationDuration: expiration,
      }),
    ),
  };
});

// Base fee over time and price.

const numerators: unknown[] = [];
while (numerators.length < 30) {
  const mode = numerators.length % 5;
  const start = random(200, 9900);
  const end = random(1, 100);
  const n = pick([1, random(2, 10), random(10, 300)]);
  const frequency = random(1, 50);
  const expiration = random(100, 5000);
  let fee;
  try {
    fee = baseFeeParameters(
      mode === 0
        ? { baseFeeMode: 0, feeBps: start }
        : mode <= 2
          ? {
              baseFeeMode: mode as 1,
              startingBaseFeeBps: start,
              endingBaseFeeBps: end,
              numberOfPeriod: n,
              totalDuration: n * frequency,
            }
          : {
              baseFeeMode: mode as 3,
              startingBaseFeeBps: start,
              endingBaseFeeBps: end,
              numberOfPeriod: n,
              priceMultiple: pick([2, 10, 1000]),
              schedulerExpirationDuration: expiration,
            },
    );
  } catch {
    continue;
  }
  const activation = random(1000, 100000);
  const initial = randomBig(90) + getSqrtPriceFromTickId(-200000);
  const span = mode <= 2 ? n * frequency : expiration;
  numerators.push({
    mode,
    data: hex(fee.data),
    activation,
    initial: String(initial),
    points: Array.from({ length: 10 }, () => {
      const point = pick([
        activation - 1,
        activation,
        activation + random(0, span),
        activation + random(0, span),
        activation + span,
        activation + span + 1,
      ]);
      const price = pick([
        initial,
        initial - 1n,
        initial + 1n,
        initial + (initial * BigInt(random(0, 3000))) / 1000n,
        initial + (initial * BigInt(random(0, 100000))) / 1000n,
      ]);
      return {
        point,
        price: String(price),
        want: String(
          getBaseFeeHandler(fee).getBaseFeeNumerator(
            BigInt(point),
            BigInt(activation),
            initial,
            price,
          ),
        ),
      };
    }),
  });
}

// Dynamic fees.

const dynamic = Array.from({ length: 70 }, () => {
  const bps = mostly(
    pick([random(1, 500), random(1, 10000)]),
    [0, 1, 10000, 10001],
  );
  const minDelta = mostly(random(1, 1000), [0, 1, 65535]);
  const maxPriceChange = mostly(
    pick([0, 0, random(5, 100), random(100, 1700), 1500]),
    [1, 2, random(1700, 10000), 10001],
  );
  const maxVolatility = mostly(pick([0, 0, 0, random(20000, 0xffffff)]), [
    1,
    random(1, 20000),
    0xffffff,
    0x1000000,
  ]);
  return {
    bps,
    minDelta,
    maxPriceChange,
    maxVolatility,
    want: attempt(() =>
      getDynamicFeeParams(bps, minDelta, {
        maxPriceChangeBps: maxPriceChange || undefined,
        maxVolatilityAccumulator: maxVolatility || undefined,
      }),
    ),
  };
});

const dynamicValidation = Array.from({ length: 80 }, () => {
  const fee = {
    maxVolatilityAccumulator: mostly(
      random(0, 1_000_000),
      [0xffffff, 0x1000000],
    ),
    variableFeeControl: mostly(random(0, 2000), [
      random(0, 0xffffff),
      0x1000000,
    ]),
    filterPeriod: mostly(random(1, 100), [0, 120, 3599]),
    decayPeriod: mostly(random(101, 3600), [3600, 3601, 1, 0]),
    reductionFactor: mostly(random(1, 9999), [1, 9999, 10000, 0]),
    minDeltaTickForSignificantSwap: mostly(random(1, 1000), [1, 65535, 0]),
  };
  const error =
    "error" in
    (attempt(() => ({ v: validateDynamicFeeParameters(fee) })) as object);
  return { fee, error };
});

// Activations.

function activationPoint(current: number): bigint {
  return pick([
    BigInt(current),
    BigInt(current + random(0, 1000)),
    BigInt(current - 1),
    BigInt(current + 2_592_000),
    BigInt(current + 2_592_001),
    BigInt(current + 12_960_000),
    BigInt(current + 12_960_001),
    (1n << 40n) - 1n,
    1n << 40n,
    0n,
  ]);
}

const parameters = Array.from({ length: 60 }, (_, i) => {
  const mode = i % 3;
  const target = pick([0n, 10001n, 20000n, randomBig(64), U64]);
  const points = [
    activationPoint(1000),
    activationPoint(1000),
    activationPoint(1000),
  ];
  return {
    mode,
    target: String(target),
    points: points.map(String),
    want: encoded(() =>
      mode === 0
        ? openActivationParameters()
        : mode === 1
          ? bondingCurveActivationParameters({ targetIncreaseBps: target })
          : timeBasedActivationParameters({
              swapPoint: points[0],
              addLiquidityPoint: points[1],
              removeLiquidityPoint: points[2],
            }),
    ),
  };
});

const decoded = Array.from({ length: 60 }, (_, i) => {
  const mode = i % 4;
  const data = new Uint8Array(15);
  for (let j = 0; j < 15; j++) data[j] = random(0, 255);
  if (mode === 1) data[0] = pick([0, 1, 2]);
  if (mode === 2) {
    for (const j of [4, 9, 14]) data[j] = 0;
    for (const j of [2, 3, 7, 8, 12, 13]) data[j] = 0;
  }
  const point = pick([0, random(0, 70000), 65535, 1 << 20]);
  return {
    mode,
    data: hex(data),
    point,
    want: attempt(() => {
      const handler = getActivationHandler({ activationMode: mode, data });
      return {
        swap: handler.canSwap(BigInt(point)),
        add: handler.canAddLiquidity(BigInt(point)),
        remove: handler.canRemoveLiquidity(BigInt(point)),
        target:
          handler instanceof ActivationBondingCurveHandler
            ? String(handler.inner.targetIncreaseBps)
            : "0",
      };
    }),
  };
});

const DEFAULT: Address = address("11111111111111111111111111111111");
const WALLET: Address = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

const validation = Array.from({ length: 120 }, (_, i) => {
  const type = i % 2;
  const current = random(100, 1_000_000);
  const buffer = type === 0 ? 12_960_000 : 2_592_000;
  const within = () =>
    BigInt(
      current +
        mostly(pick([0, random(0, buffer), buffer, random(1, 100)]), [
          buffer + 1,
          -1,
        ]),
    );
  const swap = within();
  const spacing = pick([1, 10, 256, random(1, 256)]);
  const tickPriceLimit = getSqrtPriceFromTickId(
    Math.floor(MAX_TICK / spacing) * spacing,
  );
  const target = mostly(
    pick([20000n, 10001n, BigInt(random(10001, 1_000_000))]),
    [10000n],
  );
  const limit = (tickPriceLimit * 10000n) / target;
  const initial = mostly(
    pick([1n << 64n, randomBig(90) + 4295048016n, limit]),
    [limit + 1n],
  );
  const modes = mostly(
    pick([
      [0, 0],
      [0, 1],
      [0, 2],
      [1, 2],
    ]),
    [
      [2, 0],
      [1, 1],
      [2, 2],
      [1, 0],
      [0, 3],
    ],
  );
  const activations = modes.map((mode) => {
    const data =
      mode === 1
        ? new Uint8Array(
            bondingCurveActivationParameters({
              targetIncreaseBps: target,
            }).data,
          )
        : mode === 2
          ? new Uint8Array(
              timeBasedActivationParameters({
                swapPoint: swap,
                addLiquidityPoint: pick([swap, within()]),
                removeLiquidityPoint: pick([swap, within()]),
              }).data,
            )
          : new Uint8Array(15);
    // A curve that has reached its target already.
    if (mode === 1 && random(0, 12) === 0) data[0] = 1;
    return { activationMode: mode, data };
  });
  const activationPoint = modes.includes(2) ? swap : BigInt(current);
  const whitelisted: Address = mostly(WALLET, [DEFAULT]);
  const error =
    "error" in
    (attempt(() => {
      for (const activation of activations) {
        getActivationHandler(activation).validateInitialize({
          activationPoint,
          currentPoint: BigInt(current),
          activationType: type,
          initSqrtPrice: initial,
          tickSpacing: spacing,
          whitelistedAddLiquidity: whitelisted,
        });
      }
      validateActivationCombination(modes, activationPoint, BigInt(current));
      return {};
    }) as object);
  return {
    type,
    current,
    initial: String(initial),
    spacing,
    wallet: whitelisted === WALLET,
    activations: activations.map((a) => [a.activationMode, hex(a.data)]),
    error,
  };
});

// Shapes.

const rangeRows = (ranges: LiquidityRange[]) =>
  ranges.map((r) => [r.tickLowerId, r.tickUpperId, r.weight]);

const shapes: unknown[] = [];
const built: LiquidityShape[] = [];
for (let i = 0; i < 100; i++) {
  const spacing = pick([1, 2, 10, 64, 256, random(1, 256)]);
  const strategy = i % 5;
  const layout = (i >> 3) % 2;
  const columns = pick([1, 2, random(2, 12), random(2, 30), random(40, 60)]);
  const edge = Math.floor(MAX_TICK / spacing);
  const first = pick([
    random(-200, 200),
    random(-200, 200),
    -edge,
    edge - columns + 1,
  ]);
  let min = first * spacing;
  let max = (first + columns - 1) * spacing;
  if (i === 20) [min, max] = [max + spacing, min];
  if (i === 25) min += 1;
  if (i === 30) [min, max] = [(edge - 3) * spacing, edge * spacing];
  const current = pick([
    random(min, Math.max(min, max + spacing - 1)),
    min,
    max,
    min - random(1, 20 * spacing),
    max + spacing + random(0, 20 * spacing),
  ]);
  const maxRanges = pick([0, 0, 0, 1, 2, 5, random(1, 45), 45, 46]);
  let weights: { tickId: number; weight: number }[] | undefined;
  if (strategy === 3) {
    const limit = pick([3, 20, 255, 256, 5000]);
    let column = first;
    weights = Array.from(
      { length: pick([random(1, 10), random(1, 60)]) },
      () => ({
        tickId: (column += pick([1, 1, 1, 2])) * spacing,
        weight: mostly(random(1, limit), [0, 1]),
      }),
    );
    if (random(0, 12) === 0) weights.push({ ...weights[0] });
    if (random(0, 20) === 0) weights.map((w) => (w.weight = 0));
    if (random(0, 20) === 0) weights[0].tickId += 1;
    if (random(0, 20) === 0) weights = [];
    weights.reverse();
  }
  const tick = Math.min(Math.max(current, -MAX_TICK), MAX_TICK);
  const result = attempt(() => {
    const shape = buildLiquidityShape({
      strategy,
      minTickId: min,
      maxTickId: max,
      tickSpacing: spacing,
      currentTickId: tick,
      weights,
      layout,
      maxRanges: maxRanges || undefined,
    });
    built.push(shape);
    return {
      columns: shape.columns.map((c) => [c.tickId, c.weight, c.side]),
      ranges: rangeRows(shape.ranges),
    };
  });
  shapes.push({
    strategy,
    layout,
    spacing,
    min,
    max,
    current: tick,
    maxRanges,
    weights: weights?.map((w) => [w.tickId, w.weight]),
    want: result,
  });
}

// Limit orders from shapes.

const orders: unknown[] = [];
for (const shape of built) {
  if (orders.length >= 40) break;
  const total = pick([BigInt(random(1, 1_000_000)), randomBig(64), 1n, U64]);
  const unit = pick([BigInt(random(1, 1000)), randomBig(52), U64]);
  const useTotal = random(0, 1) === 0;
  const args = {
    side: pick(["bid", "ask"] as const),
    unitAmount: useTotal ? undefined : unit || 1n,
    totalAmount: useTotal ? total || 1n : undefined,
    relative: random(0, 1) === 0,
    includeActiveTick: random(0, 1) === 0,
  };
  const want = attempt(() => ({
    ticks: limitOrderTicksFromShape({ shape, ...args }).ticks.map((t) => [
      t.id,
      String(t.amount),
    ]),
  }));
  // Most shapes have no column, or too many, on a side. Keep a few of those.
  if ("error" in want && random(0, 5) !== 0) continue;
  orders.push({
    current: shape.currentTickId,
    spacing: shape.tickSpacing,
    columns: shape.columns.map((c) => [c.tickId, c.weight, c.side]),
    ask: args.side === "ask",
    unit: String(args.unitAmount ?? 0),
    total: String(args.totalAmount ?? 0),
    relative: args.relative,
    includeActive: args.includeActiveTick,
    want,
  });
}

const weightCases = Array.from({ length: 70 }, () => {
  const spacing = pick([1, 5, 256]);
  const limit = pick([3, 20, 255, 1000]);
  let tick = random(-50, 50) * spacing;
  const weights = Array.from({ length: random(1, 14) }, () => {
    tick += pick([1, 1, 1, 3]) * spacing;
    return {
      tickId: tick,
      weight: pick([random(0, limit), random(0, limit), 0]),
    };
  });
  if (random(0, 1) === 0) weights.reverse();
  const levels = pick([1, 2, random(1, 255), 255, 0]);
  return {
    spacing,
    levels,
    weights: weights.map((w) => [w.tickId, w.weight]),
    quantized: attempt(() => ({
      weights: quantizeWeights(weights, levels).map((w) => [
        w.tickId,
        w.weight,
      ]),
    })),
    // Weights above 255 do not fit a range.
    stacked: attempt(() => {
      const ranges = stackWeightLevels(weights, spacing);
      if (ranges.some((r) => r.weight > 255)) throw new Error("weight");
      return { ranges: rangeRows(ranges) };
    }),
  };
});

const bands = Array.from({ length: 50 }, () => {
  const spacing = mostly(pick([1, 10, 256, random(1, 256)]), [0, 257]);
  const current = mostly(
    pick([random(-MAX_TICK, MAX_TICK), -1, 0]),
    [2147483647, -2147483648],
  );
  const slippage = mostly(pick([0, spacing, spacing * random(1, 50)]), [
    spacing + 1,
    -spacing,
    2147483647,
  ]);
  return {
    current,
    spacing,
    slippage,
    want: attempt(() => {
      const band = relativeTickFromSlippage({
        currentTickId: current,
        tickSpacing: spacing,
        slippageTicks: slippage,
      });
      return {
        min: band.spacingAlignedMinTickId,
        max: band.spacingAlignedMaxTickId,
      };
    }),
  };
});

// Deposits.

function priceNear(ticks: number[]): { tick: number; sqrt: bigint } {
  const at = pick([
    pick(ticks),
    pick(ticks),
    random(Math.min(...ticks), Math.max(...ticks)),
    Math.min(...ticks) - random(1, 1000),
    Math.max(...ticks) + random(1, 1000),
  ]);
  const tick = Math.min(Math.max(at, -MAX_TICK + 1), MAX_TICK - 1);
  const base = getSqrtPriceFromTickId(tick);
  const next = getSqrtPriceFromTickId(tick + 1);
  switch (random(0, 5)) {
    case 0:
      return { tick, sqrt: base };
    case 1:
      return { tick, sqrt: base + 1n };
    // A price that came down to a tick leaves the tick below in use.
    case 2:
      return { tick: tick - 1, sqrt: base };
    case 3:
      return { tick, sqrt: base - 1n };
    case 4:
      return { tick, sqrt: next - 1n };
    default:
      return {
        tick,
        sqrt: base + ((next - base) * BigInt(random(0, 999))) / 1000n,
      };
  }
}

function centerTick(): number {
  return pick([
    0,
    random(-3000, 3000),
    random(-200000, 200000),
    -MAX_TICK + 3000,
    MAX_TICK - 3000,
  ]);
}

const liquidity = Array.from({ length: 80 }, () => {
  const lower = centerTick() + random(-500, 500);
  const upper = lower + pick([1, random(1, 100), random(1, 2000)]);
  const price = priceNear([lower, upper]);
  const x = pick([randomBig(40), randomBig(64), 0n, 1n, U64]);
  const y = pick([randomBig(40), randomBig(64), 0n, 1n, U64]);
  const amount = pick([randomBig(70), randomBig(100), 1n, randomBig(127)]);
  const amounts = (sign: bigint) =>
    attempt(() => {
      const got = getAmountsFromLiquidity({
        tickCurrentId: price.tick,
        tickLowerId: lower,
        tickUpperId: upper,
        currentSqrtPrice: price.sqrt,
        liquidity: amount * sign,
      });
      return { x: String(got.amountX), y: String(got.amountY) };
    });
  return {
    lower,
    upper,
    tick: price.tick,
    sqrt: String(price.sqrt),
    x: String(x),
    y: String(y),
    liquidity: String(amount),
    fromAmounts: attempt(() => ({
      liquidity: String(
        getLiquidityFromAmounts({
          maxTokenX: x,
          maxTokenY: y,
          tickLowerId: lower,
          tickUpperId: upper,
          tickCurrentId: price.tick,
          currentSqrtPrice: price.sqrt,
        }),
      ),
    })),
    deposit: amounts(1n),
    withdraw: amounts(-1n),
  };
});

type Fee = { bps: number; max: bigint };

function transferFee(): Fee {
  return pick([
    { bps: 0, max: 0n },
    { bps: random(1, 1000), max: U64 },
    { bps: random(1, 1000), max: BigInt(random(1, 1_000_000)) },
    { bps: 10000, max: BigInt(random(1, 1_000_000)) },
    { bps: 9999, max: U64 },
  ]);
}

function mint(fee: Fee): Account<Mint> | null {
  if (fee.bps === 0) return null;
  const transfer = {
    epoch: 0n,
    maximumFee: fee.max,
    transferFeeBasisPoints: fee.bps,
  };
  return {
    data: {
      extensions: some([
        {
          __kind: "TransferFeeConfig",
          olderTransferFee: transfer,
          newerTransferFee: transfer,
        },
      ]),
    },
  } as unknown as Account<Mint>;
}

const multipliers = Array.from({ length: 90 }, (_, i) => {
  const spacing = pick([1, 10, 256, random(1, 256)]);
  const center = Math.floor(centerTick() / spacing);
  const ranges: LiquidityRange[] = Array.from(
    { length: pick([1, 2, random(1, 6), random(1, 9)]) },
    () => {
      const lower = center + random(-8, 8);
      return {
        tickLowerId: lower * spacing,
        tickUpperId: (lower + random(1, 6)) * spacing,
        weight: pick([1, random(1, 255), 255]),
      };
    },
  );
  // Far from 1, where the largest amounts buy more than a tick can take.
  const capped = i % 10 === 0;
  const side = pick([1, -1]);
  if (capped) {
    ranges.forEach((range) => {
      const lower = side * Math.floor((MAX_TICK - 100) / spacing) * spacing;
      range.tickLowerId = lower - side * random(0, 3) * spacing;
      range.tickUpperId = range.tickLowerId + spacing;
    });
  }
  // Ranges that share their ticks.
  if (i % 7 === 0) ranges.push({ ...ranges[0] });
  if (i === 11) ranges[0].weight = 0;
  if (i === 12) ranges[0].tickLowerId += 1;
  if (i === 13) ranges[0].tickUpperId = ranges[0].tickLowerId;
  if (i === 14) ranges.length = 0;
  const price = priceNear(
    ranges
      .flatMap((r) => [r.tickLowerId, r.tickUpperId])
      .concat(center * spacing),
  );
  // Below ranges at high prices only token X is needed, above ranges at low
  // prices only token Y.
  if (capped) {
    price.tick = side * (MAX_TICK - 100 - 5 * spacing);
    price.sqrt = getSqrtPriceFromTickId(price.tick);
  }
  // The tick and the sqrt price can disagree.
  if (i % 31 === 30)
    price.sqrt = getSqrtPriceFromTickId(price.tick + random(-40, 40));
  const x = mostly(pick([randomBig(40), randomBig(64), U64]), [
    0n,
    BigInt(random(1, 1000)),
  ]);
  const y = mostly(pick([randomBig(40), randomBig(64), U64]), [
    0n,
    BigInt(random(1, 1000)),
  ]);
  // Amounts large enough to meet what a tick or a range can take.
  const huge = capped || i % 9 === 0;
  const fees = [transferFee(), transferFee()];
  const multiplier = pick([
    randomBig(60),
    randomBig(100),
    1n,
    randomBig(128),
    0n,
  ]);
  const deposit = (value: bigint) =>
    attempt(() => ({
      ranges: amountsFromShape({
        ranges,
        currentTickId: price.tick,
        currentSqrtPrice: price.sqrt,
        multiplier: value,
      }).map((r) => [
        String(r.liquidity),
        String(r.amountX),
        String(r.amountY),
      ]),
    }));
  return {
    spacing,
    ranges: rangeRows(ranges),
    tick: price.tick,
    sqrt: String(price.sqrt),
    x: String(huge ? U64 : x),
    y: String(huge ? U64 : y),
    fees: fees.map((f) => [f.bps, String(f.max)]),
    multiplier: String(multiplier),
    // An empty range has no amounts here, and is rejected by the Go SDK.
    amounts: i === 13 ? { error: true } : deposit(multiplier),
    want: attempt(() => ({
      multiplier: String(
        multiplierFromAmounts({
          ranges,
          tickSpacing: spacing,
          currentTickId: price.tick,
          currentSqrtPrice: price.sqrt,
          amountX: huge ? U64 : x,
          amountY: huge ? U64 : y,
          mintX: mint(fees[0]),
          mintY: mint(fees[1]),
          epoch: 5n,
        }),
      ),
    })),
  };
});

const prices = [-MAX_TICK, -200000, -69082, -1, 0, 1, 69082, 200000, MAX_TICK]
  .concat(Array.from({ length: 30 }, () => random(-MAX_TICK, MAX_TICK)))
  .concat([MAX_TICK + 1, -MAX_TICK - 1])
  .map((tick) => {
    const x = pick([0, 6, 9, random(0, 18)]);
    const y = pick([0, 6, 9, random(0, 18)]);
    return {
      tick,
      x,
      y,
      want: attempt(() => ({
        raw: tickPrice(tick).toExponential(16),
        ui: tickUiPrice(tick, x, y).toExponential(16),
      })),
    };
  });

const rewards = Array.from({ length: 70 }, () => {
  const emission = pick([
    randomBig(100),
    randomBig(128),
    0n,
    1n,
    1n << 64n,
    (1n << 128n) - 1n,
  ]);
  const seconds = pick([
    BigInt(random(0, 31_536_000)),
    randomBig(64),
    0n,
    1n,
    86400n,
  ]);
  return {
    emission: String(emission),
    seconds: String(seconds),
    want: attempt(() => ({
      amount: String(calculateRewardAmount(seconds, emission, Rounding.Up)),
    })),
  };
});

writeFileSync(
  new URL("helpers.json", import.meta.url),
  JSON.stringify({
    fixed,
    timeScheduler,
    marketCap,
    numerators,
    dynamic,
    dynamicValidation,
    parameters,
    decoded,
    validation,
    shapes,
    orders,
    weights: weightCases,
    bands,
    liquidity,
    multipliers,
    prices,
    rewards,
  }) + "\n",
);
