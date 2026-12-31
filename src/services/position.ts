import type {
  AccountMeta,
  Address,
  Instruction,
  TransactionSigner,
} from "@solana/kit";
import {
  MAX_BASIS_POINT,
  MAX_SQRT_PRICE,
  MIN_SQRT_PRICE,
  POSITION_MAX_RANGE,
} from "../constants";
import { PoolError } from "../errors";
import {
  getAddLiquidityByWeightInstruction,
  getAddLiquidityImbalanceInstruction,
  getAddLiquidityInstruction,
  getClaimFeeInstruction,
  getClosePositionInstruction,
  getExpandPositionInstruction,
  getLockPermanentPositionInstruction,
  getLockVestingPositionInstruction,
  getOpenPositionInstruction,
  getRemoveLiquidityByBpsInstruction,
  getRemoveLiquidityInstruction,
  getRemovePositionInstruction,
  getUpdatePositionDelegatePermissionInstruction,
  type AddLiquidityByWeightParameters,
  type AddLiquidityImbalanceParameters,
  type AddLiquidityImbalanceSlippage,
  type AddLiquidityParameters,
  type LockVestingPositionParameters,
  type Pool,
  type PositionArray,
  type RemoveLiquidityByBpsParameters,
  type RemoveLiquidityParameters,
  type RemovePositionParameters,
  type SqrtPriceSlippage,
  type TickRange,
} from "../generated";
import {
  readClock,
  transferFeeMintReader,
  type TransferFeeMintReader,
} from "../helpers/account_reads";
import { isSupportExtension } from "../helpers/codec";
import {
  liquidityBitmap,
  positionIndexesFromBitmap,
  validateAddLiquidityByWeightParameters,
  validateBitmapLiquidities,
} from "../helpers/liquidity";
import { derivePosition } from "../helpers/pda";
import { MAX_POSITION_DELEGATE_PERMISSION } from "../helpers/permissions";
import {
  getFeeGrowthInside,
  getPendingFees,
  positionTotalLiquidity,
} from "../helpers/position_fees";
import { withRemainingAccounts } from "../helpers/remaining_accounts";
import {
  bitmapExtensionForTickArrays,
  tickArrayIndexesForTickIds,
  tickArrayRemainingAccounts,
  tickArraysForTickIds,
} from "../helpers/tick_array";
import { findNftAccount, getTokenProgram } from "../helpers/token";
import {
  reserveTransferLegs,
  resolveInstructionHooks,
} from "../helpers/transfer_hook";
import {
  assertOptionalU16,
  assertBps,
  assertU16,
  assertU64,
  assertU128,
  isIntegerIn,
} from "../helpers/validation";
import { U64_MAX, safeAdd } from "../math/safe_math";
import { calculateTransferFeeExcludedAmount } from "../quote";
import {
  PoolExtension,
  type DecodedPosition,
  type DecodedPositionWithReward,
  type DecodedTick,
  type NullableOptions,
} from "../types";
import { DlmmProProgram } from "./program";

export type PositionTokenAccounts = {
  pool: Address;
  nftMint: Address;
  owner: Address;
  /**
   * Owner or an approved delegate. A delegate withdraws only to the owner's
   * associated token accounts.
   */
  signer: TransactionSigner;
  tokenXMint: Address;
  tokenYMint: Address;
  /**
   * Defaults to the signer's associated token account for a deposit and the
   * owner's for a withdrawal, created when missing.
   */
  userTokenX?: Address;
  /**
   * Defaults to the signer's associated token account for a deposit and the
   * owner's for a withdrawal, created when missing.
   */
  userTokenY?: Address;
  tokenXProgram?: Address;
  tokenYProgram?: Address;
  nftAccount?: Address;
  /** Defaults to the extension when the pool has one and a range's tick array lies outside the inline bitmap. */
  tickArrayBitmapExtension?: Address | null;
  tickRanges: TickRange[];
  transferHookX?: AccountMeta[];
  transferHookY?: AccountMeta[];
};

export type OpenPositionParams = {
  pool: Address;
  owner: Address;
  payer: TransactionSigner;
  nftMint: TransactionSigner;
  tickRanges: TickRange[];
  nftAccount?: Address;
};

export type AddLiquidityParams = PositionTokenAccounts & {
  parameters: NullableOptions<AddLiquidityParameters>;
};

export type AddLiquidityByWeightParams = PositionTokenAccounts & {
  parameters: NullableOptions<AddLiquidityByWeightParameters>;
};

export type AddLiquidityImbalanceParams = PositionTokenAccounts & {
  parameters: NullableOptions<AddLiquidityImbalanceParameters>;
};

export type RemoveLiquidityParams = PositionTokenAccounts & {
  parameters: NullableOptions<RemoveLiquidityParameters>;
};

export type RemoveLiquidityByBpsParams = PositionTokenAccounts & {
  parameters: NullableOptions<RemoveLiquidityByBpsParameters>;
};

export type ClaimFeeParams = Omit<
  PositionTokenAccounts,
  "tickArrayBitmapExtension"
> & {
  /**
   * Position slots to refresh before claiming. `tickRanges` must cover every
   * selected slot that holds liquidity; the refresh skips the others. Fees
   * only become claimable once refreshed.
   */
  bitmap: bigint;
  /** Minimum token X to receive after transfer fees; defaults to no minimum. */
  minAmountX?: bigint;
  /** Minimum token Y to receive after transfer fees; defaults to no minimum. */
  minAmountY?: bigint;
};

