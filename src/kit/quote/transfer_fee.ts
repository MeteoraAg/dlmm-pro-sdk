import { unwrapOption, type Account } from "@solana/kit";
import type { Mint, TransferFee } from "@solana-program/token-2022";
import { PoolError } from "../errors";
import { minBigInt, tryCastU64, U64_MAX } from "../math/safe_math";

const MAX_FEE_BASIS_POINTS = 10_000;
const ONE_IN_BASIS_POINTS = 10_000n;

/** The mint's transfer fee in force at `epoch`, or `null` without a transfer-fee extension. */
function getEpochFee(
  mint: Account<Mint> | null | undefined,
  epoch: bigint,
): TransferFee | null {
  const config =
    mint &&
    unwrapOption(mint.data.extensions)?.find(
      (extension) => extension.__kind === "TransferFeeConfig",
    );
  if (!config) {
    return null;
  }
  return epoch >= config.newerTransferFee.epoch
    ? config.newerTransferFee
    : config.olderTransferFee;
}

/** Token-2022's fee on `preFeeAmount`: rounded up and capped at the maximum fee. */
function calculateFee(transferFee: TransferFee, preFeeAmount: bigint): bigint {
  const numerator = preFeeAmount * BigInt(transferFee.transferFeeBasisPoints);
  return minBigInt(
    (numerator + ONE_IN_BASIS_POINTS - 1n) / ONE_IN_BASIS_POINTS,
    transferFee.maximumFee,
  );
}

export type TransferFeeAmount = {
  amount: bigint;
  transferFee: bigint;
};

/**
 * Amount that arrives after the mint's Token-2022 transfer fee.
 * Pass the mint account (`fetchMint` of `@solana-program/token-2022`), or
 * `null` for mints without transfer-fee data.
 */
export function calculateTransferFeeExcludedAmount(
  mint: Account<Mint> | null | undefined,
  epoch: bigint,
  transferFeeIncludedAmount: bigint,
): TransferFeeAmount {
  tryCastU64(transferFeeIncludedAmount);
  if (epoch < 0n || epoch > U64_MAX) {
    throw PoolError.typeCastFailed();
  }
  const epochFee = getEpochFee(mint, epoch);
  if (!epochFee) {
    return {
      amount: transferFeeIncludedAmount,
      transferFee: 0n,
    };
  }

  const transferFee = calculateFee(epochFee, transferFeeIncludedAmount);
  const amount = transferFeeIncludedAmount - transferFee;
  if (amount < 0n) {
    throw PoolError.mathOverflow();
  }
  return { amount, transferFee };
}

function calculatePreFeeAmount(
  transferFee: TransferFee,
  postFeeAmount: bigint,
): bigint | null {
  const maximumFee = transferFee.maximumFee;
  const transferFeeBasisPoints = BigInt(transferFee.transferFeeBasisPoints);
  if (transferFeeBasisPoints === 0n) {
    return postFeeAmount;
  }
  if (postFeeAmount === 0n) {
    return 0n;
  }
  const numerator = postFeeAmount * ONE_IN_BASIS_POINTS;
  const denominator = ONE_IN_BASIS_POINTS - transferFeeBasisPoints;
  const rawPreFeeAmount = (numerator + denominator - 1n) / denominator;

  if (rawPreFeeAmount - postFeeAmount >= maximumFee) {
    const preFeeAmount = postFeeAmount + maximumFee;
    return preFeeAmount > U64_MAX ? null : preFeeAmount;
  }
  return rawPreFeeAmount > U64_MAX ? null : rawPreFeeAmount;
}

function calculateInverseFee(
  transferFee: TransferFee,
  postFeeAmount: bigint,
): bigint | null {
  const preFeeAmount = calculatePreFeeAmount(transferFee, postFeeAmount);
  if (preFeeAmount === null) {
    return null;
  }
  return calculateFee(transferFee, preFeeAmount);
}

/**
 * Amount to send so that `transferFeeExcludedAmount` arrives after the mint's
 * Token-2022 transfer fee. Pass the mint account (`fetchMint` of
 * `@solana-program/token-2022`), or `null` for mints without transfer-fee data.
 */
export function calculateTransferFeeIncludedAmount(
  mint: Account<Mint> | null | undefined,
  epoch: bigint,
  transferFeeExcludedAmount: bigint,
): TransferFeeAmount {
  const included = transferFeeIncludedAmountWithinU64(
    mint,
    epoch,
    transferFeeExcludedAmount,
  );
  if (!included) {
    throw PoolError.mathOverflow();
  }
  return included;
}

/** `calculateTransferFeeIncludedAmount`, or `null` where it throws MathOverflow. */
export function transferFeeIncludedAmountWithinU64(
  mint: Account<Mint> | null | undefined,
  epoch: bigint,
  transferFeeExcludedAmount: bigint,
): TransferFeeAmount | null {
  tryCastU64(transferFeeExcludedAmount);
  if (epoch < 0n || epoch > U64_MAX) {
    throw PoolError.typeCastFailed();
  }
  if (transferFeeExcludedAmount === 0n) {
    return { amount: 0n, transferFee: 0n };
  }

  const epochFee = getEpochFee(mint, epoch);
  if (!epochFee) {
    return {
      amount: transferFeeExcludedAmount,
      transferFee: 0n,
    };
  }

  const excludedAmount = transferFeeExcludedAmount;

  let transferFee: bigint;
  if (epochFee.transferFeeBasisPoints === MAX_FEE_BASIS_POINTS) {
    // SPL returns zero for the inverse fee at 100%; use the configured cap.
    transferFee = epochFee.maximumFee;
  } else {
    const inverseFee = calculateInverseFee(epochFee, excludedAmount);
    if (inverseFee === null) {
      return null;
    }
    transferFee = inverseFee;
  }

  const includedAmount = excludedAmount + transferFee;
  if (includedAmount > U64_MAX) {
    return null;
  }

  const transferFeeVerification = calculateFee(epochFee, includedAmount);
  if (transferFee !== transferFeeVerification) {
    return null;
  }

  return {
    amount: includedAmount,
    transferFee,
  };
}
