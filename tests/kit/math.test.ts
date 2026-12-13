import { describe, expect, it } from "vitest";
import {
  getLiquidityFromAmounts,
  getSqrtPriceFromTickId,
  LIMIT_ORDER_PROTOCOL_FEE_BPS,
  MAX_SQRT_PRICE,
  MAX_TICK_ID,
  MIN_SQRT_PRICE,
  MIN_TICK_ID,
  MM_PROTOCOL_FEE_BPS,
  PoolErrorCode,
  Rounding,
  tickIdFromSqrtPrice,
} from "../../src/kit";
import {
  calculateSharedAmounts,
  getLiquidityFromAmountX,
  getLiquidityFromAmountY,
  splitFees,
} from "../../src/kit/math";
import { getProtocolFeeSharingResult } from "../../src/kit/quote";
import { SQRT_PRICE_ONE } from "./helpers";

// [tick, sqrtPrice(tick), sqrtPrice(-tick)].
const EXACT_BIT_VALUES: [number, string, string][] = [
  [0, "18446744073709551616", "18446744073709551616"],
  [1, "18447666387855959850", "18445821805675392311"],
  [2, "18448588748116922571", "18444899583751176498"],
  [4, "18450433606991734263", "18443055278223354162"],
  [8, "18454123878217468680", "18439367220385604838"],
  [16, "18461506635090006701", "18431993317065449817"],
  [32, "18476281010653910144", "18417254355718160513"],
  [64, "18505865242158250041", "18387811781193591352"],
  [128, "18565175891880433522", "18329067761203520168"],
  [256, "18684368066214940582", "18212142134806087854"],
  [512, "18925053041275764671", "17980523815641551639"],
  [1024, "19415764168677886926", "17526086738831147013"],
  [2048, "20435687552633177494", "16651378430235024244"],
  [4096, "22639080592224303007", "15030750278693429944"],
  [8192, "27784196929998399742", "12247334978882834399"],
  [16384, "41848122137994986128", "8131365268884726200"],
  [32768, "94936283578220370716", "3584323654723342297"],
  [65536, "488590176327622479860", "696457651847595233"],
  [131072, "12941056668319229769860", "26294789957452057"],
  [262144, "9078618265828848800676189", "37481735321082"],
];

describe("tick math", () => {
  it("round-trips tick 0 at Q64.64 one", () => {
    expect(getSqrtPriceFromTickId(0).toString()).toBe(
      SQRT_PRICE_ONE.toString(),
    );
    expect(tickIdFromSqrtPrice(SQRT_PRICE_ONE)).toBe(0);
  });

  it("rounds down between ticks", () => {
    expect(tickIdFromSqrtPrice(SQRT_PRICE_ONE + 1n)).toBe(0);
    expect(tickIdFromSqrtPrice(SQRT_PRICE_ONE - 1n)).toBe(-1);
  });

  it("rejects prices outside the supported range", () => {
    expect(() => tickIdFromSqrtPrice(MIN_SQRT_PRICE - 1n)).toThrow(
      expect.objectContaining({ code: PoolErrorCode.InvalidParameters }),
    );
    expect(() => tickIdFromSqrtPrice(MAX_SQRT_PRICE + 1n)).toThrow(
      expect.objectContaining({ code: PoolErrorCode.InvalidParameters }),
    );
  });

  it("rejects tick ids outside the tick bounds", () => {
    expect(getSqrtPriceFromTickId(MIN_TICK_ID)).toBe(MIN_SQRT_PRICE);
    expect(getSqrtPriceFromTickId(MAX_TICK_ID)).toBe(MAX_SQRT_PRICE);
    expect(tickIdFromSqrtPrice(MIN_SQRT_PRICE)).toBe(MIN_TICK_ID);
    expect(tickIdFromSqrtPrice(MAX_SQRT_PRICE)).toBe(MAX_TICK_ID);
    // 524288 is 2^19, which the conversion would read as tick 0.
    for (const tickId of [MIN_TICK_ID - 1, MAX_TICK_ID + 1, 524288, 0.5]) {
      expect(() => getSqrtPriceFromTickId(tickId)).toThrow(
        expect.objectContaining({ code: PoolErrorCode.InvalidParameters }),
      );
    }
  });

  it("is monotonic around zero", () => {
    const minusOne = getSqrtPriceFromTickId(-1);
    const zero = getSqrtPriceFromTickId(0);
    const plusOne = getSqrtPriceFromTickId(1);
    expect(minusOne).toBeLessThan(zero);
    expect(zero).toBeLessThan(plusOne);
    expect(tickIdFromSqrtPrice(minusOne)).toBe(-1);
    expect(tickIdFromSqrtPrice(plusOne)).toBe(1);
  });

  it("matches known boundary ticks", () => {
    expect(tickIdFromSqrtPrice(MIN_SQRT_PRICE)).toBe(MIN_TICK_ID);
    expect(tickIdFromSqrtPrice(MAX_SQRT_PRICE)).toBe(MAX_TICK_ID);
  });

  it("matches the program's exact per-bit sqrt prices", () => {
    for (const [tick, expectedPositive, expectedNegative] of EXACT_BIT_VALUES) {
      expect(getSqrtPriceFromTickId(tick).toString()).toBe(expectedPositive);
      expect(getSqrtPriceFromTickId(-tick).toString()).toBe(expectedNegative);
    }
  });

  it("round-trips tickIdFromSqrtPrice at the per-bit boundaries", () => {
    for (const [boundary] of EXACT_BIT_VALUES) {
      for (const tick of boundary === 0 ? [0] : [boundary, -boundary]) {
        const sqrtPrice = getSqrtPriceFromTickId(tick);
        expect(tickIdFromSqrtPrice(sqrtPrice)).toBe(tick);
        expect(tickIdFromSqrtPrice(sqrtPrice + 1n)).toBe(tick);
        expect(tickIdFromSqrtPrice(sqrtPrice - 1n)).toBe(tick - 1);
      }
    }
  });
});