export type ClosePositionParams = {
  pool: Address;
  owner: TransactionSigner;
  nftMint: Address;
  rentReceiver: Address;
  tickRanges: TickRange[];
  nftAccount?: Address;
};

export type ExpandPositionParams = {
  pool: Address;
  signer: TransactionSigner;
  payer: TransactionSigner;
  nftMint: Address;
  owner: Address;
  tickRanges: TickRange[];
  nftAccount?: Address;
};

export type RemovePositionRangesParams = {
  pool: Address;
  signer: TransactionSigner;
  nftMint: Address;
  owner: Address;
  rentReceiver: Address;
  tickRanges: TickRange[];
  parameters: NullableOptions<RemovePositionParameters>;
  nftAccount?: Address;
};

export type LockPermanentPositionParams = {
  pool: Address;
  nftMint: Address;
  owner: TransactionSigner;
  bps: number;
  /**
   * Position layout version the caller expects, guarding against a delegate
   * reordering the position ranges in between; defaults to no check.
   */
  expectedLayoutVersion?: number;
  nftAccount?: Address;
};

export type LockVestingPositionParams = {
  pool: Address;
  nftMint: Address;
  owner: TransactionSigner;
  parameters: NullableOptions<LockVestingPositionParameters>;
  nftAccount?: Address;
};

export type RefreshFeesAndRewardsParams = {
  pool: Address;
  nftMint: Address;
  owner: Address;
  signer: TransactionSigner;
  /**
   * Position slots to refresh, as a bitmap over the position array — build it
   * with `liquidityBitmap`.
   */
  bitmap: bigint;
  /** Tick ranges of every slot selected by `bitmap` that holds liquidity. */
  tickRanges: TickRange[];
  nftAccount?: Address;
};

export type ClaimableFeesParams = {
  pool: Address;
  nftMint: Address;
  /** Slots to refresh before claiming; defaults to every slot. */
  bitmap?: bigint;
};

export type ClaimableFeeSlot = {
  index: number;
  tickLowerId: number;
  tickUpperId: number;
  feeX: bigint;
  feeY: bigint;
};

export type ClaimableFees = {
  layoutVersion: number;
  /** Slots the refresh leg touches. */
  bitmap: bigint;
  /** Ranges of the selected slots holding liquidity, the only ones whose ticks the refresh reads. */
  tickRanges: TickRange[];
  slots: ClaimableFeeSlot[];
  /** Totals `claimFee` transfers, before Token-2022 transfer fees. */
  feeX: bigint;
  feeY: bigint;
};

export type CompoundFeesParams = Omit<PositionTokenAccounts, "tickRanges"> & {
  /** Slots to refresh before claiming; defaults to every slot. */
  bitmap?: bigint;
  /** Slot that receives the redeposit. */
  index: number;
  /**
   * Redeposit caps, transfer-fee inclusive as in the program. Default to what
   * the claim delivers after its transfer fee, so balances already in the
   * wallet stay put, or to `null` when nothing arrives on that side. `null`
   * skips the side, which the program accepts only when the slot needs none
   * of that token at the current price; pass a wallet-funded cap to compound
   * into a slot that needs both tokens when one side earned nothing.
   */
  maxAmountX?: bigint | null;
  maxAmountY?: bigint | null;
  /**
   * Defaults to a price within about 2% of the fetched pool price and no
   * minimum liquidity; a `null` field skips its check.
   */
  slippage?: NullableOptions<AddLiquidityImbalanceSlippage>;
  /** Defaults to the fetched layout version; `null` skips the check. */
  expectedLayoutVersion?: number | null;
  /**
   * Minimums for the claim leg after transfer fees. Default to the default cap
   * of that side, or to none for a side whose cap is set.
   */
  minAmountX?: bigint;
  minAmountY?: bigint;
};

/** 1% of the square root price on each side, about 2% of the price. */
function defaultSqrtPriceSlippage(sqrtPrice: bigint): SqrtPriceSlippage {
  const minSqrtPrice = (sqrtPrice * 99n) / 100n;
  const maxSqrtPrice = (sqrtPrice * 101n) / 100n;
  return {
    minSqrtPrice: minSqrtPrice < MIN_SQRT_PRICE ? MIN_SQRT_PRICE : minSqrtPrice,
    maxSqrtPrice: maxSqrtPrice > MAX_SQRT_PRICE ? MAX_SQRT_PRICE : maxSqrtPrice,
  };
}

function requireTick(
  ticks: Map<number, DecodedTick>,
  tickId: number,
): DecodedTick {
  const tick = ticks.get(tickId);
  if (!tick) {
    throw PoolError.cannotFindTickFromId();
  }
  return tick;
}

type UserTokenAccounts = {
  user: Address;
  userTokenX: Address;
  userTokenY: Address;
};
type PositionArrayWithPositions = {
  positionArray: PositionArray;
  positions: DecodedPosition[] | DecodedPositionWithReward[];
};
type UserTokenParams = Pick<
  PositionTokenAccounts,
  | "signer"
  | "tokenXMint"
  | "tokenYMint"
  | "userTokenX"
  | "userTokenY"
  | "tokenXProgram"
  | "tokenYProgram"
>;
type ResolvedTokenAccounts = Awaited<
  ReturnType<PositionService["tokenAccounts"]>
>;

