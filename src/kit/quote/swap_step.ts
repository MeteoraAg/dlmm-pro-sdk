import {
  divCeil,
  downScaleCeil,
  getDeltaAmountX,
  getDeltaAmountXUnchecked,
  getDeltaAmountY,
  getDeltaAmountYUnchecked,
  getNextSqrtPriceFromInput,
  getExcludedFeeAmount,
  getIncludedFeeAmount,
  safeAdd,
  safeDiv,
  safeMul,
  safeShl,
  safeSub,
  splitFees,
  tryCastU64,
  U64_MAX,
  U256_MAX,
  U320_MAX,
  type FeeSetting,
  type FilledAmountResult,
} from "../math";
import { Rounding, type DecodedTick } from "../types";

export type SwapStepResult = {
  includedFeeAmountIn: bigint;
  excludedFeeOutAmount: bigint;
  mmFee: bigint;
  protocolFeeOnMmFee: bigint;
  protocolFeeOnLimitOrderFee: bigint;
  limitOrderFee: bigint;
  nextSqrtPrice: bigint;
  processedOrderAmountOut: bigint;
  openOrderAmountOut: bigint;
};

type LimitOrderSwapAmountFromInput = {
  amountIn: bigint;
  amountLeft: bigint;
  outAmount: bigint;
};

type MarketMakingSwapAmountFromInput = {
  amountIn: bigint;
  amountLeft: bigint;
  outAmount: bigint;
  nextSqrtPrice: bigint;
};

export function isNonZeroLiquidity(tick: DecodedTick): boolean {
  return !(
    tick.liquidityGross === 0n &&
    tick.openOrderAmount === 0n &&
    tick.processedOrderRemainingAmount === 0n
  );
}

export function getPendingLimitOrderAmount(tick: DecodedTick): bigint {
  return safeAdd(
    tick.openOrderAmount,
    tick.processedOrderRemainingAmount,
    U64_MAX,
  );
}

function tickGetAmountInUnchecked(
  sqrtPrice: bigint,
  outAmount: bigint,
  swapForY: boolean,
  rounding: Rounding,
): bigint {
  const price = safeMul(sqrtPrice, sqrtPrice, U256_MAX);
  if (swapForY) {
    const prod = safeShl(outAmount, 128, U256_MAX);
    return rounding === Rounding.Up
      ? divCeil(prod, price)
      : safeDiv(prod, price, U256_MAX);
  }
  const prod = safeMul(price, outAmount, U320_MAX);
  return rounding === Rounding.Up ? downScaleCeil(prod, 128) : prod >> 128n;
}

function tickGetAmountOut(
  amountIn: bigint,
  sqrtPrice: bigint,
  swapForY: boolean,
): bigint {
  const price = safeMul(sqrtPrice, sqrtPrice, U256_MAX);
  if (swapForY) {
    const prod = safeMul(price, amountIn, U320_MAX);
    return tryCastU64(prod >> 128n);
  }
  const prod = safeShl(amountIn, 128, U256_MAX);
  return tryCastU64(safeDiv(prod, price, U256_MAX));
}

function getCurrentLimitOrderAmounts(
  tick: DecodedTick,
  swapForY: boolean,
): [bigint, bigint] {
  const pendingLimitOrderAmount = getPendingLimitOrderAmount(tick);
  if (pendingLimitOrderAmount === 0n) {
    return [0n, 0n];
  }
  const isAsk = tick.limitOrderAskSide === 1;
  if (swapForY !== isAsk) {
    return [tick.openOrderAmount, tick.processedOrderRemainingAmount];
  }
  return [0n, 0n];
}

function calculateFilledLimitOrderAmountExactIn(
  tick: DecodedTick,
  amountIn: bigint,
  totalOutAmount: bigint,
  swapForY: boolean,
): LimitOrderSwapAmountFromInput {
  const totalAmountInUnchecked = tickGetAmountInUnchecked(
    tick.sqrtPrice,
    totalOutAmount,
    swapForY,
    Rounding.Up,
  );
  if (amountIn >= totalAmountInUnchecked) {
    const totalAmountIn = tryCastU64(totalAmountInUnchecked);
    return {
      amountIn: totalAmountIn,
      amountLeft: safeSub(amountIn, totalAmountIn, U64_MAX),
      outAmount: totalOutAmount,
    };
  }
  return {
    amountIn,
    amountLeft: 0n,
    outAmount: tickGetAmountOut(amountIn, tick.sqrtPrice, swapForY),
  };
}

