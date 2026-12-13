import type { Account, Address } from "@solana/kit";
import type { Mint } from "@solana-program/token-2022";
import { getActivationHandler, getCurrentPoint } from "../activation";
import {
  DEFAULT_ADDRESS,
  HOST_FEE_BPS,
  LIMIT_ORDER_PROTOCOL_FEE_BPS,
  MAX_BASIS_POINT,
  MM_LAUNCH_POOL_PROTOCOL_FEE_BPS,
  MM_PROTOCOL_FEE_BPS,
} from "../constants";
import { PoolError } from "../errors";
import type {
  Pool,
  PoolActivationParameters,
  TickArrayBitmapExtension,
} from "../generated";
import { isSupportExtension } from "../helpers/codec";
import { tickIndexFromId } from "../helpers/tick_array";
import { assertTickIdLimit } from "../helpers/validation";
import {
  calculateSharedAmounts,
  getSqrtPriceFromTickId,
  getTotalTradingFeeNumerator,
  isDynamicFeeEnabled,
  minBigInt,
  safeAdd,
  safeSub,
  tickIdFromSqrtPrice,
  tryCastCollectFeeMode,
  tryCastU128,
  U64_MAX,
  U128_MAX,
  updateReferences,
  updateVolatilityAccumulator,
  type FeeSetting,
  type WorkingVariableFee,
} from "../math";
import {
  CollectFeeMode,
  PoolExtension,
  PoolStatus,
  PoolType,
  Rounding,
  TokenProgramFlags,
  type DecodedTick,
} from "../types";
import { getNonZeroLiquidityNextIndex } from "./bitmap_traversal";
import {
  applySwapResultToTick,
  getPendingLimitOrderAmount,
  getSwapResultExactIn,
  isNonZeroLiquidity,
  type SwapStepResult,
} from "./swap_step";
import {
  calculateTransferFeeExcludedAmount,
  calculateTransferFeeIncludedAmount,
} from "./transfer_fee";

export { tickArraysForSwap } from "./bitmap_traversal";
export {
  calculateTransferFeeExcludedAmount,
  calculateTransferFeeIncludedAmount,
  type TransferFeeAmount,
} from "./transfer_fee";

export type QuoteTickArray = {
  pool: Address;
  tickIndex: number;
  ticks: DecodedTick[];
};

export type QuoteExactInParams = {
  poolAddress: Address;
  pool: Pool;
  /**
   * Pool activation extension (from `decodePoolExtensionsFromData`); required
   * to gate pre-activation swaps when the pool has the ActivationAccess
   * extension, ignored otherwise.
   */
  poolActivation?: PoolActivationParameters | null;
  /**
   * Parsed tick arrays ordered for the traversal like the swap instruction's
   * remaining accounts: descending indices when `swapForY`, ascending
   * otherwise (see `tickArraysForSwap`).
   */
  tickArrays: QuoteTickArray[];
  bitmapExtension?: TickArrayBitmapExtension | null;
  /** Input amount before the input mint's transfer fee. */
  inputAmount: bigint;
  swapForY: boolean;
  hasReferral: boolean;
  /**
   * The swapping wallet; only used to honor the whitelisted-swap bypass
   * during pre-activation.
   */
  swapper?: Address | null;
  currentSlot: bigint;
  currentTimestamp: bigint;
  epoch: bigint;
  /**
   * Input mint account (`fetchMint` of `@solana-program/token-2022`).
   * Required when the input token is Token-2022, otherwise the quote throws
   * `InvalidParameters`; may be `null` for SPL Token mints.
   */
  inputMint?: Account<Mint> | null;
  /** Output mint account; same contract as `inputMint`. */
  outputMint?: Account<Mint> | null;
};

export type QuotePartialFillParams = QuoteExactInParams & {
  /**
   * Tick id the price must not move past, in `MIN_TICK_ID..=MAX_TICK_ID`; it
   * need not be aligned to the tick spacing. `null` fills as far as the tick
   * arrays reach.
   */
  tickIdLimit: number | null;
};

