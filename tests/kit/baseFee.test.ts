import { address, type Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  ActivationType,
  baseFeeParameters,
  BaseFeeMode,
  bpsToFeeNumerator,
  DEFAULT_ADDRESS,
  encodeFixedBaseFeeData,
  encodeMarketCapSchedulerBaseFeeData,
  encodeTimeSchedulerBaseFeeData,
  fixedBaseFeeParameters,
  getBaseFeeNumerator,
  getSqrtPriceFromTickId,
  marketCapSchedulerBaseFeeParameters,
  MAX_TICK_ID,
  MIN_FEE_NUMERATOR,
  PoolErrorCode,
  bondingCurveActivationParameters,
  timeSchedulerBaseFeeParameters,
  type BaseFeeConfig,
  Q64,
} from "../../src/kit";
import {
  ActivationBondingCurveHandler,
  decodePodAlignedActivationBondingCurve,
  decodePodAlignedActivationOpen,
  decodePodAlignedActivationTimeBased,
  encodeBondingCurveActivationData,
  encodeTimeBasedActivationData,
} from "../../src/kit/activation";
import {
  decodePodAlignedFeeMarketCapScheduler,
  decodePodAlignedFeeTimeScheduler,
  decodePodAlignedFixedFee,
  FeeTimeScheduler,
  validateBaseFeeConfig,
} from "../../src/kit/base_fee";
import { alignTickDown } from "../../src/kit/helpers/tick_array";
import { getFeeInPeriod, U64_MAX } from "../../src/kit/math";

const invalidParameters = expect.objectContaining({
  code: PoolErrorCode.InvalidParameters,
});

function baseFeeConfig(
  baseFeeMode: BaseFeeMode,
  data: Uint8Array,
): BaseFeeConfig {
  return { baseFeeMode, data };
}

describe("pod encoders", () => {
  it("rejects negative inputs", () => {
    expect(() => encodeFixedBaseFeeData(-1n)).toThrow(invalidParameters);
    expect(() => encodeFixedBaseFeeData(-1)).toThrow(invalidParameters);
    expect(() =>
      encodeTimeSchedulerBaseFeeData({
        cliffFeeNumerator: 1,
        periodFrequency: -5n,
        reductionFactor: 1,
        numberOfPeriod: 1,
      }),
    ).toThrow(invalidParameters);
    expect(() =>
      encodeMarketCapSchedulerBaseFeeData({
        cliffFeeNumerator: 1,
        reductionFactor: -1,
        sqrtPriceStepBps: 1,
        schedulerExpirationDuration: 1,
        numberOfPeriod: 1,
      }),
    ).toThrow(invalidParameters);
    expect(() =>
      encodeBondingCurveActivationData({ targetIncreaseBps: -1n }),
    ).toThrow(invalidParameters);
  });

  it("rejects values wider than the field", () => {
    expect(() => encodeFixedBaseFeeData(U64_MAX + 1n)).toThrow(
      invalidParameters,
    );
    expect(() =>
      encodeTimeSchedulerBaseFeeData({
        cliffFeeNumerator: 1,
        periodFrequency: 1,
        reductionFactor: 1,
        numberOfPeriod: 0x10000,
      }),
    ).toThrow(invalidParameters);
    expect(() =>
      encodeMarketCapSchedulerBaseFeeData({
        cliffFeeNumerator: 1,
        reductionFactor: 1,
        sqrtPriceStepBps: 0x100000000,
        schedulerExpirationDuration: 1,
        numberOfPeriod: 1,
      }),
    ).toThrow(invalidParameters);
  });

  it("accepts field maxima", () => {
    expect(() => encodeFixedBaseFeeData(U64_MAX)).not.toThrow();
    expect(() =>
      encodeTimeSchedulerBaseFeeData({
        cliffFeeNumerator: U64_MAX,
        periodFrequency: U64_MAX,
        reductionFactor: U64_MAX,
        numberOfPeriod: 0xffff,
      }),
    ).not.toThrow();
  });

  it("rejects time-based activation points wider than 40 bits", () => {
    const inRange = (1n << 40n) - 1n;
    const params = {
      swapPoint: inRange,
      addLiquidityPoint: inRange,
      removeLiquidityPoint: inRange,
    };
    const decoded = decodePodAlignedActivationTimeBased({
      activationMode: 2,
      data: encodeTimeBasedActivationData(params),
    });
    expect({
      swapPoint: decoded.swapPoint,
      addLiquidityPoint: decoded.addLiquidityPoint,
      removeLiquidityPoint: decoded.removeLiquidityPoint,
    }).toEqual({
      swapPoint: inRange,
      addLiquidityPoint: inRange,
      removeLiquidityPoint: inRange,
    });

    expect(() =>
      encodeTimeBasedActivationData({
        ...params,
        swapPoint: 1n << 40n,
      }),
    ).toThrow(invalidParameters);
    expect(() =>
      encodeTimeBasedActivationData({
        ...params,
        swapPoint: 1n << 64n,
      }),
    ).toThrow(invalidParameters);
    expect(() =>
      encodeTimeBasedActivationData({ ...params, swapPoint: -1n }),
    ).toThrow(invalidParameters);
  });
});

