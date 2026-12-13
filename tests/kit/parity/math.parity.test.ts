import { describe, it } from "vitest";
import {
  MAX_SQRT_PRICE,
  MAX_TICK_ID,
  MIN_SQRT_PRICE,
  MIN_TICK_ID,
} from "../../../src/kit/constants";
import * as kitBaseFee from "../../../src/kit/math/base_fee_math";
import * as kitCurve from "../../../src/kit/math/curve_math";
import * as kitDynamic from "../../../src/kit/math/dynamic_fee_math";
import * as kitSharing from "../../../src/kit/math/fee_sharing_math";
import * as kitTick from "../../../src/kit/math/tick_math";
import { U64_MAX, U128_MAX } from "../../../src/kit/math/safe_math";
import { Rounding } from "../../../src/kit/types";
import * as legacyBaseFee from "../../../src/math/base_fee_math";
import * as legacyCurve from "../../../src/math/curve_math";
import * as legacyDynamic from "../../../src/math/dynamic_fee_math";
import * as legacySharing from "../../../src/math/fee_sharing_math";
import * as legacyTick from "../../../src/math/tick_math";
import { createRandom, expectParity, toBN } from "../helpers/parity";

const random = createRandom(20260101);
const rounds = [Rounding.Up, Rounding.Down];

function u128(): bigint {
  return random.uint(128);
}

function u64(): bigint {
  return random.uint(64);
}

function edge(max: bigint): bigint {
  return random.pick([0n, 1n, 2n, max - 1n, max, max + 1n]);
}

function mixed(max: bigint): bigint {
  return random.int(0, 4) === 0
    ? edge(max)
    : random.below(max) >> BigInt(random.int(0, 100));
}

describe("tick_math parity", () => {
  const ticks = new Set<number>([
    MIN_TICK_ID - 1,
    MIN_TICK_ID,
    MIN_TICK_ID + 1,
    -1,
    0,
    1,
    2,
    3,
    MAX_TICK_ID - 1,
    MAX_TICK_ID,
    MAX_TICK_ID + 1,
  ]);
  for (let tick = MIN_TICK_ID; tick <= MAX_TICK_ID; tick += 97) {
    ticks.add(tick);
  }
  for (let bit = 0; bit < 19; bit += 1) {
    ticks.add(1 << bit);
    ticks.add(-(1 << bit));
    ticks.add((1 << bit) - 1);
    ticks.add(-((1 << bit) - 1));
  }
  for (let index = 0; index < 4000; index += 1) {
    ticks.add(random.int(MIN_TICK_ID, MAX_TICK_ID));
  }

  it("getSqrtPriceFromTickId", () => {
    for (const tick of ticks) {
      expectParity(
        () => legacyTick.getSqrtPriceFromTickId(tick),
        () => kitTick.getSqrtPriceFromTickId(tick),
      );
    }
    for (const tick of [0.5, NaN, Infinity, -Infinity, 1e12]) {
      expectParity(
        () => legacyTick.getSqrtPriceFromTickId(tick),
        () => kitTick.getSqrtPriceFromTickId(tick),
      );
    }
  });

  it("tickIdFromSqrtPrice", () => {
    const prices = new Set<bigint>([
      0n,
      1n,
      MIN_SQRT_PRICE - 1n,
      MIN_SQRT_PRICE,
      MIN_SQRT_PRICE + 1n,
      MAX_SQRT_PRICE - 1n,
      MAX_SQRT_PRICE,
      MAX_SQRT_PRICE + 1n,
      U128_MAX,
      1n << 64n,
      (1n << 64n) - 1n,
      (1n << 64n) + 1n,
    ]);
    for (let index = 0; index < 1500; index += 1) {
      const tick = random.int(MIN_TICK_ID, MAX_TICK_ID);
      const price = kitTick.getSqrtPriceFromTickId(tick);
      prices.add(price - 1n);
      prices.add(price);
      prices.add(price + 1n);
    }
    for (let index = 0; index < 3000; index += 1) {
      prices.add(
        MIN_SQRT_PRICE +
          (random.below(MAX_SQRT_PRICE - MIN_SQRT_PRICE) >>
            BigInt(random.int(0, 90))),
      );
    }
    for (const price of prices) {
      expectParity(
        () => legacyTick.tickIdFromSqrtPrice(toBN(price)),
        () => kitTick.tickIdFromSqrtPrice(price),
      );
    }
  });
});