function calculateFilledMarketMakingAmountExactIn(
  amountIn: bigint,
  swapForY: boolean,
  currentSqrtPrice: bigint,
  nextSqrtPrice: bigint,
  currentLiquidity: bigint,
): MarketMakingSwapAmountFromInput {
  if (currentLiquidity === 0n || nextSqrtPrice === currentSqrtPrice) {
    return {
      amountIn: 0n,
      amountLeft: amountIn,
      outAmount: 0n,
      nextSqrtPrice,
    };
  }

  const maxAmountInUnchecked = swapForY
    ? getDeltaAmountXUnchecked(
        nextSqrtPrice,
        currentSqrtPrice,
        currentLiquidity,
        Rounding.Up,
      )
    : getDeltaAmountYUnchecked(
        currentSqrtPrice,
        nextSqrtPrice,
        currentLiquidity,
        Rounding.Up,
      );

  let actualNextSqrtPrice: bigint;
  let actualAmountIn: bigint;
  let amountLeft: bigint;
  if (amountIn >= maxAmountInUnchecked) {
    const maxAmountIn = tryCastU64(maxAmountInUnchecked);
    actualNextSqrtPrice = nextSqrtPrice;
    actualAmountIn = maxAmountIn;
    amountLeft = safeSub(amountIn, maxAmountIn, U64_MAX);
  } else {
    actualNextSqrtPrice = getNextSqrtPriceFromInput(
      currentSqrtPrice,
      currentLiquidity,
      amountIn,
      swapForY,
    );
    actualAmountIn = amountIn;
    amountLeft = 0n;
  }

  const outAmount = swapForY
    ? getDeltaAmountY(
        actualNextSqrtPrice,
        currentSqrtPrice,
        currentLiquidity,
        Rounding.Down,
      )
    : getDeltaAmountX(
        currentSqrtPrice,
        actualNextSqrtPrice,
        currentLiquidity,
        Rounding.Down,
      );

  return {
    amountIn: actualAmountIn,
    amountLeft,
    outAmount,
    nextSqrtPrice: actualNextSqrtPrice,
  };
}

function getFilledAmountResultExactIn(
  tick: DecodedTick,
  amountIn: bigint,
  swapForY: boolean,
  currentSqrtPrice: bigint,
  currentLiquidity: bigint,
): FilledAmountResult {
  const mmResult = calculateFilledMarketMakingAmountExactIn(
    amountIn,
    swapForY,
    currentSqrtPrice,
    tick.sqrtPrice,
    currentLiquidity,
  );

  const mmAmountIn = mmResult.amountIn;
  const mmAmountOut = mmResult.outAmount;

  let processedOrderAmountIn = 0n;
  let processedOrderAmountOut = 0n;
  let openOrderAmountIn = 0n;
  let openOrderAmountOut = 0n;

  if (mmResult.amountLeft > 0n) {
    const [openOrderAmount, processOrderAmount] = getCurrentLimitOrderAmounts(
      tick,
      swapForY,
    );

    if (openOrderAmount !== 0n || processOrderAmount !== 0n) {
      const result = calculateFilledLimitOrderAmountExactIn(
        tick,
        mmResult.amountLeft,
        processOrderAmount,
        swapForY,
      );

      processedOrderAmountIn = result.amountIn;
      processedOrderAmountOut = result.outAmount;
      if (result.amountLeft > 0n) {
        const openResult = calculateFilledLimitOrderAmountExactIn(
          tick,
          result.amountLeft,
          openOrderAmount,
          swapForY,
        );
        openOrderAmountIn = openResult.amountIn;
        openOrderAmountOut = openResult.outAmount;
      }
    }
  }

  const totalAmountIn = safeAdd(
    safeAdd(mmAmountIn, processedOrderAmountIn, U64_MAX),
    openOrderAmountIn,
    U64_MAX,
  );
  const totalAmountOut = safeAdd(
    safeAdd(mmAmountOut, processedOrderAmountOut, U64_MAX),
    openOrderAmountOut,
    U64_MAX,
  );
  const amountLeft = safeSub(amountIn, totalAmountIn, U64_MAX);

  return {
    nextSqrtPrice: mmResult.nextSqrtPrice,
    amountIn: totalAmountIn,
    amountLeft,
    outAmount: totalAmountOut,
    mmAmountIn,
    mmAmountOut,
    processedOrderAmountOut,
    openOrderAmountOut,
  };
}

