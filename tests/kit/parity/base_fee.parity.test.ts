import { describe, it } from "vitest";
import * as kit from "../../../src/kit/base_fee";
import * as kitBounds from "../../../src/kit/base_fee/fee_bounds";
import { U64_MAX } from "../../../src/kit/math/safe_math";
import { BaseFeeMode } from "../../../src/kit/types";
import * as legacy from "../../../src/base_fee";
import * as legacyBounds from "../../../src/base_fee/fee_bounds";
import { createRandom, expectParity, toBN } from "../helpers/parity";

const random = createRandom(20260202);
const modes = [0, 1, 2, 3, 4, 5, 255];

function u64(): bigint {
  return random.int(0, 4) === 0
    ? random.pick([0n, 1n, U64_MAX, U64_MAX - 1n, U64_MAX + 1n, -1n])
    : random.uint(64);
}

function small(max: number): number {
  return random.pick([0, 1, max, max + 1, -1, random.int(0, max)]);
}

function rawData(): number[] {
  const data = new Array<number>(31).fill(0);
  const cliff =
    random.int(0, 3) === 0
      ? random.uint(64)
      : BigInt(random.int(100_000, 990_000_000));
  for (let byte = 0; byte < 8; byte += 1) {
    data[byte] = Number((cliff >> BigInt(8 * byte)) & 0xffn);
  }
  for (let byte = 8; byte < 31; byte += 1) {
    data[byte] =
      random.int(0, 2) === 0
        ? random.int(0, 255)
        : byte < 16
          ? random.int(0, 9)
          : 0;
  }
  if (random.int(0, 2) === 0) {
    data[24] = random.int(0, 20);
    data[25] = 0;
  }
  return data;
}

function configs(): { baseFeeMode: number; data: number[] }[] {
  const list = [];
  for (let index = 0; index < 1500; index += 1) {
    const data = rawData();
    if (random.int(0, 2) === 0) {
      data.fill(0, 26);
    }
    list.push({ baseFeeMode: random.pick(modes), data });
  }
  return list;
}

function kitConfig(config: { baseFeeMode: number; data: number[] }) {
  return {
    baseFeeMode: config.baseFeeMode,
    data: Uint8Array.from(config.data),
  };
}

const all = configs();
const points = (): [bigint, bigint, bigint, bigint] => {
  const activation = random.pick([
    0n,
    1000n,
    BigInt(random.int(0, 2_000_000_000)),
  ]);
  const current = activation + BigInt(random.int(-100, 10_000_000));
  const init = random.uint(100) + 1n;
  const price =
    random.int(0, 1) === 0 ? init + random.below(init) : random.uint(100);
  return [current < 0n ? 0n : current, activation, init, price];
};

describe("fee_bps parity", () => {
  it("bpsToFeeNumerator", () => {
    const inputs = [-1, 10001, 0.5, NaN, Infinity];
    for (let bps = 0; bps <= 10000; bps += 1) {
      inputs.push(bps);
    }
    for (const bps of inputs) {
      expectParity(
        () => legacy.bpsToFeeNumerator(bps),
        () => kit.bpsToFeeNumerator(bps),
      );
    }
  });

  it("getSchedulerFeeNumerators", () => {
    for (let index = 0; index < 3000; index += 1) {
      const linear = random.int(0, 1) === 0;
      const start = random.pick([
        0,
        1,
        10000,
        10001,
        random.int(1, 10000),
        random.int(1, 500),
      ]);
      const end = random.pick([
        0,
        1,
        random.int(1, 10000),
        random.int(1, start || 1),
      ]);
      const periods = random.pick([
        0,
        1,
        65535,
        65536,
        random.int(1, 500),
        random.int(1, 65535),
      ]);
      expectParity(
        () => legacy.getSchedulerFeeNumerators(linear, start, end, periods),
        () => kit.getSchedulerFeeNumerators(linear, start, end, periods),
      );
    }
  });
});