describe("pod decoders", () => {
  it("rejects base fee data that is not 31 bytes", () => {
    expect(() =>
      decodePodAlignedFixedFee(
        baseFeeConfig(BaseFeeMode.Fixed, new Uint8Array(30)),
      ),
    ).toThrow(invalidParameters);
    expect(() =>
      decodePodAlignedFeeTimeScheduler(
        baseFeeConfig(BaseFeeMode.TimeSchedulerLinear, new Uint8Array(32)),
      ),
    ).toThrow(invalidParameters);
    expect(() =>
      decodePodAlignedFeeMarketCapScheduler(
        baseFeeConfig(BaseFeeMode.MarketCapSchedulerLinear, new Uint8Array(0)),
      ),
    ).toThrow(invalidParameters);
  });

  it("rejects activation data that is not 15 bytes", () => {
    expect(() =>
      decodePodAlignedActivationOpen({
        activationMode: 0,
        data: new Uint8Array(14),
      }),
    ).toThrow(invalidParameters);
    expect(() =>
      decodePodAlignedActivationBondingCurve({
        activationMode: 1,
        data: new Uint8Array(16),
      }),
    ).toThrow(invalidParameters);
    expect(() =>
      decodePodAlignedActivationTimeBased({
        activationMode: 2,
        data: new Uint8Array(0),
      }),
    ).toThrow(invalidParameters);
  });
});

describe("time scheduler linear parity", () => {
  const config = baseFeeConfig(
    BaseFeeMode.TimeSchedulerLinear,
    encodeTimeSchedulerBaseFeeData({
      cliffFeeNumerator: 400_000_000,
      periodFrequency: 60,
      reductionFactor: 1_366_666,
      numberOfPeriod: 120,
    }),
  );
  const activationPoint = 1000n;

  const fee = (currentPoint: number): bigint =>
    getBaseFeeNumerator(
      config,
      BigInt(currentPoint),
      activationPoint,
      Q64,
      Q64,
    );

  it("validates", () => {
    expect(() => validateBaseFeeConfig(config)).not.toThrow();
  });

  it("matches the program formula", () => {
    expect(fee(1000)).toBe(400000000n);
    expect(fee(1059)).toBe(400000000n);
    expect(fee(1060)).toBe(398633334n);
    expect(fee(1420)).toBe(390433338n);
    expect(fee(8200)).toBe(236000080n);
  });

  it("clamps to number_of_period outside the schedule", () => {
    expect(fee(999)).toBe(236000080n);
    expect(fee(1_000_000)).toBe(236000080n);
  });
});

describe("time scheduler exponential parity", () => {
  const config = baseFeeConfig(
    BaseFeeMode.TimeSchedulerExponential,
    encodeTimeSchedulerBaseFeeData({
      cliffFeeNumerator: 500_000_000,
      periodFrequency: 30,
      reductionFactor: 250,
      numberOfPeriod: 120,
    }),
  );
  const activationPoint = 1000n;

  const fee = (currentPoint: number): bigint =>
    getBaseFeeNumerator(
      config,
      BigInt(currentPoint),
      activationPoint,
      Q64,
      Q64,
    );

  it("validates", () => {
    expect(() => validateBaseFeeConfig(config)).not.toThrow();
  });

  it("matches the program pow vectors", () => {
    expect(fee(1000)).toBe(500000000n);
    expect(fee(1030)).toBe(487500000n);
    expect(fee(1089)).toBe(475312500n);
    expect(fee(1300)).toBe(388164810n);
  });

  it("clamps to number_of_period outside the schedule", () => {
    expect(fee(999)).toBe(23962045n);
    expect(fee(999_999)).toBe(23962045n);
  });

  it("matches getFeeInPeriod vectors directly", () => {
    const cliff = 500_000_000n;
    const reduction = 250n;
    expect(getFeeInPeriod(cliff, reduction, 0)).toBe(500000000n);
    expect(getFeeInPeriod(cliff, reduction, 1)).toBe(487500000n);
    expect(getFeeInPeriod(cliff, reduction, 10)).toBe(388164810n);
    expect(getFeeInPeriod(cliff, reduction, 120)).toBe(23962045n);
  });
});