export class PositionService extends DlmmProProgram {
  /** The `nftMint` signer must co-sign the transaction; the program initializes it as a new mint. */
  async openPosition(params: OpenPositionParams): Promise<{
    instructions: Instruction[];
    position: Address;
    nftAccount: Address;
  }> {
    const { tickSpacing } = await this.state.fetchPool(params.pool);
    const [programAccounts, position, nftAccount, remainingAccounts] =
      await Promise.all([
        this.programAccounts(),
        derivePosition(params.nftMint.address, this.programAddress),
        params.nftAccount ??
          findNftAccount(params.nftMint.address, params.owner),
        tickArrayRemainingAccounts(
          params.pool,
          params.tickRanges,
          tickSpacing,
          true,
          this.programAddress,
        ),
      ]);

    const instruction = getOpenPositionInstruction(
      {
        ...programAccounts,
        pool: params.pool,
        nftMint: params.nftMint,
        nftAccount,
        position,
        owner: params.owner,
        payer: params.payer,
        parameters: { tickRanges: params.tickRanges },
      },
      { programAddress: this.programAddress },
    );

    return {
      instructions: [withRemainingAccounts(instruction, remainingAccounts)],
      position,
      nftAccount,
    };
  }

  async addLiquidity(params: AddLiquidityParams): Promise<{
    instructions: Instruction[];
    position: Address;
  }> {
    assertU64(params.parameters.maxAmountX, "maxAmountX");
    assertU64(params.parameters.maxAmountY, "maxAmountY");
    assertOptionalU16(
      params.parameters.expectedLayoutVersion,
      "expectedLayoutVersion",
    );
    validateBitmapLiquidities(
      params.parameters.bitmap,
      params.parameters.liquidities,
    );
    const pool = await this.state.fetchPool(params.pool);
    const accounts = await this.userTokenAccounts(
      params,
      pool,
      params.signer.address,
    );
    const [tokens, tokenAccounts] = await Promise.all([
      this.userTokens(params, pool, params.signer.address, params.parameters),
      this.tokenAccounts({ ...params, ...accounts }, "deposit", pool),
    ]);
    const ctx = await this.liquidityAccounts(params, pool, tokenAccounts);
    const instruction = getAddLiquidityInstruction(
      {
        ...ctx.accounts,
        parameters: params.parameters,
        remainingAccountInfo: ctx.remainingAccountsInfo,
      },
      { programAddress: this.programAddress },
    );
    return {
      instructions: [
        ...tokens.preInstructions,
        withRemainingAccounts(instruction, ctx.remainingAccounts),
        ...tokens.postInstructions,
      ],
      position: ctx.position,
    };
  }

  async addLiquidityByWeight(params: AddLiquidityByWeightParams): Promise<{
    instructions: Instruction[];
    position: Address;
  }> {
    validateAddLiquidityByWeightParameters(params.parameters);
    const pool = await this.state.fetchPool(params.pool);
    const accounts = await this.userTokenAccounts(
      params,
      pool,
      params.signer.address,
    );
    const [tokens, tokenAccounts] = await Promise.all([
      this.userTokens(params, pool, params.signer.address, params.parameters),
      this.tokenAccounts({ ...params, ...accounts }, "deposit", pool),
    ]);
    const ctx = await this.liquidityAccounts(params, pool, tokenAccounts);
    const instruction = getAddLiquidityByWeightInstruction(
      {
        ...ctx.accounts,
        parameters: params.parameters,
        remainingAccountInfo: ctx.remainingAccountsInfo,
      },
      { programAddress: this.programAddress },
    );
    return {
      instructions: [
        ...tokens.preInstructions,
        withRemainingAccounts(instruction, ctx.remainingAccounts),
        ...tokens.postInstructions,
      ],
      position: ctx.position,
    };
  }

  async addLiquidityImbalance(params: AddLiquidityImbalanceParams): Promise<{
    instructions: Instruction[];
    position: Address;
  }> {
    this.validateAddLiquidityImbalance(params.parameters);
    const pool = await this.state.fetchPool(params.pool);
    const accounts = await this.userTokenAccounts(
      params,
      pool,
      params.signer.address,
    );
    const [tokens, tokenAccounts] = await Promise.all([
      this.userTokens(params, pool, params.signer.address, params.parameters),
      this.tokenAccounts({ ...params, ...accounts }, "deposit", pool),
    ]);
    const ctx = await this.liquidityAccounts(params, pool, tokenAccounts);
    const instruction = getAddLiquidityImbalanceInstruction(
      {
        ...ctx.accounts,
        parameters: params.parameters,
        remainingAccountInfo: ctx.remainingAccountsInfo,
      },
      { programAddress: this.programAddress },
    );
    return {
      instructions: [
        ...tokens.preInstructions,
        withRemainingAccounts(instruction, ctx.remainingAccounts),
        ...tokens.postInstructions,
      ],
      position: ctx.position,
    };
  }

  async removeLiquidity(params: RemoveLiquidityParams): Promise<{
    instructions: Instruction[];
    position: Address;
  }> {
    assertU64(params.parameters.minAmountX, "minAmountX");
    assertU64(params.parameters.minAmountY, "minAmountY");
    assertOptionalU16(
      params.parameters.expectedLayoutVersion,
      "expectedLayoutVersion",
    );
    validateBitmapLiquidities(
      params.parameters.bitmap,
      params.parameters.liquidities,
    );
    const pool = await this.state.fetchPool(params.pool);
    const accounts = await this.userTokenAccounts(params, pool, params.owner);
    const [tokens, tokenAccounts] = await Promise.all([
      this.userTokens(params, pool, params.owner),
      this.tokenAccounts({ ...params, ...accounts }, "withdraw", pool),
    ]);
    const ctx = await this.liquidityAccounts(params, pool, tokenAccounts);
    const instruction = getRemoveLiquidityInstruction(
      {
        ...ctx.accounts,
        parameters: params.parameters,
        remainingAccountInfo: ctx.remainingAccountsInfo,
      },
      { programAddress: this.programAddress },
    );
    return {
      instructions: [
        ...tokens.preInstructions,
        withRemainingAccounts(instruction, ctx.remainingAccounts),
        ...tokens.postInstructions,
      ],
      position: ctx.position,
    };
  }