describe("fee_bounds parity", () => {
  it("validateFeeBounds", () => {
    for (let index = 0; index < 1000; index += 1) {
      const min = random.pick([0n, 1n, 99_999n, 100_000n, 100_001n, u64()]);
      const max = random.pick([
        0n,
        990_000_000n,
        990_000_001n,
        1_000_000_000n,
        u64(),
      ]);
      expectParity(
        () => legacyBounds.validateFeeBounds(toBN(min), toBN(max)),
        () => kitBounds.validateFeeBounds(min, max),
      );
    }
  });

  it("validateSchedulerFields", () => {
    for (let index = 0; index < 1000; index += 1) {
      const reductionFactor = random.int(0, 3) === 0 ? 0n : random.uint(64);
      const numberOfPeriod = random.pick([0, 1, 100]);
      const padding = new Array<number>(5).fill(0);
      if (random.int(0, 3) === 0) {
        padding[random.int(0, 4)] = random.int(1, 255);
      }
      expectParity(
        () =>
          legacyBounds.validateSchedulerFields({
            reductionFactor: toBN(reductionFactor),
            numberOfPeriod,
            padding,
          }),
        () =>
          kitBounds.validateSchedulerFields({
            reductionFactor,
            numberOfPeriod,
            padding: Uint8Array.from(padding),
          }),
      );
    }
  });
});

describe("fixed_base_fee parity", () => {
  it("encodeFixedBaseFeeData", () => {
    for (let index = 0; index < 500; index += 1) {
      const value = u64();
      const asNumber =
        random.int(0, 1) === 0 && value < 1n << 50n && value >= 0n;
      expectParity(
        () =>
          legacy.encodeFixedBaseFeeData(asNumber ? Number(value) : toBN(value)),
        () => kit.encodeFixedBaseFeeData(asNumber ? Number(value) : value),
      );
    }
    expectParity(
      () => legacy.encodeFixedBaseFeeData(1.5),
      () => kit.encodeFixedBaseFeeData(1.5),
    );
  });

  it("decodePodAlignedFixedFee and FixedBaseFeeHandler", () => {
    for (const config of all) {
      const mode = BaseFeeMode.Fixed;
      const legacyConfig = { ...config, baseFeeMode: mode };
      const kitCfg = kitConfig(legacyConfig);
      expectParity(
        () => legacy.decodePodAlignedFixedFee(legacyConfig),
        () => kit.decodePodAlignedFixedFee(kitCfg),
      );
      expectParity(
        () =>
          legacy.FixedBaseFeeHandler.fromBaseFeeConfig(legacyConfig).validate(),
        () => kit.FixedBaseFeeHandler.fromBaseFeeConfig(kitCfg).validate(),
      );
      const [current, activation, init, price] = points();
      expectParity(
        () =>
          legacy.FixedBaseFeeHandler.fromBaseFeeConfig(
            legacyConfig,
          ).getBaseFeeNumerator(
            toBN(current),
            toBN(activation),
            toBN(init),
            toBN(price),
          ),
        () =>
          kit.FixedBaseFeeHandler.fromBaseFeeConfig(kitCfg).getBaseFeeNumerator(
            current,
            activation,
            init,
            price,
          ),
      );
    }
    for (const length of [0, 30, 32]) {
      const config = {
        baseFeeMode: 0,
        data: new Array<number>(length).fill(1),
      };
      expectParity(
        () => legacy.decodePodAlignedFixedFee(config),
        () => kit.decodePodAlignedFixedFee(kitConfig(config)),
      );
    }
  });

  it("fixedBaseFeeParameters", () => {
    const inputs = [-1, 0, 10001, 0.5, NaN];
    for (let bps = 1; bps <= 10000; bps += 7) {
      inputs.push(bps);
    }
    for (const bps of inputs) {
      expectParity(
        () => legacy.fixedBaseFeeParameters(bps),
        () => kit.fixedBaseFeeParameters(bps),
      );
    }
  });
});