type QuoteOutcome = {
  /** Output the pool sends, before `transferFeeOut`. */
  outAmount: bigint;
  /** Output mint transfer fee on `outAmount`, as `EvtSwap.transferFeeOut`. */
  transferFeeOut: bigint;
  /**
   * What the user receives, as `EvtSwap.amountOut`. The program compares it
   * against `minimumOutputAmount`.
   */
  transferFeeExcludedOutAmount: bigint;
  mmFee: bigint;
  limitOrderFee: bigint;
  protocolFee: bigint;
  hostFee: bigint;
  partnerFee: bigint;
  /** Whether the fees are taken in token X, as `EvtSwap.feesOnTokenX`. */
  feesOnTokenX: boolean;
  nextSqrtPrice: bigint;
  nextTickId: number;
  nextLiquidity: bigint;
  /** Indexes of the tick arrays the traversal touched, in traversal order. */
  consumedTickArrayIndexes: number[];
};

export type QuoteExactInResult = QuoteOutcome & {
  /** Input the pool takes, after `transferFeeIn`. */
  consumedInAmount: bigint;
  /** Input mint transfer fee on `inputAmount`, as `EvtSwap.transferFeeIn`. */
  transferFeeIn: bigint;
  /**
   * Input the pool could not consume: liquidity ran out inside the provided
   * tick arrays. The on-chain swap fails with `NotConsumingFullAmountIn`
   * when this is non-zero.
   */
  amountLeft: bigint;
};

export type QuotePartialFillResult = QuoteOutcome & {
  /**
   * Input taken from the user, before `transferFeeIn`, as `EvtSwap.amountIn`.
   * Zero when the swap only moves the price, or does nothing; the program
   * emits no `EvtSwap` then.
   */
  amountIn: bigint;
  /** Input mint transfer fee on `amountIn`, as `EvtSwap.transferFeeIn`. */
  transferFeeIn: bigint;
  /** Input left with the user, as `EvtSwap.amountLeft`. */
  amountLeft: bigint;
};

type SwapFinalResult = {
  userPayAmount: bigint;
  userReceiveAmount: bigint;
  amountLeft: bigint;
  mmFee: bigint;
  limitOrderFee: bigint;
  protocolFeeOnMmFee: bigint;
  protocolFeeOnLimitOrderFee: bigint;
};

type SwapWithPoolResult = {
  finalResult: SwapFinalResult;
  feeSetting: FeeSetting;
  transferFeeIn: bigint;
  sqrtPrice: bigint;
  tickId: number;
  liquidity: bigint;
  consumedTickArrayIndexes: number[];
};

function isPoolStatusEnabled(poolStatus: number, status: PoolStatus): boolean {
  return (poolStatus & (1 << status)) === 0;
}

function getFeeSetting(
  pool: Pool,
  swapForY: boolean,
  hasReferral: boolean,
): FeeSetting {
  const collectFeeMode = tryCastCollectFeeMode(pool.collectFeeMode);

  let feesOnInput: boolean;
  let feesOnTokenX: boolean;
  if (collectFeeMode === CollectFeeMode.OutputToken) {
    [feesOnInput, feesOnTokenX] = swapForY ? [false, false] : [false, true];
  } else {
    // `OnlyY`: the fee comes out of token Y on whichever side it is.
    [feesOnInput, feesOnTokenX] = swapForY ? [false, false] : [true, false];
  }

  const isLaunchPool = pool.poolType === PoolType.LaunchPool;
  return {
    feesOnInput,
    feesOnTokenX,
    hasReferral,
    hasPartner: pool.poolPartner.partner !== DEFAULT_ADDRESS,
    mmProtocolFeeBps: isLaunchPool
      ? MM_LAUNCH_POOL_PROTOCOL_FEE_BPS
      : MM_PROTOCOL_FEE_BPS,
    limitOrderProtocolFeeBps: LIMIT_ORDER_PROTOCOL_FEE_BPS,
    partnerFeeBps: pool.partnerFeeBps,
  };
}