describe("market cap scheduler parity", () => {
  const activationPoint = 1000n;
  const initSqrtPrice = Q64;

  const linearConfig = baseFeeConfig(
    BaseFeeMode.MarketCapSchedulerLinear,
    encodeMarketCapSchedulerBaseFeeData({
      cliffFeeNumerator: 300_000_000,
      reductionFactor: 2_000_000,
      sqrtPriceStepBps: 100,
      schedulerExpirationDuration: 3600,
      numberOfPeriod: 100,
    }),
  );
  const exponentialConfig = baseFeeConfig(
    BaseFeeMode.MarketCapSchedulerExponential,
    encodeMarketCapSchedulerBaseFeeData({
      cliffFeeNumerator: 300_000_000,
      reductionFactor: 500,
      sqrtPriceStepBps: 100,
      schedulerExpirationDuration: 3600,
      numberOfPeriod: 100,
    }),
  );

  const sqrtPriceAtBps = (bps: number): bigint =>
    (initSqrtPrice * BigInt(10_000 + bps)) / 10_000n;

  const fee = (
    config: BaseFeeConfig,
    currentPoint: number,
    sqrtPrice: bigint,
  ): bigint =>
    getBaseFeeNumerator(
      config,
      BigInt(currentPoint),
      activationPoint,
      initSqrtPrice,
      sqrtPrice,
    );

  it("validates", () => {
    expect(() => validateBaseFeeConfig(linearConfig)).not.toThrow();
    expect(() => validateBaseFeeConfig(exponentialConfig)).not.toThrow();
  });

  it("matches the program formula for the linear path", () => {
    expect(fee(linearConfig, 1000, initSqrtPrice)).toBe(300000000n);
    expect(fee(linearConfig, 1000, initSqrtPrice - 1n)).toBe(300000000n);
    expect(fee(linearConfig, 1000, sqrtPriceAtBps(250))).toBe(296000000n);
    expect(fee(linearConfig, 1000, sqrtPriceAtBps(999))).toBe(282000000n);
    expect(fee(linearConfig, 1000, sqrtPriceAtBps(20_000))).toBe(100000000n);
  });

  it("matches the program formula for the exponential path", () => {
    expect(fee(exponentialConfig, 1000, initSqrtPrice)).toBe(300000000n);
    expect(fee(exponentialConfig, 1000, sqrtPriceAtBps(250))).toBe(270750000n);
    expect(fee(exponentialConfig, 1000, sqrtPriceAtBps(20_000))).toBe(1776158n);
  });

  it("clamps to number_of_period outside the scheduler window", () => {
    expect(fee(linearConfig, 999, initSqrtPrice)).toBe(100000000n);
    expect(fee(linearConfig, 4601, initSqrtPrice)).toBe(100000000n);
    expect(fee(exponentialConfig, 4601, initSqrtPrice)).toBe(1776158n);
  });
});

describe("bonding curve initialize validation", () => {
  const tickSpacing = 10;
  const alignedMaxTickId = alignTickDown(MAX_TICK_ID, tickSpacing);
  const context = (initSqrtPrice: bigint, depositor: Address) => ({
    activationPoint: 0n,
    currentPoint: 0n,
    activationType: ActivationType.Timestamp,
    initSqrtPrice,
    tickSpacing,
    whitelistedAddLiquidity: depositor,
  });
  const whitelistedAddLiquidity = address(
    "4zvTTkbAuNSDv9rnV5DYVHVWvBhrksJzGRdfvyxBiwkX",
  );

  function handler(targetIncreaseBps: number): ActivationBondingCurveHandler {
    return ActivationBondingCurveHandler.fromPoolActivationInfo(
      bondingCurveActivationParameters({ targetIncreaseBps }),
    );
  }

  it("accepts a target below the spacing-aligned max tick price", () => {
    expect(() =>
      handler(10_005).validateInitialize(
        context(getSqrtPriceFromTickId(0), whitelistedAddLiquidity),
      ),
    ).not.toThrow();
  });

  it("rejects a target above the spacing-aligned max tick price", () => {
    // init at the aligned max tick: any increase > 1x overshoots
    expect(() =>
      handler(10_001).validateInitialize(
        context(
          getSqrtPriceFromTickId(alignedMaxTickId),
          whitelistedAddLiquidity,
        ),
      ),
    ).toThrow(invalidParameters);
  });

  it("rejects a default whitelisted depositor, which would strand the pool", () => {
    expect(() =>
      handler(10_005).validateInitialize(
        context(getSqrtPriceFromTickId(0), DEFAULT_ADDRESS),
      ),
    ).toThrow(invalidParameters);
  });
});

