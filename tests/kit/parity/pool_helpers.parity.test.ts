import { describe, it } from "vitest";
import {
  MAX_TICK_ID,
  MIN_TICK_ID,
  POSITION_MAX_RANGE,
} from "../../../src/kit/constants";
import * as kitFees from "../../../src/kit/helpers/pool_fees";
import * as kitLiquidity from "../../../src/kit/helpers/liquidity";
import * as kitReward from "../../../src/kit/helpers/reward";
import { fixedBaseFeeParameters as kitFixedParams } from "../../../src/kit/base_fee";
import {
  I128_MAX,
  U64_MAX,
  U128_MAX,
  U192_MAX,
} from "../../../src/kit/math/safe_math";
import { getSqrtPriceFromTickId } from "../../../src/kit/math/tick_math";
import { Rounding } from "../../../src/kit/types";
import { fixedBaseFeeParameters as legacyFixedParams } from "../../../src/base_fee";
import * as legacyFees from "../../../src/helpers/pool_fees";
import * as legacyLiquidity from "../../../src/helpers/liquidity";
import * as legacyReward from "../../../src/helpers/reward";
import { createRandom, expectParity, toBN } from "../helpers/parity";

const random = createRandom(20260303);
const CASES = 400;

function edge(max: bigint): bigint {
  return random.pick([0n, 1n, 2n, max - 1n, max, max + 1n, -1n]);
}

function mixed(max: bigint): bigint {
  return random.int(0, 4) === 0
    ? edge(max)
    : random.below(max) >> BigInt(random.int(0, 100));
}

function small(max: number): number {
  return random.pick([0, 1, 2, max - 1, max, max + 1, -1, random.int(0, max)]);
}

function dynamicParams() {
  if (random.int(0, 1) === 0) {
    return {
      maxVolatilityAccumulator: random.int(1, 0xffffff),
      variableFeeControl: random.pick([
        random.int(1, 0xffffff),
        random.int(1, 2000),
        random.int(1, 50),
      ]),
      filterPeriod: random.int(1, 100),
      decayPeriod: random.int(101, 3700),
      reductionFactor: random.int(1, 9999),
      minDeltaTickForSignificantSwap: random.int(1, 65535),
    };
  }
  return {
    maxVolatilityAccumulator: small(0xffffff),
    variableFeeControl: small(0xffffff),
    filterPeriod: small(random.pick([20, 3600, 65535])),
    decayPeriod: random.pick([
      small(65535),
      random.int(1, 200),
      3600,
      3601,
      120,
    ]),
    reductionFactor: random.pick([
      small(10000),
      5000,
      9999,
      10000,
      random.int(1, 9999),
    ]),
    minDeltaTickForSignificantSwap: small(65535),
  };
}

