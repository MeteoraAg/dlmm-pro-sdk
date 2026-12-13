import type { Address } from "@solana/kit";
import { beforeAll, describe, expect, it } from "vitest";
import {
  DlmmProClient,
  MAX_BASIS_POINT,
  MAX_REFERENCE_AGE,
  type Pool,
  type TickRange,
} from "../../src/kit";
import {
  createFundedMarket,
  createSvmRpc,
  defaultStaticConfigArgs,
  DYNAMIC_FEE_PARAMETERS,
  getTokenAmount,
  initializeStaticPool,
  initializeSVM,
  openFundedPosition,
  sendTransaction,
  warpToTime,
  type Market,
} from "./helpers";

const T0 = 1_755_000_000n;
const RANGE: TickRange = { tickLowerId: -300, tickUpperId: 300 };
const SIGNIFICANT_SWAP = 100_000n;
const NEGLIGIBLE_SWAP = 1_000n;

type References = {
  sqrtPriceReference: bigint;
  lastReferenceTimestamp: bigint;
  lastSignificantSwapTimestamp: bigint;
  volatilityReference: number;
};

function references(pool: Pool): References {
  return {
    sqrtPriceReference: pool.variableFee.sqrtPriceReference,
    lastReferenceTimestamp: pool.variableFee.lastReferenceTimestamp,
    lastSignificantSwapTimestamp: pool.variableFee.lastSignificantSwapTimestamp,
    volatilityReference: pool.variableFee.volatilityReference,
  };
}