function validatePoolCanSwap(
  pool: Pool,
  poolActivation: PoolActivationParameters | null | undefined,
  swapper: Address | null | undefined,
  currentPoint: bigint,
): void {
  if (!isPoolStatusEnabled(pool.poolStatus, PoolStatus.Swap)) {
    throw PoolError.invalidActivationAccess();
  }
  if (!isSupportExtension(pool.extensions, PoolExtension.ActivationAccess)) {
    return;
  }
  if (!poolActivation) {
    throw PoolError.invalidParameters(
      "poolActivation is required with the ActivationAccess extension",
    );
  }
  const isWhitelisted = !!swapper && poolActivation.whitelistedSwap === swapper;
  if (isWhitelisted) {
    return;
  }
  for (const info of poolActivation.activations) {
    if (!getActivationHandler(info).canSwap(currentPoint)) {
      throw PoolError.invalidActivationAccess();
    }
  }
}

function applyStepToFinalResult(
  finalResult: SwapFinalResult,
  step: SwapStepResult,
): void {
  finalResult.userPayAmount = safeAdd(
    finalResult.userPayAmount,
    step.includedFeeAmountIn,
    U64_MAX,
  );
  finalResult.userReceiveAmount = safeAdd(
    finalResult.userReceiveAmount,
    step.excludedFeeOutAmount,
    U64_MAX,
  );
  finalResult.amountLeft = safeSub(
    finalResult.amountLeft,
    step.includedFeeAmountIn,
    U64_MAX,
  );
  finalResult.mmFee = safeAdd(finalResult.mmFee, step.mmFee, U64_MAX);
  finalResult.limitOrderFee = safeAdd(
    finalResult.limitOrderFee,
    step.limitOrderFee,
    U64_MAX,
  );
  finalResult.protocolFeeOnMmFee = safeAdd(
    finalResult.protocolFeeOnMmFee,
    step.protocolFeeOnMmFee,
    U64_MAX,
  );
  finalResult.protocolFeeOnLimitOrderFee = safeAdd(
    finalResult.protocolFeeOnLimitOrderFee,
    step.protocolFeeOnLimitOrderFee,
    U64_MAX,
  );
}

export function getProtocolFeeSharingResult(
  finalResult: SwapFinalResult,
  feeSetting: FeeSetting,
): { protocolFee: bigint; hostFee: bigint; partnerFee: bigint } {
  let protocolFee = safeAdd(
    finalResult.protocolFeeOnMmFee,
    finalResult.protocolFeeOnLimitOrderFee,
    U64_MAX,
  );
  let hostFee = 0n;
  if (feeSetting.hasReferral) {
    const totalLimitOrderFee = safeAdd(
      finalResult.limitOrderFee,
      finalResult.protocolFeeOnLimitOrderFee,
      U64_MAX,
    );
    const [virtualProtocolFeeOnLimitOrderFee] = calculateSharedAmounts(
      totalLimitOrderFee,
      BigInt(feeSetting.mmProtocolFeeBps),
      BigInt(MAX_BASIS_POINT),
      Rounding.Down,
    );

    const protocolFeeOnLimitOrderFee = minBigInt(
      virtualProtocolFeeOnLimitOrderFee,
      finalResult.protocolFeeOnLimitOrderFee,
    );

    const totalProtocolFee = safeAdd(
      protocolFeeOnLimitOrderFee,
      finalResult.protocolFeeOnMmFee,
      U64_MAX,
    );

    [hostFee] = calculateSharedAmounts(
      totalProtocolFee,
      BigInt(HOST_FEE_BPS),
      BigInt(MAX_BASIS_POINT),
      Rounding.Down,
    );
    // Subtract host from the FULL protocol fee (mm + full LO cut), not from
    // the host-capped base, so no protocol fee is silently dropped.
    protocolFee = safeSub(protocolFee, hostFee, U64_MAX);
  }

  let partnerFee = 0n;
  if (feeSetting.hasPartner && feeSetting.partnerFeeBps > 0) {
    const [fee, remainingProtocolFee] = calculateSharedAmounts(
      protocolFee,
      BigInt(feeSetting.partnerFeeBps),
      BigInt(MAX_BASIS_POINT),
      Rounding.Down,
    );
    partnerFee = fee;
    protocolFee = remainingProtocolFee;
  }

  return { protocolFee, hostFee, partnerFee };
}