describe("curve_math parity", () => {
  function cases(): [bigint, bigint, bigint, Rounding][] {
    const list: [bigint, bigint, bigint, Rounding][] = [];
    for (let index = 0; index < 1500; index += 1) {
      const lower = mixed(U128_MAX);
      const upper =
        random.int(0, 3) === 0
          ? mixed(U128_MAX)
          : lower + (random.below(U128_MAX) >> BigInt(random.int(0, 127)));
      list.push([lower, upper, mixed(U128_MAX), random.pick(rounds)]);
    }
    for (let index = 0; index < 500; index += 1) {
      const tickA = random.int(MIN_TICK_ID, MAX_TICK_ID);
      const tickB = tickA + random.int(0, 200);
      list.push([
        kitTick.getSqrtPriceFromTickId(tickA),
        kitTick.getSqrtPriceFromTickId(Math.min(tickB, MAX_TICK_ID)),
        u128() >> 20n,
        random.pick(rounds),
      ]);
    }
    return list;
  }
  const all = cases();

  for (const name of [
    "getDeltaAmountXUnchecked",
    "getDeltaAmountX",
    "getDeltaAmountYUnchecked",
    "getDeltaAmountY",
  ] as const) {
    it(name, () => {
      for (const [lower, upper, liquidity, round] of all) {
        expectParity(
          () =>
            legacyCurve[name](toBN(lower), toBN(upper), toBN(liquidity), round),
          () => kitCurve[name](lower, upper, liquidity, round),
        );
      }
    });
  }

  it("getNextSqrtPriceFromInput", () => {
    for (let index = 0; index < 3000; index += 1) {
      const sqrtPrice = mixed(U128_MAX);
      const liquidity = mixed(U128_MAX);
      const amountIn = mixed(U64_MAX);
      const swapForY = random.int(0, 1) === 0;
      expectParity(
        () =>
          legacyCurve.getNextSqrtPriceFromInput(
            toBN(sqrtPrice),
            toBN(liquidity),
            toBN(amountIn),
            swapForY,
          ),
        () =>
          kitCurve.getNextSqrtPriceFromInput(
            sqrtPrice,
            liquidity,
            amountIn,
            swapForY,
          ),
      );
    }
  });

  it("getLiquidityFromAmountX and getLiquidityFromAmountY", () => {
    for (let index = 0; index < 3000; index += 1) {
      const lower = mixed(U128_MAX);
      const upper =
        random.int(0, 3) === 0
          ? mixed(U128_MAX)
          : lower + (random.below(U128_MAX) >> BigInt(random.int(0, 127)));
      const amount = mixed(U64_MAX);
      expectParity(
        () =>
          legacyCurve.getLiquidityFromAmountX(
            toBN(lower),
            toBN(upper),
            toBN(amount),
          ),
        () => kitCurve.getLiquidityFromAmountX(lower, upper, amount),
      );
      expectParity(
        () =>
          legacyCurve.getLiquidityFromAmountY(
            toBN(lower),
            toBN(upper),
            toBN(amount),
          ),
        () => kitCurve.getLiquidityFromAmountY(lower, upper, amount),
      );
    }
  });
});

describe("base_fee_math parity", () => {
  it("getFeeInPeriod", () => {
    for (let index = 0; index < 2000; index += 1) {
      const cliff = mixed(U64_MAX);
      const reduction =
        random.int(0, 5) === 0 ? edge(10000n) : BigInt(random.int(0, 10000));
      const period = random.pick([
        0,
        1,
        2,
        random.int(0, 70000),
        524287,
        524288,
      ]);
      expectParity(
        () =>
          legacyBaseFee.getFeeInPeriod(toBN(cliff), toBN(reduction), period),
        () => kitBaseFee.getFeeInPeriod(cliff, reduction, period),
      );
    }
  });

  it("baseFeeNumeratorByPeriod", () => {
    for (let index = 0; index < 2000; index += 1) {
      const linear = random.int(0, 1) === 0;
      const cliff = mixed(U64_MAX);
      const reduction = linear
        ? mixed(U64_MAX) >> 20n
        : BigInt(random.int(0, 10000));
      const period = random.pick([
        0,
        1,
        random.int(0, 70000),
        random.int(0, 300),
      ]);
      expectParity(
        () =>
          legacyBaseFee.baseFeeNumeratorByPeriod(
            linear,
            toBN(cliff),
            toBN(reduction),
            period,
          ),
        () =>
          kitBaseFee.baseFeeNumeratorByPeriod(linear, cliff, reduction, period),
      );
    }
  });

  it("pow", () => {
    for (let index = 0; index < 3000; index += 1) {
      const base =
        random.int(0, 3) === 0
          ? mixed(U128_MAX)
          : (1n << 64n) - BigInt(random.int(0, 20000)) * 1000n;
      const exp = random.pick([
        0,
        1,
        -1,
        random.int(-600000, 600000),
        random.int(-300, 300),
        524287,
        -524287,
        524288,
      ]);
      expectParity(
        () => legacyBaseFee.pow(toBN(base), exp),
        () => kitBaseFee.pow(base, exp),
      );
    }
  });
});