  async removeLiquidityByBps(params: RemoveLiquidityByBpsParams): Promise<{
    instructions: Instruction[];
    position: Address;
  }> {
    assertU64(params.parameters.minAmountX, "minAmountX");
    assertU64(params.parameters.minAmountY, "minAmountY");
    assertOptionalU16(
      params.parameters.expectedLayoutVersion,
      "expectedLayoutVersion",
    );
    assertBps(params.parameters.bps, "bps");
    if (params.parameters.bitmap !== null) {
      positionIndexesFromBitmap(params.parameters.bitmap);
    }
    const pool = await this.state.fetchPool(params.pool);
    const accounts = await this.userTokenAccounts(params, pool, params.owner);
    const [tokens, tokenAccounts] = await Promise.all([
      this.userTokens(params, pool, params.owner),
      this.tokenAccounts({ ...params, ...accounts }, "withdraw", pool),
    ]);
    const ctx = await this.liquidityAccounts(params, pool, tokenAccounts);
    const instruction = getRemoveLiquidityByBpsInstruction(
      {
        ...ctx.accounts,
        parameters: params.parameters,
        remainingAccountInfo: ctx.remainingAccountsInfo,
      },
      { programAddress: this.programAddress },
    );
    return {
      instructions: [
        ...tokens.preInstructions,
        withRemainingAccounts(instruction, ctx.remainingAccounts),
        ...tokens.postInstructions,
      ],
      position: ctx.position,
    };
  }

  async claimFee(
    params: ClaimFeeParams,
  ): Promise<{ instructions: Instruction[] }> {
    const pool = await this.state.fetchPool(params.pool);
    const accounts = await this.userTokenAccounts(params, pool, params.owner);
    const [tokens, tokenAccounts] = await Promise.all([
      this.userTokens(params, pool, params.owner),
      this.tokenAccounts({ ...params, ...accounts }, "withdraw", pool),
    ]);
    const claimIxs = await this.claimFeeIxs(params, pool, tokenAccounts);
    return {
      instructions: [
        ...tokens.preInstructions,
        ...claimIxs,
        ...tokens.postInstructions,
      ],
    };
  }

  /**
   * Fees `claimFee` would transfer for `bitmap`, from the current pool and
   * tick state: refreshed slots accrue growth since their checkpoint, the
   * rest contribute what is already pending.
   */
  async getClaimableFees(params: ClaimableFeesParams): Promise<ClaimableFees> {
    const { pool, ...position } = await this.state.fetchPoolAndPositionArray(
      params.pool,
      await derivePosition(params.nftMint, this.programAddress),
    );
    return this.claimableFees(params.pool, pool, position, params.bitmap);
  }