describe("bps base fee builders", () => {
  const timeParams = {
    baseFeeMode: BaseFeeMode.TimeSchedulerLinear,
    startingBaseFeeBps: 5000,
    endingBaseFeeBps: 100,
    numberOfPeriod: 10,
    totalDuration: 3600,
  } as const;
  const marketCapParams = {
    baseFeeMode: BaseFeeMode.MarketCapSchedulerLinear,
    startingBaseFeeBps: 1000,
    endingBaseFeeBps: 25,
    numberOfPeriod: 50,
    priceMultiple: 100,
    schedulerExpirationDuration: 86400,
  } as const;
  const errorCode = (fn: () => unknown) =>
    expect(fn).toThrow(
      expect.objectContaining({ code: PoolErrorCode.InvalidBaseFeeMode }),
    );

  it("converts bps to a fee numerator", () => {
    expect(bpsToFeeNumerator(1)).toBe(100_000n);
    expect(bpsToFeeNumerator(10_000)).toBe(1_000_000_000n);
    expect(() => bpsToFeeNumerator(-1)).toThrow(invalidParameters);
    expect(() => bpsToFeeNumerator(0.5)).toThrow(invalidParameters);
  });

  it("dispatches baseFeeParameters by mode", () => {
    expect(
      baseFeeParameters({ baseFeeMode: BaseFeeMode.Fixed, feeBps: 25 }),
    ).toEqual(fixedBaseFeeParameters(25));
    for (const baseFeeMode of [
      BaseFeeMode.TimeSchedulerLinear,
      BaseFeeMode.TimeSchedulerExponential,
    ] as const) {
      const params = { ...timeParams, baseFeeMode };
      expect(baseFeeParameters(params)).toEqual(
        timeSchedulerBaseFeeParameters(params),
      );
    }
    for (const baseFeeMode of [
      BaseFeeMode.MarketCapSchedulerLinear,
      BaseFeeMode.MarketCapSchedulerExponential,
    ] as const) {
      const params = { ...marketCapParams, baseFeeMode };
      expect(baseFeeParameters(params)).toEqual(
        marketCapSchedulerBaseFeeParameters(params),
      );
    }
    errorCode(() => baseFeeParameters({ baseFeeMode: 9 } as never));
  });

  it("builds a fixed fee", () => {
    expect(fixedBaseFeeParameters(25)).toEqual({
      baseFeeMode: BaseFeeMode.Fixed,
      data: encodeFixedBaseFeeData(2_500_000),
    });
    for (const bps of [0, 1.5, 9901]) {
      expect(() => fixedBaseFeeParameters(bps)).toThrow(invalidParameters);
    }
  });

  describe("time scheduler", () => {
    it("builds a linear schedule", () => {
      const baseFee = timeSchedulerBaseFeeParameters(timeParams);
      const inner = decodePodAlignedFeeTimeScheduler(baseFee);
      expect(inner.cliffFeeNumerator).toBe(500_000_000n);
      expect(inner.periodFrequency).toBe(360n);
      expect(inner.reductionFactor).toBe(49_000_000n);
      expect(inner.numberOfPeriod).toBe(10);

      const fee = (point: number) =>
        getBaseFeeNumerator(baseFee, BigInt(point), 1000n, Q64, Q64);
      expect(fee(1000)).toBe(500_000_000n);
      expect(fee(1000 + 3600)).toBe(10_000_000n);
    });

    it("floors the period length", () => {
      const inner = decodePodAlignedFeeTimeScheduler(
        timeSchedulerBaseFeeParameters({
          ...timeParams,
          numberOfPeriod: 3,
          totalDuration: 1000,
        }),
      );
      expect(inner.periodFrequency).toBe(333n);
    });

    it("builds the tightest exponential schedule", () => {
      const baseFee = timeSchedulerBaseFeeParameters({
        ...timeParams,
        baseFeeMode: BaseFeeMode.TimeSchedulerExponential,
        endingBaseFeeBps: 25,
        numberOfPeriod: 100,
      });
      const inner = decodePodAlignedFeeTimeScheduler(baseFee);
      expect(inner.reductionFactor).toBe(516n);
      expect(
        FeeTimeScheduler.fromBaseFeeConfig(baseFee).getBaseFeeNumeratorByPeriod(
          100,
        ),
      ).toBe(2_501_062n);
      expect(
        getFeeInPeriod(
          inner.cliffFeeNumerator,
          inner.reductionFactor + 1n,
          100,
        ),
      ).toBe(2_474_828n);
    });

    it("keeps an exponential schedule ending at 1 bps valid", () => {
      const baseFee = timeSchedulerBaseFeeParameters({
        ...timeParams,
        baseFeeMode: BaseFeeMode.TimeSchedulerExponential,
        startingBaseFeeBps: 100,
        endingBaseFeeBps: 1,
        numberOfPeriod: 50,
      });
      expect(() => validateBaseFeeConfig(baseFee)).not.toThrow();
      const inner = decodePodAlignedFeeTimeScheduler(baseFee);
      expect(inner.reductionFactor).toBe(879n);
      const settled = getFeeInPeriod(
        inner.cliffFeeNumerator,
        inner.reductionFactor,
        50,
      );
      expect(settled).toBe(100_489n);
      expect(settled >= MIN_FEE_NUMERATOR).toBe(true);
    });

    it("rejects invalid schedules", () => {
      const rejects = (overrides: object) =>
        expect(() =>
          timeSchedulerBaseFeeParameters({ ...timeParams, ...overrides }),
        ).toThrow(invalidParameters);
      rejects({ endingBaseFeeBps: 5000 });
      rejects({ startingBaseFeeBps: 50 });
      rejects({ startingBaseFeeBps: 9950 });
      rejects({ numberOfPeriod: 0 });
      rejects({ totalDuration: 9 });
      rejects({
        baseFeeMode: BaseFeeMode.TimeSchedulerExponential,
        startingBaseFeeBps: 2,
        endingBaseFeeBps: 1,
        numberOfPeriod: 65_535,
      });
      errorCode(() =>
        timeSchedulerBaseFeeParameters({
          ...timeParams,
          baseFeeMode: BaseFeeMode.Fixed,
        } as never),
      );
    });
  });

  describe("market cap scheduler", () => {
    it("builds a linear schedule", () => {
      const baseFee = marketCapSchedulerBaseFeeParameters(marketCapParams);
      const inner = decodePodAlignedFeeMarketCapScheduler(baseFee);
      expect(inner.sqrtPriceStepBps).toBe(1800);
      expect(inner.cliffFeeNumerator).toBe(100_000_000n);
      expect(inner.reductionFactor).toBe(1_950_000n);

      const activationPoint = 1000n;
      const fee = (currentPoint: number, sqrtPrice: bigint) =>
        getBaseFeeNumerator(
          baseFee,
          BigInt(currentPoint),
          activationPoint,
          Q64,
          sqrtPrice,
        );
      expect(fee(1000, Q64)).toBe(100_000_000n);
      expect(fee(1000, Q64 * 10n)).toBe(2_500_000n);
      expect(fee(1000 + 86400 + 1, Q64)).toBe(2_500_000n);
    });

    it("builds the tightest exponential schedule", () => {
      const baseFee = marketCapSchedulerBaseFeeParameters({
        ...marketCapParams,
        baseFeeMode: BaseFeeMode.MarketCapSchedulerExponential,
        startingBaseFeeBps: 5000,
        numberOfPeriod: 100,
      });
      const inner = decodePodAlignedFeeMarketCapScheduler(baseFee);
      expect(inner.reductionFactor).toBe(516n);
      expect(inner.sqrtPriceStepBps).toBe(900);
      expect(
        getFeeInPeriod(inner.cliffFeeNumerator, inner.reductionFactor, 100),
      ).toBe(2_501_062n);
      expect(
        getFeeInPeriod(
          inner.cliffFeeNumerator,
          inner.reductionFactor + 1n,
          100,
        ),
      ).toBe(2_474_828n);
    });

    it("rejects invalid schedules", () => {
      const rejects = (overrides: object) =>
        expect(() =>
          marketCapSchedulerBaseFeeParameters({
            ...marketCapParams,
            ...overrides,
          }),
        ).toThrow(invalidParameters);
      rejects({ priceMultiple: 1 });
      rejects({ priceMultiple: 1.0001 });
      rejects({ schedulerExpirationDuration: 0 });
      errorCode(() =>
        marketCapSchedulerBaseFeeParameters({
          ...marketCapParams,
          baseFeeMode: BaseFeeMode.TimeSchedulerLinear,
        } as never),
      );
    });
  });
});