describe("fee_sharing_math parity", () => {
  it("calculateSharedAmounts", () => {
    for (let index = 0; index < 3000; index += 1) {
      const amount = mixed(U64_MAX);
      const denominator = mixed(U64_MAX);
      const numerator =
        random.int(0, 4) === 0
          ? 0n
          : random.int(0, 1) === 0
            ? denominator
            : mixed(U64_MAX);
      const rounding = random.pick(rounds);
      expectParity(
        () =>
          legacySharing.calculateSharedAmounts(
            toBN(amount),
            toBN(numerator),
            toBN(denominator),
            rounding,
          ),
        () =>
          kitSharing.calculateSharedAmounts(
            amount,
            numerator,
            denominator,
            rounding,
          ),
      );
    }
  });

  it("getExcludedFeeAmount and getIncludedFeeAmount", () => {
    for (let index = 0; index < 3000; index += 1) {
      const fee = random.pick([
        0n,
        1n,
        10n ** 9n,
        99n * 10n ** 7n,
        10n ** 9n - 1n,
        10n ** 9n + 1n,
        mixed(U64_MAX),
        BigInt(random.int(0, 1_000_000_000)),
      ]);
      const amount = mixed(U64_MAX);
      expectParity(
        () => legacySharing.getExcludedFeeAmount(toBN(fee), toBN(amount)),
        () => kitSharing.getExcludedFeeAmount(fee, amount),
      );
      expectParity(
        () => legacySharing.getIncludedFeeAmount(toBN(fee), toBN(amount)),
        () => kitSharing.getIncludedFeeAmount(fee, amount),
      );
    }
  });

  it("splitFees", () => {
    for (let index = 0; index < 3000; index += 1) {
      const filled = {
        amountIn: mixed(U64_MAX),
        amountLeft: u64(),
        outAmount: mixed(U64_MAX),
        mmAmountIn: mixed(U64_MAX),
        mmAmountOut: mixed(U64_MAX),
        processedOrderAmountOut: random.int(0, 2) === 0 ? 0n : u64(),
        openOrderAmountOut: random.int(0, 2) === 0 ? 0n : u64(),
        nextSqrtPrice: u128(),
      };
      if (random.int(0, 1) === 0) {
        filled.mmAmountIn = random.below(filled.amountIn);
        filled.mmAmountOut = random.below(filled.outAmount);
      }
      const setting = {
        feesOnInput: random.int(0, 1) === 0,
        feesOnTokenX: random.int(0, 1) === 0,
        hasReferral: random.int(0, 1) === 0,
        hasPartner: random.int(0, 1) === 0,
        mmProtocolFeeBps: random.pick([
          0,
          1,
          2000,
          10000,
          random.int(0, 12000),
        ]),
        limitOrderProtocolFeeBps: random.pick([
          0,
          1,
          2000,
          10000,
          random.int(0, 12000),
        ]),
        partnerFeeBps: random.int(0, 10000),
      };
      const fee = mixed(U64_MAX);
      expectParity(
        () =>
          legacySharing.splitFees(toBN(fee), setting, {
            amountIn: toBN(filled.amountIn),
            amountLeft: toBN(filled.amountLeft),
            outAmount: toBN(filled.outAmount),
            mmAmountIn: toBN(filled.mmAmountIn),
            mmAmountOut: toBN(filled.mmAmountOut),
            processedOrderAmountOut: toBN(filled.processedOrderAmountOut),
            openOrderAmountOut: toBN(filled.openOrderAmountOut),
            nextSqrtPrice: toBN(filled.nextSqrtPrice),
          }),
        () => kitSharing.splitFees(fee, setting, filled),
      );
    }
  });
});