describe("time_scheduler_base_fee parity", () => {
  it("encodeTimeSchedulerBaseFeeData", () => {
    for (let index = 0; index < 1000; index += 1) {
      const cliff = u64();
      const frequency = u64();
      const reduction = u64();
      const numberOfPeriod = small(65535);
      expectParity(
        () =>
          legacy.encodeTimeSchedulerBaseFeeData({
            cliffFeeNumerator: toBN(cliff),
            periodFrequency: toBN(frequency),
            reductionFactor: toBN(reduction),
            numberOfPeriod,
          }),
        () =>
          kit.encodeTimeSchedulerBaseFeeData({
            cliffFeeNumerator: cliff,
            periodFrequency: frequency,
            reductionFactor: reduction,
            numberOfPeriod,
          }),
      );
    }
    expectParity(
      () =>
        legacy.encodeTimeSchedulerBaseFeeData({
          cliffFeeNumerator: 5,
          periodFrequency: 6,
          reductionFactor: 7,
          numberOfPeriod: 8,
        }),
      () =>
        kit.encodeTimeSchedulerBaseFeeData({
          cliffFeeNumerator: 5,
          periodFrequency: 6,
          reductionFactor: 7,
          numberOfPeriod: 8,
        }),
    );
  });

  it("decodePodAlignedFeeTimeScheduler and FeeTimeScheduler", () => {
    for (const config of all) {
      const legacyConfig = {
        ...config,
        baseFeeMode: random.pick([1, 2, 0, 3]),
      };
      const kitCfg = kitConfig(legacyConfig);
      expectParity(
        () => legacy.decodePodAlignedFeeTimeScheduler(legacyConfig),
        () => kit.decodePodAlignedFeeTimeScheduler(kitCfg),
      );
      expectParity(
        () =>
          legacy.FeeTimeScheduler.fromBaseFeeConfig(legacyConfig).validate(),
        () => kit.FeeTimeScheduler.fromBaseFeeConfig(kitCfg).validate(),
      );
      const period = random.pick([0, 1, random.int(0, 100), 65535]);
      expectParity(
        () =>
          legacy.FeeTimeScheduler.fromBaseFeeConfig(
            legacyConfig,
          ).getBaseFeeNumeratorByPeriod(period),
        () =>
          kit.FeeTimeScheduler.fromBaseFeeConfig(
            kitCfg,
          ).getBaseFeeNumeratorByPeriod(period),
      );
      const [current, activation, init, price] = points();
      expectParity(
        () =>
          legacy.FeeTimeScheduler.fromBaseFeeConfig(
            legacyConfig,
          ).getBaseFeeNumerator(
            toBN(current),
            toBN(activation),
            toBN(init),
            toBN(price),
          ),
        () =>
          kit.FeeTimeScheduler.fromBaseFeeConfig(kitCfg).getBaseFeeNumerator(
            current,
            activation,
            init,
            price,
          ),
      );
    }
  });

  it("timeSchedulerBaseFeeParameters", () => {
    for (let index = 0; index < 1500; index += 1) {
      const params = {
        baseFeeMode: random.pick([1, 2, 0, 3]) as
          | BaseFeeMode.TimeSchedulerLinear
          | BaseFeeMode.TimeSchedulerExponential,
        startingBaseFeeBps: random.pick([
          0,
          10000,
          random.int(1, 10000),
          random.int(1, 400),
        ]),
        endingBaseFeeBps: random.pick([
          0,
          1,
          random.int(1, 400),
          random.int(1, 10000),
        ]),
        numberOfPeriod: random.pick([0, 1, random.int(1, 200)]),
        totalDuration: random.pick([
          0,
          1,
          random.int(1, 100000),
          1.5,
          Number.MAX_SAFE_INTEGER,
          Number.MAX_SAFE_INTEGER + 2,
        ]),
      };
      expectParity(
        () => legacy.timeSchedulerBaseFeeParameters(params),
        () => kit.timeSchedulerBaseFeeParameters(params),
      );
    }
  });
});

