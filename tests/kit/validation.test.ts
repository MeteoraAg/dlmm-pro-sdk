import { AccountRole } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  ActivationMode,
  calculateTransferFeeExcludedAmount,
  DEFAULT_ADDRESS,
  deriveStaticConfig,
  deriveTickArray,
  encodePoolExtensions,
  getLiquidityFromAmounts,
  getTokenProgram,
  liquidityBitmap,
  PoolErrorCode,
  positionIndexesFromBitmap,
} from "../../src/kit";
import { validateDynamicFeeParameters } from "../../src/kit/helpers/pool_fees";
import {
  bondingCurveActivationParameters,
  encodeBondingCurveActivationData,
  getActivationHandler,
  openActivationParameters,
  timeBasedActivationParameters,
} from "../../src/kit/activation";
import { getBaseFeeHandler } from "../../src/kit/base_fee";
import { remainingAccountsFromHooks } from "../../src/kit/helpers/remaining_accounts";
import { tickArrayRemainingAccounts } from "../../src/kit/helpers/tick_array";
import { DYNAMIC_FEE_PARAMETERS } from "./helpers";

describe("client-side validation", () => {
  it("rejects remaining-account slices that cannot fit in u8", () => {
    const account = {
      address: DEFAULT_ADDRESS,
      role: AccountRole.READONLY,
    };
    expect(() =>
      remainingAccountsFromHooks({
        transferHookX: Array.from({ length: 256 }, () => account),
      }),
    ).toThrow(
      expect.objectContaining({
        code: PoolErrorCode.InvalidRemainingAccountSlice,
      }),
    );
  });

  it("limits liquidity bitmaps to position slots supported by the program", () => {
    expect(liquidityBitmap([0, 44]).toString(2)).toBe(
      `${"1".padEnd(44, "0")}1`,
    );
    expect(positionIndexesFromBitmap(liquidityBitmap([0, 2, 44]))).toEqual([
      0, 2, 44,
    ]);
    expect(() => liquidityBitmap([])).toThrow(
      expect.objectContaining({ code: PoolErrorCode.InvalidParameters }),
    );
    expect(() => liquidityBitmap([45])).toThrow(
      expect.objectContaining({ code: PoolErrorCode.InvalidParameters }),
    );
    expect(() => liquidityBitmap([1.5])).toThrow(
      expect.objectContaining({ code: PoolErrorCode.InvalidParameters }),
    );
  });

  it("rejects invalid position ranges", async () => {
    await expect(
      tickArrayRemainingAccounts(DEFAULT_ADDRESS, [], 1),
    ).rejects.toThrow();
    await expect(
      tickArrayRemainingAccounts(
        DEFAULT_ADDRESS,
        [{ tickLowerId: 1, tickUpperId: -1 }],
        1,
      ),
    ).rejects.toThrow();
    await expect(
      tickArrayRemainingAccounts(
        DEFAULT_ADDRESS,
        [{ tickLowerId: 1, tickUpperId: 10 }],
        10,
      ),
    ).rejects.toThrow();
  });

  it("rejects dynamic fee parameters the program would refuse", () => {
    expect(() =>
      validateDynamicFeeParameters(DYNAMIC_FEE_PARAMETERS),
    ).not.toThrow();
    for (const overrides of [
      { maxVolatilityAccumulator: -1 },
      { decayPeriod: 0x1_0000 },
      { decayPeriod: 3_601 },
      { reductionFactor: 10_000 },
      { minDeltaTickForSignificantSwap: 0 },
      // The variable fee at the accumulator cap would exceed MAX_FEE_NUMERATOR.
      { maxVolatilityAccumulator: 0xff_ffff, variableFeeControl: 0xff_ffff },
    ]) {
      expect(() =>
        validateDynamicFeeParameters({
          ...DYNAMIC_FEE_PARAMETERS,
          ...overrides,
        }),
      ).toThrow(
        expect.objectContaining({ code: PoolErrorCode.InvalidParameters }),
      );
    }
  });

  it("uses the program's domain errors for invalid mode discriminants", () => {
    expect(() =>
      getBaseFeeHandler({ baseFeeMode: 255, data: new Uint8Array(31) }),
    ).toThrow(
      expect.objectContaining({ code: PoolErrorCode.InvalidBaseFeeMode }),
    );
    expect(() =>
      getActivationHandler({ activationMode: 255, data: new Uint8Array(15) }),
    ).toThrow(
      expect.objectContaining({ code: PoolErrorCode.InvalidActivationAccess }),
    );
  });

  it("rejects unknown token program flags", () => {
    expect(() => getTokenProgram(255)).toThrow(
      expect.objectContaining({ code: PoolErrorCode.TypeCastFailed }),
    );
  });

  it("rejects transfer-fee inputs outside on-chain integer ranges", () => {
    expect(() => calculateTransferFeeExcludedAmount(null, 0n, -1n)).toThrow(
      expect.objectContaining({ code: PoolErrorCode.TypeCastFailed }),
    );
    expect(() => calculateTransferFeeExcludedAmount(null, -1n, 1n)).toThrow(
      expect.objectContaining({ code: PoolErrorCode.TypeCastFailed }),
    );
  });

  it("rejects values that would alias in PDA seeds or the extension bitmask", async () => {
    await expect(deriveStaticConfig(-1)).rejects.toThrow();
    await expect(deriveStaticConfig(1.5)).rejects.toThrow();
    await expect(
      deriveTickArray(DEFAULT_ADDRESS, Number.NaN),
    ).rejects.toThrow();
    expect(() => encodePoolExtensions([32 as never])).toThrow(
      expect.objectContaining({ code: PoolErrorCode.InvalidParameters }),
    );
  });

  it("gates each activation action on the program's predicate", () => {
    const timeBased = getActivationHandler(
      timeBasedActivationParameters({
        swapPoint: 60n,
        addLiquidityPoint: 30n,
        removeLiquidityPoint: 90n,
      }),
    );
    expect(timeBased.canAddLiquidity(29n)).toBe(false);
    expect(timeBased.canAddLiquidity(30n)).toBe(true);
    expect(timeBased.canSwap(30n)).toBe(false);
    expect(timeBased.canSwap(60n)).toBe(true);
    expect(timeBased.canRemoveLiquidity(60n)).toBe(false);
    expect(timeBased.canRemoveLiquidity(90n)).toBe(true);

    const open = getActivationHandler(openActivationParameters());
    expect(open.canSwap(0n)).toBe(true);
    expect(open.canAddLiquidity(0n)).toBe(true);
    expect(open.canRemoveLiquidity(0n)).toBe(true);

    const belowTarget = getActivationHandler(
      bondingCurveActivationParameters({ targetIncreaseBps: 20_000 }),
    );
    expect(belowTarget.canSwap(0n)).toBe(true);
    expect(belowTarget.canAddLiquidity(0n)).toBe(false);
    expect(belowTarget.canRemoveLiquidity(0n)).toBe(false);

    const data = encodeBondingCurveActivationData({
      targetIncreaseBps: 20_000,
    });
    data[0] = 1;
    const reachedTarget = getActivationHandler({
      activationMode: ActivationMode.BondingCurve,
      data,
    });
    expect(reachedTarget.canAddLiquidity(0n)).toBe(true);
    expect(reachedTarget.canRemoveLiquidity(0n)).toBe(true);
  });

  it("uses LiquidityIsZero for empty token budgets", () => {
    expect(() =>
      getLiquidityFromAmounts({
        maxTokenX: 0n,
        maxTokenY: 0n,
        tickLowerId: -1,
        tickUpperId: 1,
        tickCurrentId: 0,
        currentSqrtPrice: 1n << 64n,
      }),
    ).toThrow(expect.objectContaining({ code: PoolErrorCode.LiquidityIsZero }));
  });
});