  /**
   * Refresh, claim and redeposit fees in one transaction. The claim leg is
   * `claimFee`; the deposit leg is `addLiquidityImbalance` into slot `index`,
   * so the program sizes the deposit from the wallet balance at execution.
   */
  async compoundFees(params: CompoundFeesParams): Promise<{
    instructions: Instruction[];
    position: Address;
    claimable: ClaimableFees;
    parameters: NullableOptions<AddLiquidityImbalanceParameters>;
  }> {
    const { pool, ...position } = await this.state.fetchPoolAndPositionArray(
      params.pool,
      await derivePosition(params.nftMint, this.programAddress),
    );
    const accounts = {
      pool: params.pool,
      nftMint: params.nftMint,
      owner: params.owner,
      signer: params.signer,
      nftAccount: params.nftAccount,
      tokenXMint: params.tokenXMint,
      tokenYMint: params.tokenYMint,
      ...(await this.userTokenAccounts(params, pool, params.owner)),
      tokenXProgram: params.tokenXProgram,
      tokenYProgram: params.tokenYProgram,
      transferHookX: params.transferHookX,
      transferHookY: params.transferHookY,
    };
    const readMint = transferFeeMintReader(this.rpc);
    const [claimable, feeMints, tokens, claimAccounts, depositAccounts] =
      await Promise.all([
        this.claimableFees(params.pool, pool, position, params.bitmap),
        params.maxAmountX === undefined || params.maxAmountY === undefined
          ? Promise.all([
              readMint(params.tokenXMint),
              readMint(params.tokenYMint),
              readClock(this.rpc),
            ])
          : null,
        // The claim pays into the owner's accounts and the deposit draws on them,
        // so only a cap the caller set is wrapped.
        this.userTokens(params, pool, params.owner, {
          maxAmountX: params.maxAmountX ?? null,
          maxAmountY: params.maxAmountY ?? null,
        }),
        this.tokenAccounts(accounts, "withdraw", pool, readMint),
        this.tokenAccounts(accounts, "deposit", pool, readMint),
      ]);
    const target = claimable.slots[params.index];
    if (!target) {
      throw PoolError.invalidParameters("index must be a slot of the position");
    }
    let { maxAmountX, maxAmountY, minAmountX, minAmountY } = params;
    if (feeMints) {
      // What the claim delivers to the wallet, net of each mint's transfer fee.
      const [mintX, mintY, { epoch }] = feeMints;
      const claimedX = calculateTransferFeeExcludedAmount(
        mintX,
        epoch,
        claimable.feeX,
      ).amount;
      const claimedY = calculateTransferFeeExcludedAmount(
        mintY,
        epoch,
        claimable.feeY,
      ).amount;
      if (
        maxAmountX === undefined &&
        maxAmountY === undefined &&
        claimedX === 0n &&
        claimedY === 0n
      ) {
        throw PoolError.amountIsZero();
      }
      if (maxAmountX === undefined) {
        maxAmountX = claimedX === 0n ? null : claimedX;
        // Without it the deposit takes a shortfall of the claim from the wallet.
        minAmountX ??= claimedX;
      }
      if (maxAmountY === undefined) {
        maxAmountY = claimedY === 0n ? null : claimedY;
        minAmountY ??= claimedY;
      }
    }
    const parameters: NullableOptions<AddLiquidityImbalanceParameters> = {
      maxAmountX: maxAmountX ?? null,
      maxAmountY: maxAmountY ?? null,
      slippage: params.slippage ?? {
        sqrtPriceSlippage: defaultSqrtPriceSlippage(pool.sqrtPrice),
        minLiquidity: null,
      },
      expectedLayoutVersion:
        params.expectedLayoutVersion === undefined
          ? claimable.layoutVersion
          : params.expectedLayoutVersion,
      index: params.index,
    };
    this.validateAddLiquidityImbalance(parameters);

    const claimIxs = await this.claimFeeIxs(
      {
        ...accounts,
        bitmap: claimable.bitmap,
        tickRanges: claimable.tickRanges,
        minAmountX,
        minAmountY,
      },
      pool,
      claimAccounts,
    );
    const deposit = await this.liquidityAccounts(
      {
        ...accounts,
        tickRanges: [
          {
            tickLowerId: target.tickLowerId,
            tickUpperId: target.tickUpperId,
          },
        ],
        tickArrayBitmapExtension: params.tickArrayBitmapExtension,
      },
      pool,
      depositAccounts,
    );
    const depositIx = withRemainingAccounts(
      getAddLiquidityImbalanceInstruction(
        {
          ...deposit.accounts,
          parameters,
          remainingAccountInfo: deposit.remainingAccountsInfo,
        },
        { programAddress: this.programAddress },
      ),
      deposit.remainingAccounts,
    );

    return {
      instructions: [
        ...tokens.preInstructions,
        ...claimIxs,
        depositIx,
        ...tokens.postInstructions,
      ],
      position: deposit.position,
      claimable,
      parameters,
    };
  }

  async closePosition(params: ClosePositionParams): Promise<{
    instructions: Instruction[];
    position: Address;
  }> {
    const { tickSpacing } = await this.state.fetchPool(params.pool);
    const [programAccounts, position, nftAccount, remainingAccounts] =
      await Promise.all([
        this.programAccounts(),
        derivePosition(params.nftMint, this.programAddress),
        params.nftAccount ??
          findNftAccount(params.nftMint, params.owner.address),
        tickArrayRemainingAccounts(
          params.pool,
          params.tickRanges,
          tickSpacing,
          true,
          this.programAddress,
        ),
      ]);

    const instruction = getClosePositionInstruction(
      {
        ...programAccounts,
        nftMint: params.nftMint,
        nftAccount,
        pool: params.pool,
        position,
        rentReceiver: params.rentReceiver,
        owner: params.owner,
      },
      { programAddress: this.programAddress },
    );

    return {
      instructions: [withRemainingAccounts(instruction, remainingAccounts)],
      position,
    };
  }

  async expandPosition(params: ExpandPositionParams): Promise<{
    instructions: Instruction[];
    position: Address;
  }> {
    const { tickSpacing } = await this.state.fetchPool(params.pool);
    const [programAccounts, position, nftAccount, remainingAccounts] =
      await Promise.all([
        this.programAccounts(),
        derivePosition(params.nftMint, this.programAddress),
        params.nftAccount ?? findNftAccount(params.nftMint, params.owner),
        tickArrayRemainingAccounts(
          params.pool,
          params.tickRanges,
          tickSpacing,
          true,
          this.programAddress,
        ),
      ]);

    const instruction = getExpandPositionInstruction(
      {
        ...programAccounts,
        pool: params.pool,
        position,
        nftAccount,
        signer: params.signer,
        payer: params.payer,
        parameters: { tickRanges: params.tickRanges },
      },
      { programAddress: this.programAddress },
    );

    return {
      instructions: [withRemainingAccounts(instruction, remainingAccounts)],
      position,
    };
  }