describe("pool_fees parity", () => {
  it("constants", () => {
    expectParity(
      () => [
        legacyFees.DYNAMIC_FEE_FILTER_PERIOD,
        legacyFees.DYNAMIC_FEE_DECAY_PERIOD,
        legacyFees.DYNAMIC_FEE_REDUCTION_FACTOR,
        legacyFees.DYNAMIC_FEE_MAX_PRICE_CHANGE_BPS,
      ],
      () => [
        kitFees.DYNAMIC_FEE_FILTER_PERIOD,
        kitFees.DYNAMIC_FEE_DECAY_PERIOD,
        kitFees.DYNAMIC_FEE_REDUCTION_FACTOR,
        kitFees.DYNAMIC_FEE_MAX_PRICE_CHANGE_BPS,
      ],
    );
  });

  it("validateDynamicFeeParameters", () => {
    for (let i = 0; i < CASES * 4; i += 1) {
      const params = dynamicParams();
      expectParity(
        () => legacyFees.validateDynamicFeeParameters(params),
        () => kitFees.validateDynamicFeeParameters(params),
      );
    }
    for (let i = 0; i < CASES; i += 1) {
      const params = {
        maxVolatilityAccumulator: random.int(1, 0xffffff),
        variableFeeControl: random.int(1, 0xffffff),
        filterPeriod: random.int(1, 100),
        decayPeriod: random.int(101, 3700),
        reductionFactor: random.int(1, 9999),
        minDeltaTickForSignificantSwap: random.int(1, 65535),
      };
      expectParity(
        () => legacyFees.validateDynamicFeeParameters(params),
        () => kitFees.validateDynamicFeeParameters(params),
      );
    }
  });

  it("getDynamicFeeParams", () => {
    for (let i = 0; i < CASES * 2; i += 1) {
      const baseFeeBps = random.pick([
        0,
        1,
        25,
        100,
        10000,
        10001,
        -1,
        1.5,
        random.int(0, 10000),
        random.int(0, 10000),
        random.int(0, 10000),
        random.int(1, 500),
        random.int(1, 500),
      ]);
      const minDelta = random.pick([
        small(65535),
        random.int(1, 65535),
        random.int(1, 65535),
      ]);
      const options = random.pick([
        undefined,
        {},
        { maxPriceChangeBps: small(10000) },
        { maxPriceChangeBps: random.int(1, 10000) },
        { maxPriceChangeBps: random.int(1, 3000) },
        { maxPriceChangeBps: random.int(1, 3000) },
        { maxVolatilityAccumulator: small(0xffffff) },
        { maxVolatilityAccumulator: random.int(1, 0xffffff) },
        { maxVolatilityAccumulator: random.int(1, 500000) },
        {
          maxPriceChangeBps: random.int(1, 10000),
          maxVolatilityAccumulator: random.int(1, 100000),
        },
      ]);
      expectParity(
        () => legacyFees.getDynamicFeeParams(baseFeeBps, minDelta, options),
        () => kitFees.getDynamicFeeParams(baseFeeBps, minDelta, options),
      );
    }
  });

  it("validatePoolFeeParameters", () => {
    for (let i = 0; i < CASES * 2; i += 1) {
      const bps = random.pick([0, 1, 30, 100, 2500, 5000, 9999, 10000, 10001]);
      const rawData = Array.from({ length: 31 }, () => random.int(0, 255));
      const useRaw = random.int(0, 3) === 0;
      const baseMode = useRaw ? random.pick([0, 1, 2, 3, 4, 5, 6]) : 0;
      const legacyBase = useRaw
        ? { baseFeeMode: baseMode, data: rawData }
        : null;
      const dynamic = random.pick([null, null, dynamicParams()]);
      expectParity(
        () =>
          legacyFees.validatePoolFeeParameters({
            baseFeeParameter: legacyBase ?? legacyFixedParams(bps),
            dynamicFeeParameter: dynamic,
          } as never),
        () =>
          kitFees.validatePoolFeeParameters({
            baseFeeParameter: useRaw
              ? { baseFeeMode: baseMode, data: Uint8Array.from(rawData) }
              : kitFixedParams(bps),
            dynamicFeeParameter: dynamic,
          }),
      );
    }
  });
});

describe("reward parity", () => {
  it("calculateRewardAmount", () => {
    for (let i = 0; i < CASES * 3; i += 1) {
      const timeDelta = mixed(U64_MAX);
      const emission = mixed(U128_MAX);
      const rounding = random.pick([Rounding.Up, Rounding.Down]);
      expectParity(
        () =>
          legacyReward.calculateRewardAmount(
            toBN(timeDelta),
            toBN(emission),
            rounding,
          ),
        () => kitReward.calculateRewardAmount(timeDelta, emission, rounding),
      );
    }
    for (const rounding of [Rounding.Up, Rounding.Down]) {
      for (const [t, e] of [
        [0n, 0n],
        [1n, 1n],
        [U64_MAX, U128_MAX],
        [1n, 1n << 64n],
        [U64_MAX, 1n << 64n],
        [1n << 32n, (1n << 96n) + 1n],
        [U64_MAX, U192_MAX],
      ] as const) {
        expectParity(
          () => legacyReward.calculateRewardAmount(toBN(t), toBN(e), rounding),
          () => kitReward.calculateRewardAmount(t, e, rounding),
        );
      }
    }
  });
});

function tickId(): number {
  if (random.int(0, 9) !== 0) {
    return random.pick([
      random.int(MIN_TICK_ID, MAX_TICK_ID),
      random.int(-2000, 2000),
      random.int(-100, 100),
      0,
      -1,
      1,
    ]);
  }
  return random.pick([
    MIN_TICK_ID - 1,
    MIN_TICK_ID,
    MAX_TICK_ID,
    MAX_TICK_ID + 1,
  ]);
}