function isNextTickId(
  swapForY: boolean,
  tickId: number,
  tickCurrentId: number,
): boolean {
  return swapForY ? tickCurrentId >= tickId : tickCurrentId < tickId;
}

function isTickInRange(
  swapForY: boolean,
  tickId: number,
  tickIdLimit: number | null,
): boolean {
  if (tickIdLimit === null) {
    return true;
  }
  return swapForY ? tickId >= tickIdLimit : tickId <= tickIdLimit;
}

/**
 * The virtual tick at `tickIdLimit` carries no liquidity, so stepping to it is
 * only safe once every tick array with liquidity up to the limit is loaded.
 * That includes the array holding the limit: the bitmap does not tell where
 * its ticks are.
 */
function isLiquidityBeforeTickIdLimitLoaded(
  pool: Pool,
  swapForY: boolean,
  tickIdLimit: number,
  lastLoadedTickArrayIndex: number | undefined,
  firstTickArrayIndex: number | null,
  bitmapExtension: TickArrayBitmapExtension | null | undefined,
): boolean {
  const nextUnloadedTickArrayIndex =
    lastLoadedTickArrayIndex === undefined
      ? firstTickArrayIndex
      : getNonZeroLiquidityNextIndex(
          pool,
          swapForY,
          swapForY
            ? lastLoadedTickArrayIndex - 1
            : lastLoadedTickArrayIndex + 1,
          bitmapExtension,
        );
  if (nextUnloadedTickArrayIndex === null) {
    return true;
  }
  const tickIdLimitArrayIndex = tickIndexFromId(tickIdLimit, pool.tickSpacing);
  return swapForY
    ? nextUnloadedTickArrayIndex < tickIdLimitArrayIndex
    : nextUnloadedTickArrayIndex > tickIdLimitArrayIndex;
}

/** The program's `Tick::initialize`. */
function initializeTick(tickId: number): DecodedTick {
  return {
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
  };
}

function getSwapCurrentPoint(params: QuoteExactInParams): bigint {
  const { pool, currentSlot, currentTimestamp } = params;
  return getCurrentPoint(pool.activationType, currentSlot, currentTimestamp);
}

function validateSwap(params: QuoteExactInParams): void {
  const {
    poolAddress,
    pool,
    poolActivation,
    bitmapExtension,
    inputAmount,
    swapForY,
    swapper,
    inputMint,
    outputMint,
  } = params;

  if (inputAmount <= 0n) {
    throw PoolError.amountIsZero();
  }
  if (bitmapExtension && bitmapExtension.pool !== poolAddress) {
    throw PoolError.invalidAccount();
  }
  const inputTokenFlag = swapForY ? pool.tokenXFlag : pool.tokenYFlag;
  const outputTokenFlag = swapForY ? pool.tokenYFlag : pool.tokenXFlag;
  const inputMintAddress = swapForY ? pool.tokenXMint : pool.tokenYMint;
  const outputMintAddress = swapForY ? pool.tokenYMint : pool.tokenXMint;
  if (
    (inputTokenFlag === TokenProgramFlags.TokenProgram2022 && !inputMint) ||
    (outputTokenFlag === TokenProgramFlags.TokenProgram2022 && !outputMint) ||
    (inputMint && inputMint.address !== inputMintAddress) ||
    (outputMint && outputMint.address !== outputMintAddress)
  ) {
    throw PoolError.invalidParameters(
      "inputMint and outputMint must match the pool and be set for Token-2022 mints",
    );
  }

  validatePoolCanSwap(
    pool,
    poolActivation,
    swapper,
    getSwapCurrentPoint(params),
  );
}