describe("market_cap_scheduler_base_fee parity", () => {
  it("encodeMarketCapSchedulerBaseFeeData", () => {
    for (let index = 0; index < 1000; index += 1) {
      const cliff = u64();
      const reduction = u64();
      const step = small(0xffffffff);
      const expiration = small(0xffffffff);
      const numberOfPeriod = small(65535);
      expectParity(
        () =>
          legacy.encodeMarketCapSchedulerBaseFeeData({
            cliffFeeNumerator: toBN(cliff),
            reductionFactor: toBN(reduction),
            sqrtPriceStepBps: step,
            schedulerExpirationDuration: expiration,
            numberOfPeriod,
          }),
        () =>
          kit.encodeMarketCapSchedulerBaseFeeData({
            cliffFeeNumerator: cliff,
            reductionFactor: reduction,
            sqrtPriceStepBps: step,
            schedulerExpirationDuration: expiration,
            numberOfPeriod,
          }),
      );
    }
  });

  it("decodePodAlignedFeeMarketCapScheduler and FeeMarketCapScheduler", () => {
    for (const config of all) {
      const legacyConfig = {
        ...config,
        baseFeeMode: random.pick([3, 4, 0, 1]),
      };
      const kitCfg = kitConfig(legacyConfig);
      expectParity(
        () => legacy.decodePodAlignedFeeMarketCapScheduler(legacyConfig),
        () => kit.decodePodAlignedFeeMarketCapScheduler(kitCfg),
      );
      expectParity(
        () =>
          legacy.FeeMarketCapScheduler.fromBaseFeeConfig(
            legacyConfig,
          ).validate(),
        () => kit.FeeMarketCapScheduler.fromBaseFeeConfig(kitCfg).validate(),
      );
      const period = random.pick([0, 1, random.int(0, 100), 65535]);
      expectParity(
        () =>
          legacy.FeeMarketCapScheduler.fromBaseFeeConfig(
            legacyConfig,
          ).getBaseFeeNumeratorByPeriod(period),
        () =>
          kit.FeeMarketCapScheduler.fromBaseFeeConfig(
            kitCfg,
          ).getBaseFeeNumeratorByPeriod(period),
      );
      const [current, activation, init, price] = points();
      expectParity(
        () =>
          legacy.FeeMarketCapScheduler.fromBaseFeeConfig(
            legacyConfig,
          ).getBaseFeeNumerator(
            toBN(current),
            toBN(activation),
            toBN(init),
            toBN(price),
          ),
        () =>
          kit.FeeMarketCapScheduler.fromBaseFeeConfig(
            kitCfg,
          ).getBaseFeeNumerator(current, activation, init, price),
      );
    }
  });

  it("marketCapSchedulerBaseFeeParameters", () => {
    for (let index = 0; index < 1500; index += 1) {
      const params = {
        baseFeeMode: random.pick([3, 4, 0, 1]) as
          | BaseFeeMode.MarketCapSchedulerLinear
          | BaseFeeMode.MarketCapSchedulerExponential,
        startingBaseFeeBps: random.pick([
          0,
          10000,
          random.int(1, 10000),
          random.int(1, 400),
        ]),
        endingBaseFeeBps: random.pick([
          0,
          1,
          random.int(1, 400),
          random.int(1, 10000),
        ]),
        numberOfPeriod: random.pick([0, 1, random.int(1, 200)]),
        priceMultiple: random.pick([
          0,
          1,
          1.0001,
          2,
          10,
          1000,
          NaN,
          Infinity,
          1 + random.int(1, 1000) / 100,
        ]),
        schedulerExpirationDuration: random.pick([
          0, 1, 100000, 0xffffffff, 0x100000000,
        ]),
      };
      expectParity(
        () => legacy.marketCapSchedulerBaseFeeParameters(params),
        () => kit.marketCapSchedulerBaseFeeParameters(params),
      );
    }
  });
});

describe("base_fee index parity", () => {
  it("getBaseFeeHandler, getBaseFeeNumerator and validateBaseFeeConfig", () => {
    for (const config of all) {
      const kitCfg = kitConfig(config);
      expectParity(
        () => legacy.getBaseFeeHandler(config),
        () => kit.getBaseFeeHandler(kitCfg),
      );
      expectParity(
        () => legacy.validateBaseFeeConfig(config),
        () => kit.validateBaseFeeConfig(kitCfg),
      );
      const [current, activation, init, price] = points();
      expectParity(
        () =>
          legacy.getBaseFeeNumerator(
            config,
            toBN(current),
            toBN(activation),
            toBN(init),
            toBN(price),
          ),
        () => kit.getBaseFeeNumerator(kitCfg, current, activation, init, price),
      );
    }
  });

  it("baseFeeParameters", () => {
    const fixed = random.int(1, 10000);
    expectParity(
      () =>
        legacy.baseFeeParameters({
          baseFeeMode: BaseFeeMode.Fixed,
          feeBps: fixed,
        }),
      () =>
        kit.baseFeeParameters({
          baseFeeMode: BaseFeeMode.Fixed,
          feeBps: fixed,
        }),
    );
    for (let index = 0; index < 600; index += 1) {
      const scheduler = {
        startingBaseFeeBps: random.int(1, 400),
        endingBaseFeeBps: random.int(1, 200),
        numberOfPeriod: random.int(1, 100),
        totalDuration: random.int(100, 100000),
        priceMultiple: 1 + random.int(1, 500) / 100,
        schedulerExpirationDuration: random.int(1, 100000),
      };
      for (const baseFeeMode of [
        BaseFeeMode.TimeSchedulerLinear,
        BaseFeeMode.TimeSchedulerExponential,
        BaseFeeMode.MarketCapSchedulerLinear,
        BaseFeeMode.MarketCapSchedulerExponential,
      ] as const) {
        const params = { baseFeeMode, ...scheduler };
        expectParity(
          () => legacy.baseFeeParameters(params),
          () => kit.baseFeeParameters(params),
        );
      }
    }
    const invalid = { baseFeeMode: 9, feeBps: 1 } as unknown as Parameters<
      typeof kit.baseFeeParameters
    >[0];
    expectParity(
      () => legacy.baseFeeParameters(invalid),
      () => kit.baseFeeParameters(invalid),
    );
  });
});