  /**
   * `tickRanges` must be exactly the tick arrays of the ranges selected by
   * `parameters.bitmap`. A delegate must name the owner as `rentReceiver`.
   */
  async removePosition(
    params: RemovePositionRangesParams,
  ): Promise<{ instructions: Instruction[]; position: Address }> {
    positionIndexesFromBitmap(params.parameters.bitmap);
    assertOptionalU16(
      params.parameters.expectedLayoutVersion,
      "expectedLayoutVersion",
    );
    if (
      params.signer.address !== params.owner &&
      params.rentReceiver !== params.owner
    ) {
      throw PoolError.invalidPermission();
    }
    const { tickSpacing } = await this.state.fetchPool(params.pool);
    const [programAccounts, position, nftAccount, remainingAccounts] =
      await Promise.all([
        this.programAccounts(),
        derivePosition(params.nftMint, this.programAddress),
        params.nftAccount ?? findNftAccount(params.nftMint, params.owner),
        tickArrayRemainingAccounts(
          params.pool,
          params.tickRanges,
          tickSpacing,
          true,
          this.programAddress,
        ),
      ]);

    const instruction = getRemovePositionInstruction(
      {
        ...programAccounts,
        pool: params.pool,
        position,
        nftAccount,
        signer: params.signer,
        rentReceiver: params.rentReceiver,
        parameters: params.parameters,
      },
      { programAddress: this.programAddress },
    );

    return {
      instructions: [withRemainingAccounts(instruction, remainingAccounts)],
      position,
    };
  }

  async lockPermanentPosition(
    params: LockPermanentPositionParams,
  ): Promise<{ instructions: Instruction[] }> {
    assertBps(params.bps, "bps");
    const expectedLayoutVersion = params.expectedLayoutVersion ?? null;
    assertOptionalU16(expectedLayoutVersion, "expectedLayoutVersion");

    const [programAccounts, position, nftAccount] = await Promise.all([
      this.programAccounts(),
      derivePosition(params.nftMint, this.programAddress),
      params.nftAccount ?? findNftAccount(params.nftMint, params.owner.address),
    ]);
    const instruction = getLockPermanentPositionInstruction(
      {
        ...programAccounts,
        pool: params.pool,
        position,
        nftAccount,
        signer: params.owner,
        parameters: { bps: params.bps, expectedLayoutVersion },
      },
      { programAddress: this.programAddress },
    );

    return { instructions: [instruction] };
  }

  async lockVestingPosition(
    params: LockVestingPositionParams,
  ): Promise<{ instructions: Instruction[] }> {
    this.validateLockVesting(params.parameters);
    const [programAccounts, position, nftAccount] = await Promise.all([
      this.programAccounts(),
      derivePosition(params.nftMint, this.programAddress),
      params.nftAccount ?? findNftAccount(params.nftMint, params.owner.address),
    ]);
    const instruction = getLockVestingPositionInstruction(
      {
        ...programAccounts,
        pool: params.pool,
        position,
        nftAccount,
        signer: params.owner,
        parameters: params.parameters,
      },
      { programAddress: this.programAddress },
    );

    return { instructions: [instruction] };
  }

  async refreshFeesAndRewards(
    params: RefreshFeesAndRewardsParams,
  ): Promise<{ instructions: Instruction[] }> {
    positionIndexesFromBitmap(params.bitmap);
    const [{ tickSpacing }, nftAccount] = await Promise.all([
      this.state.fetchPool(params.pool),
      params.nftAccount ?? findNftAccount(params.nftMint, params.owner),
    ]);
    const ix = await this.refreshFeesAndRewardsIx({
      pool: params.pool,
      nftMint: params.nftMint,
      nftAccount,
      signer: params.signer,
      bitmap: params.bitmap,
      tickRanges: params.tickRanges,
      tickSpacing,
    });

    return { instructions: [ix] };
  }

  async updatePositionDelegatePermission(params: {
    nftMint: Address;
    owner: TransactionSigner;
    permission: number;
    nftAccount?: Address;
  }): Promise<{ instructions: Instruction[] }> {
    if (!isIntegerIn(params.permission, 0, MAX_POSITION_DELEGATE_PERMISSION)) {
      throw PoolError.invalidPermission();
    }

    const [programAccounts, position, nftAccount] = await Promise.all([
      this.programAccounts(),
      derivePosition(params.nftMint, this.programAddress),
      params.nftAccount ?? findNftAccount(params.nftMint, params.owner.address),
    ]);
    const instruction = getUpdatePositionDelegatePermissionInstruction(
      {
        ...programAccounts,
        position,
        nftAccount,
        owner: params.owner,
        permission: params.permission,
      },
      { programAddress: this.programAddress },
    );

    return { instructions: [instruction] };
  }

  private userTokenSpecs(
    params: UserTokenParams,
    pool: Pool,
    amounts?: { maxAmountX: bigint | null; maxAmountY: bigint | null },
  ) {
    return [
      {
        mint: params.tokenXMint,
        tokenProgram: params.tokenXProgram ?? getTokenProgram(pool.tokenXFlag),
        account: params.userTokenX,
        wrapAmount: amounts?.maxAmountX,
      },
      {
        mint: params.tokenYMint,
        tokenProgram: params.tokenYProgram ?? getTokenProgram(pool.tokenYFlag),
        account: params.userTokenY,
        wrapAmount: amounts?.maxAmountY,
      },
    ];
  }

  private async userTokenAccounts(
    params: UserTokenParams,
    pool: Pool,
    owner: Address,
  ): Promise<UserTokenAccounts> {
    const [userTokenX, userTokenY] = await this.resolveTokenAccounts(
      owner,
      this.userTokenSpecs(params, pool),
    );
    return { user: owner, userTokenX, userTokenY };
  }