/**
 * The program's `swap_with_pool` up to its slippage checks. `tickIdLimit` is
 * `null` for an exact-in swap and for a partial fill without a limit.
 */
function swapWithPool(
  params: QuoteExactInParams,
  tickIdLimit: number | null,
): SwapWithPoolResult {
  const {
    poolAddress,
    pool,
    tickArrays,
    bitmapExtension,
    inputAmount,
    swapForY,
    hasReferral,
    currentTimestamp,
    epoch,
    inputMint,
  } = params;

  const currentPoint = getSwapCurrentPoint(params);
  const feeSetting = getFeeSetting(pool, swapForY, hasReferral);

  const { amount: transferFeeExcludedInputAmount, transferFee: transferFeeIn } =
    calculateTransferFeeExcludedAmount(inputMint, epoch, inputAmount);
  if (transferFeeExcludedInputAmount === 0n) {
    throw PoolError.amountIsZero();
  }

  const firstTickArrayIndex = getNonZeroLiquidityNextIndex(
    pool,
    swapForY,
    tickIndexFromId(pool.tickCurrentId, pool.tickSpacing),
    bitmapExtension,
  );
  // Without liquidity in the swap direction, only a move to tickIdLimit is left.
  if (firstTickArrayIndex === null && tickIdLimit === null) {
    throw PoolError.liquidityIsZero();
  }

  const traversal: { tickIndex: number; ticks: DecodedTick[] }[] = [];
  let currentTickIndex = firstTickArrayIndex;
  for (let i = 0; i < tickArrays.length && currentTickIndex !== null; i++) {
    const tickArray = tickArrays[i];
    if (tickArray.tickIndex !== currentTickIndex) {
      continue;
    }
    // Unreached arrays are not checked against the pool.
    if (tickArray.pool !== poolAddress) {
      throw PoolError.invalidTickArray();
    }
    traversal.push({
      tickIndex: tickArray.tickIndex,
      ticks: tickArray.ticks.map((tick) => ({ ...tick })),
    });

    if (i === tickArrays.length - 1) {
      break;
    }

    currentTickIndex = getNonZeroLiquidityNextIndex(
      pool,
      swapForY,
      swapForY ? currentTickIndex - 1 : currentTickIndex + 1,
      bitmapExtension,
    );
  }

  const finalResult: SwapFinalResult = {
    userPayAmount: 0n,
    userReceiveAmount: 0n,
    amountLeft: transferFeeExcludedInputAmount,
    mmFee: 0n,
    limitOrderFee: 0n,
    protocolFeeOnMmFee: 0n,
    protocolFeeOnLimitOrderFee: 0n,
  };

  let currentSqrtPrice = pool.sqrtPrice;
  let currentTickId = pool.tickCurrentId;
  let currentLiquidity = tryCastU128(pool.liquidity);

  const variableFee: WorkingVariableFee = {
    sqrtPriceReference: pool.variableFee.sqrtPriceReference,
    lastSignificantSwapTimestamp: pool.variableFee.lastSignificantSwapTimestamp,
    lastReferenceTimestamp: pool.variableFee.lastReferenceTimestamp,
    volatilityAccumulator: pool.variableFee.volatilityAccumulator,
    volatilityReference: pool.variableFee.volatilityReference,
  };

  if (isDynamicFeeEnabled(pool.feeConfig.dynamicFee)) {
    updateReferences(
      variableFee,
      pool.sqrtPrice,
      currentTimestamp,
      pool.feeConfig.dynamicFee,
    );
    updateVolatilityAccumulator(
      variableFee,
      pool.sqrtPrice,
      pool.feeConfig.dynamicFee,
    );
  }

  // The fee rate is fixed for the whole swap: the program reads it once, from
  // the pool's pre-swap sqrt price, before entering the tick loop.
  const tradingFeeNumerator = getTotalTradingFeeNumerator(
    pool.feeConfig,
    variableFee,
    currentPoint,
    pool.activationPoint,
    pool.initSqrtPrice,
    pool.sqrtPrice,
  );

  const cachedTickCurrentId = pool.tickCurrentId;
  const consumedTickArrayIndexes: number[] = [];

  const swapWithTick = (tick: DecodedTick, feeNumerator: bigint): boolean => {
    const step = getSwapResultExactIn(
      tick,
      feeNumerator,
      finalResult.amountLeft,
      feeSetting,
      swapForY,
      currentSqrtPrice,
      currentLiquidity,
    );

    applyStepToFinalResult(finalResult, step);
    applySwapResultToTick(tick, step);

    if (step.nextSqrtPrice !== tick.sqrtPrice) {
      // Preserve tickCurrentId when no price movement occurs after a downward
      // cross; the sqrt price alone does not record which side was crossed.
      if (step.nextSqrtPrice !== currentSqrtPrice) {
        currentSqrtPrice = step.nextSqrtPrice;
        const nextTickId = tickIdFromSqrtPrice(step.nextSqrtPrice);
        currentTickId = swapForY
          ? Math.max(nextTickId, tick.tickId)
          : Math.min(nextTickId, tick.tickId - 1);
      }
    } else if (
      finalResult.amountLeft === 0n &&
      getPendingLimitOrderAmount(tick) > 0n
    ) {
      // Stop on the boundary without crossing, so the next same-direction
      // swap still fills this tick's limit orders.
      currentSqrtPrice = tick.sqrtPrice;
      currentTickId = swapForY ? tick.tickId : tick.tickId - 1;
    } else {
      currentSqrtPrice = tick.sqrtPrice;

      const signedLiquidityNet = swapForY
        ? -tick.liquidityNet
        : tick.liquidityNet;
      currentTickId = swapForY ? tick.tickId - 1 : tick.tickId;
      currentLiquidity =
        signedLiquidityNet < 0n
          ? safeSub(currentLiquidity, -signedLiquidityNet, U128_MAX)
          : safeAdd(currentLiquidity, signedLiquidityNet, U128_MAX);
    }

    return finalResult.amountLeft === 0n;
  };

  outer: for (const { tickIndex, ticks } of traversal) {
    consumedTickArrayIndexes.push(tickIndex);

    const orderedTicks = swapForY ? [...ticks].reverse() : ticks;
    for (const tick of orderedTicks) {
      if (!isNextTickId(swapForY, tick.tickId, cachedTickCurrentId)) {
        continue;
      }
      if (!isTickInRange(swapForY, tick.tickId, tickIdLimit)) {
        break outer;
      }
      if (!isNonZeroLiquidity(tick)) {
        continue;
      }
      if (swapWithTick(tick, tradingFeeNumerator)) {
        break outer;
      }
    }
  }

  // The loop only stops on initialized ticks, so a virtual tick carries the
  // price the rest of the way to tickIdLimit.
  if (
    tickIdLimit !== null &&
    finalResult.amountLeft !== 0n &&
    isNextTickId(swapForY, tickIdLimit, currentTickId) &&
    isLiquidityBeforeTickIdLimitLoaded(
      pool,
      swapForY,
      tickIdLimit,
      traversal[traversal.length - 1]?.tickIndex,
      firstTickArrayIndex,
      bitmapExtension,
    )
  ) {
    const limitTick = initializeTick(tickIdLimit);
    // Without active liquidity, or with the price already on the limit tick,
    // this step fills nothing and is free. A fee on the input that rounds up to
    // the whole remainder would otherwise be charged instead of refunded.
    const isFreeMove =
      currentLiquidity === 0n || currentSqrtPrice === limitTick.sqrtPrice;
    swapWithTick(limitTick, isFreeMove ? 0n : tradingFeeNumerator);
  }

  return {
    finalResult,
    feeSetting,
    transferFeeIn,
    sqrtPrice: currentSqrtPrice,
    tickId: currentTickId,
    liquidity: currentLiquidity,
    consumedTickArrayIndexes,
  };
}