describe("dynamic_fee_math parity", () => {
  function dynamicConfig() {
    return {
      maxVolatilityAccumulator: random.pick([
        0,
        1,
        100000,
        random.int(0, 0xffffff),
        0x3ffffff,
      ]),
      variableFeeControl: random.pick([
        0,
        1,
        random.int(0, 0xffffff),
        0xffffffff,
      ]),
      filterPeriod: random.pick([0, 1, 30, random.int(0, 65535)]),
      decayPeriod: random.pick([0, 1, 600, random.int(0, 65535)]),
      reductionFactor: random.pick([0, 5000, 10000, random.int(0, 65535)]),
      minDeltaTickForSignificantSwap: random.int(0, 65535),
      initialized: random.pick([0, 0, 1, 2]),
      padding0: new Array<number>(15).fill(0),
    };
  }

  function kitConfig(config: ReturnType<typeof dynamicConfig>) {
    return { ...config, padding0: Uint8Array.from(config.padding0) };
  }

  function timestamp(): bigint {
    return random.pick([
      0n,
      1n,
      1_700_000_000n,
      BigInt(random.int(0, 2_000_000_000)),
      (1n << 63n) - 1n,
    ]);
  }

  it("isDynamicFeeEnabled", () => {
    for (let index = 0; index < 200; index += 1) {
      const config = dynamicConfig();
      expectParity(
        () => legacyDynamic.isDynamicFeeEnabled(config),
        () => kitDynamic.isDynamicFeeEnabled(kitConfig(config)),
      );
    }
  });

  it("updateReferences", () => {
    for (let index = 0; index < 3000; index += 1) {
      const config = dynamicConfig();
      const last = timestamp();
      const significant =
        random.int(0, 4) === 0
          ? timestamp()
          : last + BigInt(random.int(-50, 3000));
      const state = {
        sqrtPriceReference: mixed(U128_MAX),
        lastSignificantSwapTimestamp: significant < 0n ? 0n : significant,
        lastReferenceTimestamp: last,
        volatilityAccumulator: random.pick([
          0,
          1,
          random.int(0, 0xffffff),
          0xffffffff,
        ]),
        volatilityReference: random.int(0, 0xffffff),
      };
      const current =
        random.int(0, 3) === 0
          ? timestamp()
          : last + BigInt(random.int(-100, 5000));
      const currentSqrtPrice = mixed(U128_MAX);
      const legacyState = {
        ...state,
        sqrtPriceReference: toBN(state.sqrtPriceReference),
        lastSignificantSwapTimestamp: toBN(state.lastSignificantSwapTimestamp),
        lastReferenceTimestamp: toBN(state.lastReferenceTimestamp),
      };
      const kitState = { ...state };
      expectParity(
        () => {
          legacyDynamic.updateReferences(
            legacyState,
            toBN(currentSqrtPrice),
            toBN(current),
            config,
          );
          return legacyState;
        },
        () => {
          kitDynamic.updateReferences(
            kitState,
            currentSqrtPrice,
            current,
            kitConfig(config),
          );
          return kitState;
        },
      );
    }
  });

  it("updateVolatilityAccumulator", () => {
    for (let index = 0; index < 3000; index += 1) {
      const config = dynamicConfig();
      const state = {
        sqrtPriceReference: mixed(U128_MAX),
        lastSignificantSwapTimestamp: 0n,
        lastReferenceTimestamp: 0n,
        volatilityAccumulator: random.int(0, 0xffffff),
        volatilityReference: random.int(0, 0xffffff),
      };
      const sqrtPrice =
        random.int(0, 1) === 0
          ? mixed(U128_MAX)
          : state.sqrtPriceReference +
            random.below(state.sqrtPriceReference >> 8n);
      const legacyState = {
        ...state,
        sqrtPriceReference: toBN(state.sqrtPriceReference),
        lastSignificantSwapTimestamp: toBN(0n),
        lastReferenceTimestamp: toBN(0n),
      };
      const kitState = { ...state };
      expectParity(
        () => {
          legacyDynamic.updateVolatilityAccumulator(
            legacyState,
            toBN(sqrtPrice),
            config,
          );
          return legacyState;
        },
        () => {
          kitDynamic.updateVolatilityAccumulator(
            kitState,
            sqrtPrice,
            kitConfig(config),
          );
          return kitState;
        },
      );
    }
  });

  it("volatilityAccumulatorForPriceChange", () => {
    const inputs: number[] = [0, -1, 10001, 10000.5, NaN, Infinity, 1e9];
    for (let bps = 1; bps <= 10000; bps += 1) {
      inputs.push(bps);
    }
    for (const bps of inputs) {
      expectParity(
        () => legacyDynamic.volatilityAccumulatorForPriceChange(bps),
        () => kitDynamic.volatilityAccumulatorForPriceChange(bps),
      );
    }
  });

  it("variableFeeControlForCap", () => {
    for (let index = 0; index < 3000; index += 1) {
      const cap =
        random.int(0, 5) === 0 ? edge(U64_MAX) : random.below(1_000_000_000n);
      const accumulator = random.pick([
        0,
        1,
        2,
        0xffffff,
        0x1000000,
        -1,
        1.5,
        random.int(1, 0xffffff),
        random.int(1, 100000),
      ]);
      expectParity(
        () => legacyDynamic.variableFeeControlForCap(toBN(cap), accumulator),
        () => kitDynamic.variableFeeControlForCap(cap, accumulator),
      );
    }
    expectParity(
      () => legacyDynamic.variableFeeControlForCap(toBN(-1n), 5),
      () => kitDynamic.variableFeeControlForCap(-1n, 5),
    );
  });

  it("calculateTradingFeeNumerator", () => {
    for (let index = 0; index < 3000; index += 1) {
      const control = random.pick([0, 1, random.int(0, 0xffffff), 0xffffffff]);
      const accumulator = random.pick([
        0,
        1,
        random.int(0, 0xffffff),
        0xffffffff,
      ]);
      expectParity(
        () => legacyDynamic.calculateTradingFeeNumerator(control, accumulator),
        () => kitDynamic.calculateTradingFeeNumerator(control, accumulator),
      );
    }
  });

  it("getTotalTradingFeeNumerator", () => {
    for (let index = 0; index < 3000; index += 1) {
      const mode = random.int(0, 5);
      const data = new Array<number>(31).fill(0);
      const cliff =
        random.int(0, 3) === 0
          ? mixed(U64_MAX)
          : BigInt(random.int(100_000, 990_000_000));
      for (let byte = 0; byte < 8; byte += 1) {
        data[byte] = Number((cliff >> BigInt(8 * byte)) & 0xffn);
      }
      const other =
        random.int(0, 3) === 0 ? mixed(U64_MAX) : BigInt(random.int(0, 100000));
      for (let byte = 8; byte < 16; byte += 1) {
        data[byte] = Number((other >> BigInt(8 * (byte - 8))) & 0xffn);
      }
      for (let byte = 16; byte < 31; byte += 1) {
        data[byte] =
          random.int(0, 20) === 0
            ? random.int(0, 255)
            : byte < 24
              ? random.int(0, 3)
              : 0;
      }
      data[24] = random.int(0, 20);
      data[25] = 0;
      const config = dynamicConfig();
      const feeConfig = {
        baseFee: { baseFeeMode: mode, data },
        dynamicFee: config,
      };
      const kitFeeConfig = {
        baseFee: { baseFeeMode: mode, data: Uint8Array.from(data) },
        dynamicFee: kitConfig(config),
      };
      const state = {
        sqrtPriceReference: mixed(U128_MAX),
        lastSignificantSwapTimestamp: 0n,
        lastReferenceTimestamp: 0n,
        volatilityAccumulator: random.pick([0, 1, random.int(0, 0xffffff)]),
        volatilityReference: 0,
      };
      const currentPoint = timestamp();
      const activationPoint =
        random.int(0, 2) === 0
          ? timestamp()
          : currentPoint - BigInt(random.int(0, 100));
      const initSqrtPrice = mixed(U128_MAX);
      const currentSqrtPrice =
        random.int(0, 1) === 0
          ? mixed(U128_MAX)
          : initSqrtPrice + random.below(initSqrtPrice >> 2n);
      expectParity(
        () =>
          legacyDynamic.getTotalTradingFeeNumerator(
            feeConfig,
            {
              ...state,
              sqrtPriceReference: toBN(state.sqrtPriceReference),
              lastSignificantSwapTimestamp: toBN(0n),
              lastReferenceTimestamp: toBN(0n),
            },
            toBN(currentPoint),
            toBN(activationPoint),
            toBN(initSqrtPrice),
            toBN(currentSqrtPrice),
          ),
        () =>
          kitDynamic.getTotalTradingFeeNumerator(
            kitFeeConfig,
            state,
            currentPoint,
            activationPoint,
            initSqrtPrice,
            currentSqrtPrice,
          ),
      );
    }
  });
});