  /**
   * `owner`'s token accounts, created when missing, with native SOL wrapped
   * up to `amounts` and unwrapped after when `owner` is the signer.
   */
  private userTokens(
    params: UserTokenParams,
    pool: Pool,
    owner: Address,
    amounts?: { maxAmountX: bigint | null; maxAmountY: bigint | null },
  ) {
    return this.prepareTokenAccounts({
      payer: params.signer,
      owner: owner === params.signer.address ? params.signer : owner,
      tokens: this.userTokenSpecs(params, pool, amounts),
    });
  }

  private async claimFeeIxs(
    params: ClaimFeeParams,
    pool: Pool,
    ctx: ResolvedTokenAccounts,
  ): Promise<Instruction[]> {
    const minAmountX = params.minAmountX ?? 0n;
    const minAmountY = params.minAmountY ?? 0n;
    assertU64(minAmountX, "minAmountX");
    assertU64(minAmountY, "minAmountY");
    positionIndexesFromBitmap(params.bitmap);
    const refresh = await this.refreshFeesAndRewardsIx({
      pool: params.pool,
      nftMint: params.nftMint,
      nftAccount: ctx.accounts.nftAccount,
      signer: params.signer,
      bitmap: params.bitmap,
      tickRanges: params.tickRanges,
      tickSpacing: pool.tickSpacing,
    });
    const claim = getClaimFeeInstruction(
      {
        ...ctx.accounts,
        minAmountX,
        minAmountY,
        remainingAccountInfo: ctx.hooks.remainingAccountsInfo,
      },
      { programAddress: this.programAddress },
    );
    return [refresh, withRemainingAccounts(claim, ctx.hooks.remainingAccounts)];
  }

  /** Accounts and hook metas of an instruction moving X and Y between the user and the reserves. */
  private async tokenAccounts(
    params: Omit<
      PositionTokenAccounts,
      "tickRanges" | "tickArrayBitmapExtension"
    > &
      UserTokenAccounts,
    flow: "deposit" | "withdraw",
    pool: Pool,
    readMint?: TransferFeeMintReader,
  ) {
    const deposit = flow === "deposit";
    const [programAccounts, position, nftAccount] = await Promise.all([
      this.programAccounts(),
      derivePosition(params.nftMint, this.programAddress),
      params.nftAccount ?? findNftAccount(params.nftMint, params.owner),
    ]);
    const { reserveX, reserveY, transferHookX, transferHookY } =
      await reserveTransferLegs({
        pool: params.pool,
        tokenXMint: params.tokenXMint,
        tokenYMint: params.tokenYMint,
        userTokenX: params.userTokenX,
        userTokenY: params.userTokenY,
        authority: deposit
          ? params.signer.address
          : programAccounts.poolAuthority,
        user: params.user,
        deposit,
        programAddress: this.programAddress,
      });
    const hooks = await resolveInstructionHooks(
      this.rpc,
      {
        transferHookX: { metas: params.transferHookX, leg: transferHookX },
        transferHookY: { metas: params.transferHookY, leg: transferHookY },
      },
      readMint,
    );
    return {
      hooks,
      accounts: {
        ...programAccounts,
        pool: params.pool,
        position,
        nftAccount,
        userTokenX: params.userTokenX,
        userTokenY: params.userTokenY,
        reserveX,
        reserveY,
        tokenXMint: params.tokenXMint,
        tokenYMint: params.tokenYMint,
        signer: params.signer,
        tokenXProgram: params.tokenXProgram ?? getTokenProgram(pool.tokenXFlag),
        tokenYProgram: params.tokenYProgram ?? getTokenProgram(pool.tokenYFlag),
      },
    };
  }

  private async liquidityAccounts(
    params: Pick<
      PositionTokenAccounts,
      "pool" | "tickRanges" | "tickArrayBitmapExtension"
    >,
    pool: Pool,
    ctx: ResolvedTokenAccounts,
  ) {
    const { tickSpacing, isBitmapExtensionInitialized } = pool;
    const [tickArrayAccounts, tickArrayBitmapExtension] = await Promise.all([
      tickArrayRemainingAccounts(
        params.pool,
        params.tickRanges,
        tickSpacing,
        true,
        this.programAddress,
      ),
      params.tickArrayBitmapExtension !== undefined
        ? params.tickArrayBitmapExtension
        : bitmapExtensionForTickArrays(
            params.pool,
            isBitmapExtensionInitialized,
            tickArrayIndexesForTickIds(
              params.tickRanges.flatMap((range) => [
                range.tickLowerId,
                range.tickUpperId,
              ]),
              tickSpacing,
            ),
            this.programAddress,
          ),
    ]);
    return {
      position: ctx.accounts.position,
      remainingAccountsInfo: ctx.hooks.remainingAccountsInfo,
      remainingAccounts: [...ctx.hooks.remainingAccounts, ...tickArrayAccounts],
      accounts: {
        ...ctx.accounts,
        tickArrayBitmapExtension: tickArrayBitmapExtension ?? undefined,
      },
    };
  }