function quoteOutcome(
  params: QuoteExactInParams,
  swap: SwapWithPoolResult,
): QuoteOutcome {
  const { finalResult, feeSetting } = swap;
  const sharing = getProtocolFeeSharingResult(finalResult, feeSetting);
  const { amount: transferFeeExcludedOutAmount, transferFee: transferFeeOut } =
    calculateTransferFeeExcludedAmount(
      params.outputMint,
      params.epoch,
      finalResult.userReceiveAmount,
    );

  return {
    outAmount: finalResult.userReceiveAmount,
    transferFeeOut,
    transferFeeExcludedOutAmount,
    mmFee: finalResult.mmFee,
    limitOrderFee: finalResult.limitOrderFee,
    protocolFee: sharing.protocolFee,
    hostFee: sharing.hostFee,
    partnerFee: sharing.partnerFee,
    feesOnTokenX: feeSetting.feesOnTokenX,
    nextSqrtPrice: swap.sqrtPrice,
    nextTickId: swap.tickId,
    nextLiquidity: swap.liquidity,
    consumedTickArrayIndexes: swap.consumedTickArrayIndexes,
  };
}

/**
 * Pure snapshot quote. When `amountLeft` is zero, the amounts match `swap`
 * for the same accounts and clock. Inputs are not updated; quote a subsequent
 * swap from fresh account state.
 */