describe("liquidity math", () => {
  it("uses the binding side when the current tick is in range", () => {
    const maxTokenX = 50_000n;
    const maxTokenY = 30_000n;
    const tickLowerId = -128;
    const tickUpperId = 128;

    const liquidityX = getLiquidityFromAmountX(
      SQRT_PRICE_ONE,
      getSqrtPriceFromTickId(tickUpperId),
      maxTokenX,
    );
    const liquidityY = getLiquidityFromAmountY(
      getSqrtPriceFromTickId(tickLowerId),
      SQRT_PRICE_ONE,
      maxTokenY,
    );
    const liquidity = getLiquidityFromAmounts({
      maxTokenX,
      maxTokenY,
      tickLowerId,
      tickUpperId,
      tickCurrentId: 0,
      currentSqrtPrice: SQRT_PRICE_ONE,
    });

    expect(liquidityX).not.toBeNull();
    expect(liquidityY).not.toBeNull();
    expect(liquidityY!).toBeLessThan(liquidityX!);
    expect(liquidity.toString()).toBe(liquidityY!.toString());
  });
});

describe("fee sharing math", () => {
  it("splits an amount by numerator/denominator", () => {
    const [fee, remainder] = calculateSharedAmounts(
      10_000n,
      1_000n,
      10_000n,
      Rounding.Down,
    );
    expect(fee).toBe(1_000n);
    expect(remainder).toBe(9_000n);
  });

  it("rounds a non-divisible split toward the requested direction", () => {
    const amount = 1_000n;
    const numerator = 333n;
    const denominator = 10_000n;

    const [downFee, downRemainder] = calculateSharedAmounts(
      amount,
      numerator,
      denominator,
      Rounding.Down,
    );
    expect(downFee).toBe(33n);
    expect(downRemainder).toBe(967n);

    const [upFee, upRemainder] = calculateSharedAmounts(
      amount,
      numerator,
      denominator,
      Rounding.Up,
    );
    expect(upFee).toBe(34n);
    expect(upRemainder).toBe(966n);
  });

  it("splits fees up for the mm share and down for the protocol cuts", () => {
    const split = splitFees(
      101n,
      {
        feesOnInput: true,
        feesOnTokenX: true,
        hasReferral: false,
        hasPartner: false,
        mmProtocolFeeBps: 1_000,
        limitOrderProtocolFeeBps: 5_000,
        partnerFeeBps: 0,
      },
      {
        amountIn: 3n,
        amountLeft: 0n,
        outAmount: 2n,
        mmAmountIn: 1n,
        mmAmountOut: 0n,
        processedOrderAmountOut: 0n,
        openOrderAmountOut: 2n,
        nextSqrtPrice: SQRT_PRICE_ONE,
      },
    );

    // totalMmFee = ceil(101 * 1 / 3) = 34, totalLimitOrderFee = 67
    // protocolOnMm = floor(34 * 10%) = 3, protocolOnLimitOrder = floor(67 * 50%) = 33
    expect(split.protocolFeeOnMmFee).toBe(3n);
    expect(split.mmFee).toBe(31n);
    expect(split.protocolFeeOnLimitOrderFee).toBe(33n);
    expect(split.limitOrderFee).toBe(34n);
  });

  it("gives the whole fee to the protocol when nothing was filled", () => {
    const split = splitFees(
      101n,
      {
        feesOnInput: false,
        feesOnTokenX: true,
        hasReferral: false,
        hasPartner: false,
        mmProtocolFeeBps: 1_000,
        limitOrderProtocolFeeBps: 5_000,
        partnerFeeBps: 0,
      },
      {
        amountIn: 101n,
        amountLeft: 0n,
        outAmount: 0n,
        mmAmountIn: 101n,
        mmAmountOut: 0n,
        processedOrderAmountOut: 0n,
        openOrderAmountOut: 0n,
        nextSqrtPrice: SQRT_PRICE_ONE,
      },
    );

    expect(split.protocolFeeOnMmFee).toBe(101n);
    expect(split.mmFee).toBe(0n);
    expect(split.protocolFeeOnLimitOrderFee).toBe(0n);
    expect(split.limitOrderFee).toBe(0n);
  });

  describe("limit order input that rounds down to zero output", () => {
    const TOTAL_FEE = 100_000n;

    function splitAndShare(hasReferral: boolean, mmAmountIn: number) {
      const feeSetting = {
        feesOnInput: true,
        feesOnTokenX: false,
        hasReferral,
        hasPartner: false,
        mmProtocolFeeBps: MM_PROTOCOL_FEE_BPS,
        limitOrderProtocolFeeBps: LIMIT_ORDER_PROTOCOL_FEE_BPS,
        partnerFeeBps: 0,
      };
      const split = splitFees(TOTAL_FEE, feeSetting, {
        amountIn: 100_000n,
        amountLeft: 0n,
        outAmount: BigInt(mmAmountIn),
        mmAmountIn: BigInt(mmAmountIn),
        mmAmountOut: BigInt(mmAmountIn),
        processedOrderAmountOut: 0n,
        openOrderAmountOut: 0n,
        nextSqrtPrice: 0n,
      });
      const sharing = getProtocolFeeSharingResult(
        {
          userPayAmount: 0n,
          userReceiveAmount: 0n,
          amountLeft: 0n,
          mmFee: split.mmFee,
          limitOrderFee: split.limitOrderFee,
          protocolFeeOnMmFee: split.protocolFeeOnMmFee,
          protocolFeeOnLimitOrderFee: split.protocolFeeOnLimitOrderFee,
        },
        feeSetting,
      );
      return { split, sharing };
    }

    it("gives the limit order fee to the protocol in a mixed fill without referral", () => {
      const { split, sharing } = splitAndShare(false, 50_000);

      expect(split.mmFee).toBe(45_000n);
      expect(split.limitOrderFee).toBe(0n);
      expect(sharing.protocolFee).toBe(55_000n);
      expect(sharing.hostFee).toBe(0n);
      expect(sharing.partnerFee).toBe(0n);
    });

    it("keeps the host cut capped at the mm protocol bps in a mixed fill with referral", () => {
      const { split, sharing } = splitAndShare(true, 50_000);

      expect(split.mmFee).toBe(45_000n);
      expect(split.limitOrderFee).toBe(0n);
      expect(sharing.protocolFee).toBe(53_000n);
      expect(sharing.hostFee).toBe(2_000n);
      expect(sharing.partnerFee).toBe(0n);
    });

    it("gives the whole fee to the protocol in a pure limit order fill", () => {
      const { split, sharing } = splitAndShare(false, 0);

      expect(split.mmFee).toBe(0n);
      expect(split.limitOrderFee).toBe(0n);
      expect(sharing.protocolFee).toBe(100_000n);
      expect(sharing.hostFee).toBe(0n);
      expect(sharing.partnerFee).toBe(0n);
    });
  });
});