function sqrtPriceNear(tick: number): bigint {
  if (random.int(0, 5) === 0) {
    return random.pick([0n, 1n, U128_MAX, U128_MAX + 1n, random.uint(128)]);
  }
  const clamped = Math.max(MIN_TICK_ID, Math.min(MAX_TICK_ID, tick));
  const base = getSqrtPriceFromTickId(clamped);
  return base + random.below(base >> 10n) - (base >> 11n);
}

describe("liquidity parity", () => {
  it("getLiquidityFromAmounts", () => {
    for (let i = 0; i < CASES * 4; i += 1) {
      const lower = tickId();
      const upper = random.pick([
        lower + random.int(1, 200),
        lower + random.int(1, 5000),
        lower + random.int(-2, 200),
        tickId(),
      ]);
      const current = random.pick([
        lower - random.int(0, 300),
        lower,
        upper - 1,
        upper,
        upper + random.int(0, 300),
        random.int(lower, Math.max(lower, upper)),
        tickId(),
      ]);
      const args = {
        maxTokenX: random.int(0, 5) === 0 ? mixed(U64_MAX) : random.uint(64),
        maxTokenY: random.int(0, 5) === 0 ? mixed(U64_MAX) : random.uint(64),
        tickLowerId: lower,
        tickUpperId: upper,
        tickCurrentId: current,
        currentSqrtPrice: sqrtPriceNear(current),
      };
      expectParity(
        () =>
          legacyLiquidity.getLiquidityFromAmounts({
            ...args,
            maxTokenX: toBN(args.maxTokenX),
            maxTokenY: toBN(args.maxTokenY),
            currentSqrtPrice: toBN(args.currentSqrtPrice),
          }),
        () => kitLiquidity.getLiquidityFromAmounts(args),
      );
    }
  });

  it("getAmountsFromLiquidity", () => {
    for (let i = 0; i < CASES * 4; i += 1) {
      const lower = tickId();
      const upper = random.pick([
        lower + random.int(1, 200),
        lower + random.int(1, 5000),
        lower + random.int(-2, 200),
        tickId(),
      ]);
      const current = random.pick([
        lower - random.int(0, 300),
        lower,
        upper - 1,
        upper,
        upper + random.int(0, 300),
        random.int(lower, Math.max(lower, upper)),
      ]);
      const liquidity = random.pick([
        random.uint(100),
        -random.uint(100),
        random.uint(80),
        -random.uint(80),
        mixed(U128_MAX),
        -mixed(U128_MAX),
        I128_MAX,
        -I128_MAX,
      ]);
      const args = {
        tickCurrentId: current,
        tickLowerId: lower,
        tickUpperId: upper,
        currentSqrtPrice: sqrtPriceNear(current),
        liquidity,
      };
      expectParity(
        () =>
          legacyLiquidity.getAmountsFromLiquidity({
            ...args,
            currentSqrtPrice: toBN(args.currentSqrtPrice),
            liquidity: toBN(args.liquidity),
          }),
        () => kitLiquidity.getAmountsFromLiquidity(args),
      );
    }
  });

  const indexLists: number[][] = [
    [],
    [0],
    [POSITION_MAX_RANGE - 1],
    [POSITION_MAX_RANGE],
    [-1],
    [1.5],
    [0, 0],
    [3, 1, 2],
    Array.from({ length: POSITION_MAX_RANGE }, (_, index) => index),
    Array.from({ length: POSITION_MAX_RANGE + 1 }, (_, index) => index),
  ];
  for (let i = 0; i < CASES; i += 1) {
    const length = random.int(0, 12);
    indexLists.push(
      Array.from({ length }, () => random.int(-1, POSITION_MAX_RANGE + 1)),
    );
    const all = Array.from({ length: POSITION_MAX_RANGE }, (_, index) => index);
    indexLists.push(
      all.filter(() => random.int(0, 3) === 0).sort(() => random.int(-1, 1)),
    );
  }

  it("liquidityBitmap", () => {
    for (const list of indexLists) {
      expectParity(
        () => legacyLiquidity.liquidityBitmap(list),
        () => kitLiquidity.liquidityBitmap(list),
      );
    }
  });

  const bitmaps: bigint[] = [
    0n,
    1n,
    -1n,
    (1n << BigInt(POSITION_MAX_RANGE)) - 1n,
    1n << BigInt(POSITION_MAX_RANGE),
    (1n << BigInt(POSITION_MAX_RANGE - 1)) | 1n,
    -(1n << 40n),
  ];
  for (let i = 0; i < CASES * 2; i += 1) {
    const bits = random.pick([
      POSITION_MAX_RANGE,
      POSITION_MAX_RANGE,
      POSITION_MAX_RANGE + 1,
      8,
    ]);
    bitmaps.push(random.uint(bits));
  }

  it("positionIndexesFromBitmap", () => {
    for (const bitmap of bitmaps) {
      expectParity(
        () => legacyLiquidity.positionIndexesFromBitmap(toBN(bitmap)),
        () => kitLiquidity.positionIndexesFromBitmap(bitmap),
      );
    }
  });

  it("isLiquidityWeight", () => {
    for (const weight of [
      -1,
      0,
      1,
      2,
      254,
      255,
      256,
      1.5,
      NaN,
      Infinity,
      1000,
    ]) {
      expectParity(
        () => legacyLiquidity.isLiquidityWeight(weight),
        () => kitLiquidity.isLiquidityWeight(weight),
      );
    }
  });

  function liquidities(count: number): bigint[] {
    return Array.from({ length: count }, () =>
      random.int(0, 19) === 0
        ? random.pick([
            0n,
            I128_MAX + 1n,
            U128_MAX + 1n,
            -1n,
            U128_MAX,
            I128_MAX,
          ])
        : random.pick([
            random.below(I128_MAX) >> BigInt(random.int(0, 120)),
            random.uint(100) + 1n,
            1n,
          ]),
    );
  }

  function slotCount(bitmap: bigint): number {
    return bitmap > 0n && bitmap < 1n << BigInt(POSITION_MAX_RANGE)
      ? bitmap.toString(2).split("1").length - 1
      : 1;
  }

  function validBitmap(): bigint {
    return random.pick(
      bitmaps.filter(
        (b) =>
          slotCount(b) > 0 && b > 0n && b < 1n << BigInt(POSITION_MAX_RANGE),
      ),
    );
  }

  it("validateBitmapLiquidities", () => {
    for (let i = 0; i < CASES * 3; i += 1) {
      const bitmap =
        random.int(0, 4) === 0 ? random.pick(bitmaps) : validBitmap();
      const slots = slotCount(bitmap);
      const count = random.pick([slots, slots, slots, slots, slots + 1, 0]);
      const list = liquidities(count);
      expectParity(
        () =>
          legacyLiquidity.validateBitmapLiquidities(
            toBN(bitmap),
            list.map(toBN),
          ),
        () => kitLiquidity.validateBitmapLiquidities(bitmap, list),
      );
    }
  });

  it("validateAddLiquidityByWeightParameters", () => {
    for (let i = 0; i < CASES * 4; i += 1) {
      const bitmap =
        random.int(0, 4) === 0 ? random.pick(bitmaps) : validBitmap();
      const slots = slotCount(bitmap);
      const count = random.pick([slots, slots, slots, slots, slots + 1, 0]);
      const weights = Array.from({ length: count }, () =>
        random.pick([
          1,
          2,
          100,
          254,
          255,
          random.int(1, 255),
          random.int(1, 255),
          random.int(1, 255),
          0,
        ]),
      );
      const parameters = {
        maxAmountX: random.int(0, 9) === 0 ? mixed(U64_MAX) : random.uint(64),
        maxAmountY: random.int(0, 9) === 0 ? mixed(U64_MAX) : random.uint(64),
        expectedLayoutVersion: random.pick([
          null,
          null,
          null,
          0,
          1,
          65535,
          65536,
          -1,
        ]),
        bitmap,
        multiplier: random.pick([
          mixed(U128_MAX),
          random.below(I128_MAX / 255n),
          random.below(I128_MAX / 255n) + 1n,
          I128_MAX / 255n,
          I128_MAX / 255n + 1n,
          I128_MAX / 2n + 1n,
          1n,
          0n,
        ]),
        liquidities: weights,
      };
      expectParity(
        () =>
          legacyLiquidity.validateAddLiquidityByWeightParameters({
            ...parameters,
            maxAmountX: toBN(parameters.maxAmountX),
            maxAmountY: toBN(parameters.maxAmountY),
            bitmap: toBN(parameters.bitmap),
            multiplier: toBN(parameters.multiplier),
            liquidities: Buffer.from(weights),
          }),
        () =>
          kitLiquidity.validateAddLiquidityByWeightParameters({
            ...parameters,
            liquidities: Uint8Array.from(weights),
          }),
      );
    }
  });
});