  private async claimableFees(
    poolAddress: Address,
    pool: Pool,
    { positionArray, positions }: PositionArrayWithPositions,
    bitmap: bigint | undefined,
  ): Promise<ClaimableFees> {
    const withReward = isSupportExtension(
      pool.extensions,
      PoolExtension.LiquidityMining,
    );

    const selected =
      bitmap === undefined
        ? positions.map((_, index) => index)
        : positionIndexesFromBitmap(bitmap);
    if (selected.some((index) => index >= positions.length)) {
      throw PoolError.invalidParameters(
        "bitmap must select existing positions",
      );
    }
    // The refresh updates only the selected slots that hold liquidity.
    const refreshed = selected.filter(
      (index) => positionTotalLiquidity(positions[index]) !== 0n,
    );
    const tickRanges = refreshed.map((index) => ({
      tickLowerId: positions[index].tickLowerId,
      tickUpperId: positions[index].tickUpperId,
    }));
    const tickArrays = await this.state.fetchTickArraysWithTicks(
      await tickArraysForTickIds(
        poolAddress,
        tickRanges.flatMap((range) => [range.tickLowerId, range.tickUpperId]),
        pool.tickSpacing,
        this.programAddress,
      ),
      { withReward },
    );
    const ticks = new Map(
      tickArrays.flatMap((array) =>
        array.ticks.map((tick) => [tick.tickId, tick] as const),
      ),
    );

    const slots = positions.map((position, index): ClaimableFeeSlot => {
      const fees = refreshed.includes(index)
        ? getPendingFees(
            position,
            getFeeGrowthInside({
              tickCurrentId: pool.tickCurrentId,
              tickLower: requireTick(ticks, position.tickLowerId),
              tickLowerId: position.tickLowerId,
              tickUpper: requireTick(ticks, position.tickUpperId),
              tickUpperId: position.tickUpperId,
              feeGrowthGlobalX: pool.feeGrowthGlobalX,
              feeGrowthGlobalY: pool.feeGrowthGlobalY,
            }),
          )
        : { feeX: position.feePendingX, feeY: position.feePendingY };
      return {
        index,
        tickLowerId: position.tickLowerId,
        tickUpperId: position.tickUpperId,
        ...fees,
      };
    });

    return {
      layoutVersion: positionArray.layoutVersion,
      bitmap: bitmap ?? liquidityBitmap(selected),
      tickRanges,
      slots,
      feeX: slots.reduce((sum, slot) => safeAdd(sum, slot.feeX, U64_MAX), 0n),
      feeY: slots.reduce((sum, slot) => safeAdd(sum, slot.feeY, U64_MAX), 0n),
    };
  }

  private validateAddLiquidityImbalance(
    parameters: NullableOptions<AddLiquidityImbalanceParameters>,
  ): void {
    if (parameters.maxAmountX === null && parameters.maxAmountY === null) {
      throw PoolError.invalidParameters(
        "maxAmountX and maxAmountY must not both be null",
      );
    }
    for (const [name, amount] of [
      ["maxAmountX", parameters.maxAmountX],
      ["maxAmountY", parameters.maxAmountY],
    ] as const) {
      if (amount !== null) {
        assertU64(amount, name);
        if (amount === 0n) {
          throw PoolError.amountIsZero();
        }
      }
    }
    const sqrtPriceSlippage = parameters.slippage.sqrtPriceSlippage;
    if (sqrtPriceSlippage) {
      assertU128(sqrtPriceSlippage.minSqrtPrice, "minSqrtPrice");
      assertU128(sqrtPriceSlippage.maxSqrtPrice, "maxSqrtPrice");
      if (
        sqrtPriceSlippage.minSqrtPrice < MIN_SQRT_PRICE ||
        sqrtPriceSlippage.maxSqrtPrice > MAX_SQRT_PRICE ||
        sqrtPriceSlippage.minSqrtPrice > sqrtPriceSlippage.maxSqrtPrice
      ) {
        throw PoolError.invalidParameters(
          "sqrtPriceSlippage must be within MIN_SQRT_PRICE..=MAX_SQRT_PRICE with minSqrtPrice <= maxSqrtPrice",
        );
      }
    }
    if (parameters.slippage.minLiquidity !== null) {
      assertU128(parameters.slippage.minLiquidity, "minLiquidity");
    }
    assertOptionalU16(
      parameters.expectedLayoutVersion,
      "expectedLayoutVersion",
    );
    if (!isIntegerIn(parameters.index, 0, POSITION_MAX_RANGE - 1)) {
      throw PoolError.invalidParameters(
        "index must be below POSITION_MAX_RANGE",
      );
    }
  }

  private validateLockVesting(
    parameters: NullableOptions<LockVestingPositionParameters>,
  ): void {
    if (parameters.cliffPoint !== null) {
      assertU64(parameters.cliffPoint, "cliffPoint");
    }
    assertU16(parameters.cliffUnlockBps, "cliffUnlockBps");
    assertU16(parameters.bpsPerPeriod, "bpsPerPeriod");
    assertU64(parameters.periodFrequency, "periodFrequency");
    assertU16(parameters.numberOfPeriod, "numberOfPeriod");
    assertBps(parameters.bps, "bps");
    assertOptionalU16(
      parameters.expectedLayoutVersion,
      "expectedLayoutVersion",
    );

    // The periodic schedule is all set or all unset, and with the cliff it
    // releases exactly the whole position.
    const periodic = [
      parameters.periodFrequency !== 0n,
      parameters.bpsPerPeriod > 0,
      parameters.numberOfPeriod > 0,
    ];
    if (periodic.some(Boolean) !== periodic.every(Boolean)) {
      throw PoolError.invalidParameters(
        "periodFrequency, bpsPerPeriod and numberOfPeriod must be all set or all zero",
      );
    }
    if (
      parameters.cliffUnlockBps +
        parameters.bpsPerPeriod * parameters.numberOfPeriod !==
      MAX_BASIS_POINT
    ) {
      throw PoolError.invalidParameters(
        "cliffUnlockBps + bpsPerPeriod * numberOfPeriod must equal MAX_BASIS_POINT",
      );
    }
  }
}