export function getSwapResultExactIn(
  tick: DecodedTick,
  tradingFeeNumerator: bigint,
  inputAmount: bigint,
  feeSetting: FeeSetting,
  swapForY: boolean,
  currentSqrtPrice: bigint,
  currentLiquidity: bigint,
): SwapStepResult {
  let actualTradingFee = 0n;
  let excludedFeeInputAmount: bigint;
  if (feeSetting.feesOnInput) {
    const [amount, tradingFee] = getExcludedFeeAmount(
      tradingFeeNumerator,
      inputAmount,
    );
    actualTradingFee = tradingFee;
    excludedFeeInputAmount = amount;
  } else {
    excludedFeeInputAmount = inputAmount;
  }

  const filledAmountResult = getFilledAmountResultExactIn(
    tick,
    excludedFeeInputAmount,
    swapForY,
    currentSqrtPrice,
    currentLiquidity,
  );

  const amountLeft = filledAmountResult.amountLeft;
  const outAmount = filledAmountResult.outAmount;

  let includedFeeAmountIn: bigint;
  if (amountLeft > 0n) {
    excludedFeeInputAmount = safeSub(
      excludedFeeInputAmount,
      amountLeft,
      U64_MAX,
    );
    if (feeSetting.feesOnInput) {
      const [amount, tradingFee] = getIncludedFeeAmount(
        tradingFeeNumerator,
        excludedFeeInputAmount,
      );
      actualTradingFee = tradingFee;
      includedFeeAmountIn = amount;
    } else {
      includedFeeAmountIn = excludedFeeInputAmount;
    }
  } else {
    includedFeeAmountIn = inputAmount;
  }

  let excludedFeeOutAmount: bigint;
  if (feeSetting.feesOnInput) {
    excludedFeeOutAmount = outAmount;
  } else {
    const [amount, tradingFee] = getExcludedFeeAmount(
      tradingFeeNumerator,
      outAmount,
    );
    actualTradingFee = tradingFee;
    excludedFeeOutAmount = amount;
  }

  const {
    mmFee,
    limitOrderFee,
    protocolFeeOnMmFee,
    protocolFeeOnLimitOrderFee,
  } = splitFees(actualTradingFee, feeSetting, filledAmountResult);

  return {
    nextSqrtPrice: filledAmountResult.nextSqrtPrice,
    includedFeeAmountIn,
    excludedFeeOutAmount,
    mmFee,
    protocolFeeOnMmFee,
    protocolFeeOnLimitOrderFee,
    limitOrderFee,
    processedOrderAmountOut: filledAmountResult.processedOrderAmountOut,
    openOrderAmountOut: filledAmountResult.openOrderAmountOut,
  };
}

/**
 * The program's `apply_swap_result`, limited to the pending limit-order
 * amounts the swap loop reads back.
 */
export function applySwapResultToTick(
  tick: DecodedTick,
  swapResult: SwapStepResult,
): void {
  if (swapResult.openOrderAmountOut > 0n) {
    tick.processedOrderRemainingAmount = safeSub(
      tick.openOrderAmount,
      swapResult.openOrderAmountOut,
      U64_MAX,
    );
    tick.openOrderAmount = 0n;
  } else if (swapResult.processedOrderAmountOut > 0n) {
    tick.processedOrderRemainingAmount = safeSub(
      tick.processedOrderRemainingAmount,
      swapResult.processedOrderAmountOut,
      U64_MAX,
    );
  }
}
