import { FEE_DENOMINATOR, MAX_BASIS_POINT } from "../constants";
import { Rounding } from "../types";
import {
  divCeil,
  safeDiv,
  safeMul,
  safeSub,
  tryCastU64,
  U64_MAX,
  U128_MAX,
} from "./safe_math";

export type FeeSetting = {
  feesOnInput: boolean;
  feesOnTokenX: boolean;
  hasReferral: boolean;
  hasPartner: boolean;
  mmProtocolFeeBps: number;
  limitOrderProtocolFeeBps: number;
  partnerFeeBps: number;
};

type SplitFees = {
  mmFee: bigint;
  limitOrderFee: bigint;
  protocolFeeOnLimitOrderFee: bigint;
  protocolFeeOnMmFee: bigint;
};

export type FilledAmountResult = {
  amountIn: bigint;
  amountLeft: bigint;
  outAmount: bigint;
  mmAmountIn: bigint;
  mmAmountOut: bigint;
  processedOrderAmountOut: bigint;
  openOrderAmountOut: bigint;
  nextSqrtPrice: bigint;
};

function hasLimitOrderOut(filledAmountResult: FilledAmountResult): boolean {
  return (
    filledAmountResult.processedOrderAmountOut !== 0n ||
    filledAmountResult.openOrderAmountOut !== 0n
  );
}

export function calculateSharedAmounts(
  amount: bigint,
  numerator: bigint,
  denominator: bigint,
  rounding: Rounding,
): [bigint, bigint] {
  if (numerator === 0n) {
    return [0n, amount];
  }
  if (amount === 0n) {
    return [0n, 0n];
  }

  const prod = safeMul(amount, numerator, U128_MAX);

  const firstAmount =
    rounding === Rounding.Up
      ? tryCastU64(divCeil(prod, denominator))
      : tryCastU64(safeDiv(prod, denominator, U128_MAX));

  const secondAmount = safeSub(amount, firstAmount, U64_MAX);
  return [firstAmount, secondAmount];
}

export function getExcludedFeeAmount(
  tradeFeeNumerator: bigint,
  includedFeeAmount: bigint,
): [bigint, bigint] {
  const prod = safeMul(includedFeeAmount, tradeFeeNumerator, U128_MAX);
  const tradingFee = tryCastU64(divCeil(prod, FEE_DENOMINATOR));
  const excludedFeeAmount = safeSub(includedFeeAmount, tradingFee, U64_MAX);
  return [excludedFeeAmount, tradingFee];
}

export function getIncludedFeeAmount(
  tradeFeeNumerator: bigint,
  excludedFeeAmount: bigint,
): [bigint, bigint] {
  const includedFeeAmount = tryCastU64(
    divCeil(
      safeMul(excludedFeeAmount, FEE_DENOMINATOR, U128_MAX),
      safeSub(FEE_DENOMINATOR, tradeFeeNumerator, U64_MAX),
    ),
  );
  const feeAmount = safeSub(includedFeeAmount, excludedFeeAmount, U64_MAX);
  return [includedFeeAmount, feeAmount];
}

export function splitFees(
  tradingFee: bigint,
  feeSetting: FeeSetting,
  filledAmountResult: FilledAmountResult,
): SplitFees {
  const [mmShare, totalShare] = feeSetting.feesOnInput
    ? [filledAmountResult.mmAmountIn, filledAmountResult.amountIn]
    : [filledAmountResult.mmAmountOut, filledAmountResult.outAmount];

  // A fee numerator high enough to consume the whole input leaves no filled
  // amount to share against, so the protocol takes the fee outright.
  if (totalShare === 0n) {
    return {
      mmFee: 0n,
      limitOrderFee: 0n,
      protocolFeeOnLimitOrderFee: 0n,
      protocolFeeOnMmFee: tradingFee,
    };
  }

  const [totalMmFee, totalLimitOrderFee] = calculateSharedAmounts(
    tradingFee,
    mmShare,
    totalShare,
    Rounding.Up,
  );

  const [protocolFeeOnMmFee, mmFee] = calculateSharedAmounts(
    totalMmFee,
    BigInt(feeSetting.mmProtocolFeeBps),
    BigInt(MAX_BASIS_POINT),
    Rounding.Down,
  );

  // A limit order fill that rounds down to zero output pays no maker, so the
  // protocol takes its fee.
  const [protocolFeeOnLimitOrderFee, limitOrderFee] = hasLimitOrderOut(
    filledAmountResult,
  )
    ? calculateSharedAmounts(
        totalLimitOrderFee,
        BigInt(feeSetting.limitOrderProtocolFeeBps),
        BigInt(MAX_BASIS_POINT),
        Rounding.Down,
      )
    : [totalLimitOrderFee, 0n];

  return {
    mmFee,
    limitOrderFee,
    protocolFeeOnLimitOrderFee,
    protocolFeeOnMmFee,
  };
}