export function quoteExactIn(params: QuoteExactInParams): QuoteExactInResult {
  validateSwap(params);
  const swap = swapWithPool(params, null);

  return {
    consumedInAmount: swap.finalResult.userPayAmount,
    transferFeeIn: swap.transferFeeIn,
    amountLeft: swap.finalResult.amountLeft,
    ...quoteOutcome(params, swap),
  };
}

/**
 * Pure snapshot quote of `swapPartialFill` for the same accounts and clock.
 * Without a `tickIdLimit` it throws `NothingFilled` where the program does.
 * Inputs are not updated; quote a subsequent swap from fresh account state.
 */
export function quotePartialFill(
  params: QuotePartialFillParams,
): QuotePartialFillResult {
  const { pool, inputAmount, swapForY, tickIdLimit } = params;
  assertTickIdLimit(tickIdLimit);
  validateSwap(params);

  // tickIdLimit is already crossed in this direction: the program leaves the
  // pool as is.
  if (
    tickIdLimit !== null &&
    !isNextTickId(swapForY, tickIdLimit, pool.tickCurrentId)
  ) {
    return {
      amountIn: 0n,
      transferFeeIn: 0n,
      amountLeft: inputAmount,
      outAmount: 0n,
      transferFeeOut: 0n,
      transferFeeExcludedOutAmount: 0n,
      mmFee: 0n,
      limitOrderFee: 0n,
      protocolFee: 0n,
      hostFee: 0n,
      partnerFee: 0n,
      feesOnTokenX: getFeeSetting(pool, swapForY, params.hasReferral)
        .feesOnTokenX,
      nextSqrtPrice: pool.sqrtPrice,
      nextTickId: pool.tickCurrentId,
      nextLiquidity: pool.liquidity,
      consumedTickArrayIndexes: [],
    };
  }

  const swap = swapWithPool(params, tickIdLimit);
  const { userPayAmount } = swap.finalResult;
  if (tickIdLimit === null && userPayAmount === 0n) {
    throw PoolError.nothingFilled();
  }

  let amountIn = inputAmount;
  let transferFeeIn = swap.transferFeeIn;
  if (swap.finalResult.amountLeft !== 0n) {
    ({ amount: amountIn, transferFee: transferFeeIn } =
      calculateTransferFeeIncludedAmount(
        params.inputMint,
        params.epoch,
        userPayAmount,
      ));
  }

  return {
    amountIn,
    transferFeeIn,
    amountLeft: safeSub(inputAmount, amountIn, U64_MAX),
    ...quoteOutcome(params, swap),
  };
}