describe("dynamic fee regimes", () => {
  const svm = initializeSVM();
  const client = new DlmmProClient(createSvmRpc(svm));

  let market: Market;
  let pool: Address;
  let now = T0;

  beforeAll(async () => {
    warpToTime(svm, now);
    market = await createFundedMarket({ svm });
    const configArgs = defaultStaticConfigArgs();
    configArgs.poolFees.dynamicFeeParameter = DYNAMIC_FEE_PARAMETERS;
    pool = await initializeStaticPool(svm, client, market, { configArgs });
    await openFundedPosition(svm, client, market, pool, [RANGE], {
      maxAmount: 2_000_000n,
    });
  });

  function advance(seconds: number) {
    now += BigInt(seconds);
    warpToTime(svm, now);
  }

  async function swapMatchingQuote(inputAmount: bigint, swapForY: boolean) {
    const { quote, tickArrays, tickArrayBitmapExtension } =
      await client.pool.quoteExactIn({
        pool,
        inputAmount,
        swapForY,
        swapper: market.swapper.address,
      });
    expect(quote.amountLeft).toBe(0n);

    const [inAccount, outAccount] = swapForY
      ? [market.swapperTokenX, market.swapperTokenY]
      : [market.swapperTokenY, market.swapperTokenX];
    const inBefore = getTokenAmount(svm, inAccount);
    const outBefore = getTokenAmount(svm, outAccount);
    const before = await client.state.fetchPool(pool);

    const { instructions } = await client.pool.swap({
      pool,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      userTokenIn: inAccount,
      userTokenOut: outAccount,
      user: market.swapper,
      swapForY,
      parameters: {
        inputAmount,
        minimumOutputAmount: quote.transferFeeExcludedOutAmount,
      },
      tickArrays,
      tickArrayBitmapExtension,
    });
    await sendTransaction(svm, instructions, market.swapper);
    const after = await client.state.fetchPool(pool);

    expect({
      paid: inBefore - getTokenAmount(svm, inAccount),
      received: getTokenAmount(svm, outAccount) - outBefore,
      sqrtPrice: after.sqrtPrice,
      tickCurrentId: after.tickCurrentId,
      liquidity: after.liquidity,
      protocolFee:
        after.protocolFeeX -
        before.protocolFeeX +
        (after.protocolFeeY - before.protocolFeeY),
    }).toEqual({
      paid: inputAmount,
      received: quote.transferFeeExcludedOutAmount,
      sqrtPrice: quote.nextSqrtPrice,
      tickCurrentId: quote.nextTickId,
      liquidity: quote.nextLiquidity,
      protocolFee: quote.protocolFee,
    });
    return { quote, before, after };
  }

  it("starts the references on the first swap", async () => {
    const { before, after } = await swapMatchingQuote(SIGNIFICANT_SWAP, true);
    expect(before.variableFee.lastReferenceTimestamp).toBe(0n);
    expect(before.tickCurrentId - after.tickCurrentId).toBeGreaterThanOrEqual(
      DYNAMIC_FEE_PARAMETERS.minDeltaTickForSignificantSwap,
    );
    expect(references(after)).toEqual({
      sqrtPriceReference: before.sqrtPrice,
      lastReferenceTimestamp: now,
      lastSignificantSwapTimestamp: now,
      volatilityReference: 0,
    });
    expect(after.variableFee.volatilityAccumulator).toBeGreaterThan(0);
  });

  it("keeps the references for a second swap at the same time", async () => {
    const { quote, before, after } = await swapMatchingQuote(
      SIGNIFICANT_SWAP,
      true,
    );
    expect(references(after)).toEqual(references(before));
    expect(after.variableFee.volatilityAccumulator).toBeGreaterThan(
      before.variableFee.volatilityAccumulator,
    );
    expect(quote.mmFee > 0n).toBe(true);
  });

  it("records only swaps that move the price by the significant delta", async () => {
    advance(DYNAMIC_FEE_PARAMETERS.filterPeriod - 1);

    const negligible = await swapMatchingQuote(NEGLIGIBLE_SWAP, false);
    expect(
      negligible.after.tickCurrentId - negligible.before.tickCurrentId,
    ).toBeLessThan(DYNAMIC_FEE_PARAMETERS.minDeltaTickForSignificantSwap);
    expect(references(negligible.after)).toEqual(references(negligible.before));

    const significant = await swapMatchingQuote(SIGNIFICANT_SWAP, false);
    expect(references(significant.after)).toEqual({
      ...references(significant.before),
      lastSignificantSwapTimestamp: now,
    });
  });

  it("decays the volatility reference once the filter period has passed since the last significant swap", async () => {
    advance(DYNAMIC_FEE_PARAMETERS.filterPeriod + 1);

    const { before, after } = await swapMatchingQuote(SIGNIFICANT_SWAP, true);
    const decayed = Math.floor(
      (before.variableFee.volatilityAccumulator *
        DYNAMIC_FEE_PARAMETERS.reductionFactor) /
        MAX_BASIS_POINT,
    );
    expect(decayed).toBeGreaterThan(0);
    expect(references(after)).toEqual({
      sqrtPriceReference: before.sqrtPrice,
      lastReferenceTimestamp: now,
      lastSignificantSwapTimestamp: now,
      volatilityReference: decayed,
    });
    expect(after.variableFee.volatilityAccumulator).toBeGreaterThan(decayed);
  });

  it("zeroes the volatility reference once the decay period has passed", async () => {
    advance(DYNAMIC_FEE_PARAMETERS.decayPeriod + 1);

    const { before, after } = await swapMatchingQuote(SIGNIFICANT_SWAP, false);
    expect(before.variableFee.volatilityReference).toBeGreaterThan(0);
    expect(references(after)).toEqual({
      sqrtPriceReference: before.sqrtPrice,
      lastReferenceTimestamp: now,
      lastSignificantSwapTimestamp: now,
      volatilityReference: 0,
    });
  });

  it("resets the references once they are older than the maximum age", async () => {
    advance(Number(MAX_REFERENCE_AGE) + 1);

    const { before, after } = await swapMatchingQuote(SIGNIFICANT_SWAP, true);
    expect(now - before.variableFee.lastReferenceTimestamp).toBe(
      MAX_REFERENCE_AGE + 1n,
    );
    expect(references(after)).toEqual({
      sqrtPriceReference: before.sqrtPrice,
      lastReferenceTimestamp: now,
      lastSignificantSwapTimestamp: now,
      volatilityReference: 0,
    });
  });
});
