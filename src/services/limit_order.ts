import type {
  AccountMeta,
  Address,
  Instruction,
  TransactionSigner,
} from "@solana/kit";
import { LIMIT_ORDER_MAX_TICK, MAX_TICK_ID, MIN_TICK_ID } from "../constants";
import { PoolError } from "../errors";
import {
  getCancelLimitOrderInstruction,
  getCloseLimitOrderInstruction,
  getOpenLimitOrderInstruction,
  getSwapPartialFillInstruction,
  getUpdateLimitOrderDelegatePermissionInstruction,
  type FeeLimit,
  type OpenLimitOrderParameters,
  type Pool,
} from "../generated";
import {
  transferFeeMintReader,
  type TransferFeeMintReader,
} from "../helpers/account_reads";
import { MAX_LIMIT_ORDER_DELEGATE_PERMISSION } from "../helpers/permissions";
import {
  deriveLimitOrder,
  deriveReserve,
  deriveTickArray,
} from "../helpers/pda";
import { withRemainingAccounts } from "../helpers/remaining_accounts";
import {
  bitmapExtensionForTickArrays,
  isUsableTickId,
  tickArrayMetas,
  tickArraysForTickIds,
  tickIndexFromId,
} from "../helpers/tick_array";
import { findNftAccount, getTokenProgram } from "../helpers/token";
import {
  reserveTransferLegs,
  resolveInstructionHooks,
} from "../helpers/transfer_hook";
import {
  assertFeeLimit,
  assertI32,
  assertU64,
  isIntegerIn,
} from "../helpers/validation";
import {
  calculateTransferFeeExcludedAmount,
  calculateTransferFeeIncludedAmount,
  quotePartialFill,
  type QuotePartialFillResult,
} from "../quote";
import type { NullableOptions } from "../types";
import { DlmmProProgram } from "./program";

/** Tick array indexes the order's ticks land in; for a relative order, every one its band can resolve them to. */
function orderTickArrayIndexes(
  parameters: NullableOptions<OpenLimitOrderParameters>,
  tickSpacing: number,
): number[] {
  const indexes = new Set<number>();
  const minUsableTickId = Math.ceil(MIN_TICK_ID / tickSpacing) * tickSpacing;
  const maxUsableTickId = Math.floor(MAX_TICK_ID / tickSpacing) * tickSpacing;
  for (const tick of parameters.ticks) {
    if (parameters.relativeTick === null) {
      indexes.add(tickIndexFromId(tick.id, tickSpacing));
      continue;
    }
    const offset = tick.id * tickSpacing;
    const lowestTickId = Math.max(
      parameters.relativeTick.spacingAlignedMinTickId + offset,
      minUsableTickId,
    );
    const highestTickId = Math.min(
      parameters.relativeTick.spacingAlignedMaxTickId + offset,
      maxUsableTickId,
    );
    if (lowestTickId > highestTickId) {
      continue;
    }
    const lowest = tickIndexFromId(lowestTickId, tickSpacing);
    const highest = tickIndexFromId(highestTickId, tickSpacing);
    for (let index = lowest; index <= highest; index++) {
      indexes.add(index);
    }
  }
  return [...indexes].sort((a, b) => a - b);
}

function assertCancelTickIds(tickIds: number[]): void {
  if (tickIds.length === 0) {
    throw PoolError.invalidParameters("tickIds must not be empty");
  }
  for (const tickId of tickIds) {
    assertI32(tickId, "tickIds");
  }
  for (let i = 1; i < tickIds.length; i++) {
    if (tickIds[i - 1] >= tickIds[i]) {
      throw PoolError.invalidParameters("tickIds must be strictly ascending");
    }
  }
}

export class LimitOrderService extends DlmmProProgram {
  /** The `nftMint` signer must co-sign the transaction. */
  async openLimitOrder(params: {
    pool: Address;
    nftMint: TransactionSigner;
    owner: TransactionSigner;
    payer: TransactionSigner;
    tokenMint: Address;
    /** Defaults to the owner's associated token account, created when missing. */
    userToken?: Address;
    parameters: NullableOptions<OpenLimitOrderParameters>;
    /**
     * Defaults to the arrays holding the order's ticks; for a relative order,
     * every array the band can resolve them to. An explicit list must be
     * ascending by tick array index.
     */
    tickArrays?: Address[];
    tokenProgram?: Address;
    /** Defaults to the extension when the pool has one and a tick array lies outside the inline bitmap. */
    tickArrayBitmapExtension?: Address | null;
    referral?: Address | null;
    nftAccount?: Address;
    /** Hook metas for the token the order deposits; resolved from the mint when omitted. */
    transferHook?: AccountMeta[];
  }): Promise<{
    instructions: Instruction[];
    limitOrder: Address;
    nftAccount: Address;
  }> {
    const { maxAmount, relativeTick, ticks } = params.parameters;
    assertU64(maxAmount, "maxAmount");
    if (ticks.length === 0 || ticks.length > LIMIT_ORDER_MAX_TICK) {
      throw PoolError.invalidParameters(
        "ticks must have 1..=LIMIT_ORDER_MAX_TICK entries",
      );
    }
    for (let index = 0; index < ticks.length; index++) {
      assertI32(ticks[index].id, "ticks.id");
      assertU64(ticks[index].amount, "ticks.amount");
      if (ticks[index].amount === 0n) {
        throw PoolError.invalidParameters("ticks.amount must be non-zero");
      }
      if (index > 0 && ticks[index - 1].id >= ticks[index].id) {
        throw PoolError.invalidParameters(
          "ticks.id must be strictly ascending",
        );
      }
    }
    if (relativeTick !== null) {
      assertI32(
        relativeTick.spacingAlignedMinTickId,
        "spacingAlignedMinTickId",
      );
      assertI32(
        relativeTick.spacingAlignedMaxTickId,
        "spacingAlignedMaxTickId",
      );
      if (
        relativeTick.spacingAlignedMinTickId >
        relativeTick.spacingAlignedMaxTickId
      ) {
        throw PoolError.invalidParameters(
          "spacingAlignedMinTickId must not exceed spacingAlignedMaxTickId",
        );
      }
    }
    const { isAskSide } = params.parameters;
    const pool = await this.state.fetchPool(params.pool);
    const { tickSpacing } = pool;
    if (relativeTick !== null) {
      if (
        relativeTick.spacingAlignedMinTickId % tickSpacing !== 0 ||
        relativeTick.spacingAlignedMaxTickId % tickSpacing !== 0
      ) {
        throw PoolError.invalidParameters(
          "relativeTick tick ids must be multiples of the pool tickSpacing",
        );
      }
    } else if (!ticks.every((tick) => isUsableTickId(tick.id, tickSpacing))) {
      throw PoolError.invalidParameters("ticks.id must be usable tick ids");
    }
    const tokenProgram =
      params.tokenProgram ??
      getTokenProgram(isAskSide ? pool.tokenXFlag : pool.tokenYFlag);
    const tokens = [
      {
        mint: params.tokenMint,
        tokenProgram,
        account: params.userToken,
        wrapAmount: maxAmount,
      },
    ];
    const [userToken] = await this.resolveTokenAccounts(
      params.owner.address,
      tokens,
    );
    const [{ preInstructions, postInstructions }, order] = await Promise.all([
      this.prepareTokenAccounts({
        payer: params.payer,
        owner: params.owner,
        tokens,
      }),
      this.limitOrderAccounts(
        {
          ...params,
          userToken,
          tokenProgram,
          isAskSide,
          tickArrayIndexes: orderTickArrayIndexes(
            params.parameters,
            tickSpacing,
          ),
        },
        pool,
      ),
    ]);
    const instruction = getOpenLimitOrderInstruction(
      {
        ...order.accounts,
        parameters: params.parameters,
        remainingAccountInfo: order.remainingAccountsInfo,
      },
      { programAddress: this.programAddress },
    );

    return {
      instructions: [
        ...preInstructions,
        withRemainingAccounts(instruction, order.remainingAccounts),
        ...postInstructions,
      ],
      limitOrder: order.limitOrder,
      nftAccount: order.nftAccount,
    };
  }

  /**
   * A limit order that crosses the price, in one transaction: a
   * `swapPartialFill` up to `tickId`, then an order on `tickId` for the rest
   * of `amount`. The order is sized from a quote, so the swap is offered one
   * unit more than the quote fills, plus the input mint's transfer fee on
   * that unit, and no more. When more liquidity sits before the tick at
   * execution, the price stops short of it, the program rejects the order and
   * the transaction reverts. The `nftMint` signer must co-sign when
   * `limitOrder` is returned.
   */
  async openCrossedLimitOrder(params: {
    pool: Address;
    nftMint: TransactionSigner;
    owner: TransactionSigner;
    payer: TransactionSigner;
    isAskSide: boolean;
    /** Most the owner spends, transfer fee included. */
    amount: bigint;
    /** A usable tick id: the swap stops on it and the order rests on it. */
    tickId: number;
    /** Least the swap pays out; defaults to no minimum. */
    minimumOutputAmount?: bigint;
    /** Defaults to no bound. */
    feeLimit?: NullableOptions<FeeLimit>;
    /** Initialized tick arrays the swap loads; default 3. */
    maxTickArrays?: number;
  }): Promise<{
    instructions: Instruction[];
    /** `null` when nothing is left for the order. */
    limitOrder: Address | null;
    nftAccount: Address | null;
    quote: QuotePartialFillResult;
  }> {
    const { isAskSide, amount, tickId } = params;
    const minimumOutputAmount = params.minimumOutputAmount ?? 0n;
    const feeLimit = params.feeLimit ?? {
      maxTransferFeeInputMintBps: null,
      maxTransferFeeOutputMintBps: null,
      maxTradingFeeNumerator: null,
    };
    assertU64(amount, "amount");
    if (amount === 0n) {
      throw PoolError.amountIsZero();
    }
    if (!isIntegerIn(tickId, MIN_TICK_ID, MAX_TICK_ID)) {
      throw PoolError.invalidParameters(
        "tickId must be an integer in MIN_TICK_ID..=MAX_TICK_ID",
      );
    }
    assertU64(minimumOutputAmount, "minimumOutputAmount");
    assertFeeLimit(feeLimit);
    const poolAccounts = await this.state.fetchPoolAndTickArrayBitmapExtension(
      params.pool,
    );
    const { pool } = poolAccounts;
    if (!isUsableTickId(tickId, pool.tickSpacing)) {
      throw PoolError.invalidParameters("tickId must be a usable tick id");
    }
    const tokenMint = isAskSide ? pool.tokenXMint : pool.tokenYMint;
    const tokenProgram = getTokenProgram(
      isAskSide ? pool.tokenXFlag : pool.tokenYFlag,
    );
    const [userToken] = await this.resolveTokenAccounts(params.owner.address, [
      { mint: tokenMint, tokenProgram },
    ]);
    const readMint = transferFeeMintReader(this.rpc);
    const [quoted, swap, order] = await Promise.all([
      this.fetchQuoteParams(
        {
          pool: params.pool,
          inputAmount: amount,
          swapForY: isAskSide,
          tickIdLimit: tickId,
          swapper: params.owner.address,
          maxTickArrays: params.maxTickArrays,
          readMint,
        },
        poolAccounts,
      ),
      // The swap's token accounts serve the order too, so the SOL it wraps
      // covers the whole amount.
      this.swapAccounts(
        {
          pool: params.pool,
          tokenXMint: pool.tokenXMint,
          tokenYMint: pool.tokenYMint,
          user: params.owner,
          userTokenIn: userToken,
          payer: params.payer,
          swapForY: isAskSide,
          wrapAmount: amount,
          readMint,
        },
        pool,
      ),
      this.limitOrderAccounts(
        {
          pool: params.pool,
          nftMint: params.nftMint,
          owner: params.owner,
          payer: params.payer,
          tokenMint,
          userToken,
          tokenProgram,
          isAskSide,
          tickArrayIndexes: [tickIndexFromId(tickId, pool.tickSpacing)],
          readMint,
        },
        pool,
      ),
    ]);
    const { inputMint, epoch } = quoted.quoteParams;
    const quote = quotePartialFill({
      ...quoted.quoteParams,
      tickIdLimit: tickId,
    });

    // The unit past the quoted fill is what moves the price over a last
    // stretch without liquidity. The order takes the rest of `amount`.
    let swapAmount = amount;
    let orderAmount = 0n;
    if (quote.amountLeft !== 0n) {
      const offered = calculateTransferFeeIncludedAmount(
        inputMint,
        epoch,
        quote.amountIn - quote.transferFeeIn + 1n,
      ).amount;
      if (offered < amount) {
        swapAmount = offered;
        orderAmount = calculateTransferFeeExcludedAmount(
          inputMint,
          epoch,
          amount - offered,
        ).amount;
      }
    }

    const swapIx = withRemainingAccounts(
      getSwapPartialFillInstruction(
        {
          ...swap.accounts,
          tickArrayBitmapExtension:
            quoted.tickArrayBitmapExtension ?? undefined,
          parameters: {
            inputAmount: swapAmount,
            minimumOutputAmount,
            tickIdLimit: tickId,
            feeLimit,
          },
          remainingAccountsInfo: swap.remainingAccountsInfo,
        },
        { programAddress: this.programAddress },
      ),
      [...swap.remainingAccounts, ...tickArrayMetas(quoted.tickArrays)],
    );
    const orderIx =
      orderAmount === 0n
        ? null
        : withRemainingAccounts(
            getOpenLimitOrderInstruction(
              {
                ...order.accounts,
                parameters: {
                  isAskSide,
                  maxAmount: amount - swapAmount,
                  relativeTick: null,
                  ticks: [{ id: tickId, amount: orderAmount }],
                },
                remainingAccountInfo: order.remainingAccountsInfo,
              },
              { programAddress: this.programAddress },
            ),
            order.remainingAccounts,
          );

    return {
      instructions: [
        ...swap.preInstructions,
        swapIx,
        ...(orderIx ? [orderIx] : []),
        ...swap.postInstructions,
      ],
      limitOrder: orderIx ? order.limitOrder : null,
      nftAccount: orderIx ? order.nftAccount : null,
      quote,
    };
  }

  /** Transfer hook and accounts of an `openLimitOrder` instruction on a pool already read. */
  private async limitOrderAccounts(
    params: {
      pool: Address;
      nftMint: TransactionSigner;
      owner: TransactionSigner;
      payer: TransactionSigner;
      tokenMint: Address;
      userToken: Address;
      tokenProgram: Address;
      isAskSide: boolean;
      tickArrayIndexes: number[];
      tickArrays?: Address[];
      tickArrayBitmapExtension?: Address | null;
      referral?: Address | null;
      nftAccount?: Address;
      transferHook?: AccountMeta[];
      /** Shares the builder's mint reads with the hooks. */
      readMint?: TransferFeeMintReader;
    },
    pool: Pool,
  ) {
    const [
      programAccounts,
      reserve,
      tickArrays,
      tickArrayBitmapExtension,
      limitOrder,
      nftAccount,
    ] = await Promise.all([
      this.programAccounts(),
      deriveReserve(params.tokenMint, params.pool, this.programAddress),
      params.tickArrays ??
        Promise.all(
          params.tickArrayIndexes.map((index) =>
            deriveTickArray(params.pool, index, this.programAddress),
          ),
        ),
      params.tickArrayBitmapExtension !== undefined
        ? params.tickArrayBitmapExtension
        : bitmapExtensionForTickArrays(
            params.pool,
            pool.isBitmapExtensionInitialized,
            params.tickArrayIndexes,
            this.programAddress,
          ),
      deriveLimitOrder(params.nftMint.address, this.programAddress),
      params.nftAccount ??
        findNftAccount(params.nftMint.address, params.owner.address),
    ]);
    const hooks = await resolveInstructionHooks(
      this.rpc,
      {
        [params.isAskSide ? "transferHookX" : "transferHookY"]: {
          metas: params.transferHook,
          leg: {
            mint: params.tokenMint,
            source: params.userToken,
            destination: reserve,
            authority: params.owner.address,
          },
        },
      },
      params.readMint,
    );
    return {
      limitOrder,
      nftAccount,
      remainingAccountsInfo: hooks.remainingAccountsInfo,
      remainingAccounts: [
        ...hooks.remainingAccounts,
        ...tickArrayMetas(tickArrays),
      ],
      accounts: {
        ...programAccounts,
        pool: params.pool,
        nftMint: params.nftMint,
        nftAccount,
        tickArrayBitmapExtension: tickArrayBitmapExtension ?? undefined,
        reserve,
        tokenMint: params.tokenMint,
        limitOrder,
        userToken: params.userToken,
        referral: params.referral ?? undefined,
        payer: params.payer,
        owner: params.owner,
        tokenProgram: params.tokenProgram,
      },
    };
  }

  async cancelLimitOrder(params: {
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
    /** Defaults to the owner's associated token account, created when missing. */
    userTokenX?: Address;
    /** Defaults to the owner's associated token account, created when missing. */
    userTokenY?: Address;
    /** Strictly ascending. Defaults to every tick of the order not yet canceled. */
    tickIds?: number[];
    /** Minimum token X to receive after transfer fees; defaults to no minimum. */
    minAmountX?: bigint;
    /** Minimum token Y to receive after transfer fees; defaults to no minimum. */
    minAmountY?: bigint;
    /** Defaults to the arrays holding `tickIds`. */
    tickArrays?: Address[];
    tokenXProgram?: Address;
    tokenYProgram?: Address;
    /** Defaults to the extension when the pool has one and a tick array lies outside the inline bitmap. */
    tickArrayBitmapExtension?: Address | null;
    nftAccount?: Address;
    referralToken?: Address | null;
    transferHookX?: AccountMeta[];
    transferHookY?: AccountMeta[];
    transferHookReferral?: AccountMeta[];
  }): Promise<{ instructions: Instruction[] }> {
    const minAmountX = params.minAmountX ?? 0n;
    const minAmountY = params.minAmountY ?? 0n;
    assertU64(minAmountX, "minAmountX");
    assertU64(minAmountY, "minAmountY");
    if (params.tickIds) {
      assertCancelTickIds(params.tickIds);
    }
    const [programAccounts, limitOrder, nftAccount] = await Promise.all([
      this.programAccounts(),
      deriveLimitOrder(params.nftMint, this.programAddress),
      params.nftAccount ?? findNftAccount(params.nftMint, params.owner),
    ]);
    const referralToken = params.referralToken;
    const [tickIds, pool, transferHookReferral] = await Promise.all([
      params.tickIds ?? this.uncanceledTickIds(limitOrder),
      this.state.fetchPool(params.pool),
      this.referralHook(
        params.pool,
        referralToken,
        params.transferHookReferral,
      ),
    ]);
    const [tickArrays, tickArrayBitmapExtension] = await Promise.all([
      params.tickArrays ??
        tickArraysForTickIds(
          params.pool,
          tickIds,
          pool.tickSpacing,
          this.programAddress,
        ),
      params.tickArrayBitmapExtension !== undefined
        ? params.tickArrayBitmapExtension
        : bitmapExtensionForTickArrays(
            params.pool,
            pool.isBitmapExtensionInitialized,
            tickIds.map((tickId) => tickIndexFromId(tickId, pool.tickSpacing)),
            this.programAddress,
          ),
    ]);
    const tokenXProgram =
      params.tokenXProgram ?? getTokenProgram(pool.tokenXFlag);
    const tokenYProgram =
      params.tokenYProgram ?? getTokenProgram(pool.tokenYFlag);
    const tokens = [
      {
        mint: params.tokenXMint,
        tokenProgram: tokenXProgram,
        account: params.userTokenX,
      },
      {
        mint: params.tokenYMint,
        tokenProgram: tokenYProgram,
        account: params.userTokenY,
      },
    ];
    const [userTokenX, userTokenY] = await this.resolveTokenAccounts(
      params.owner,
      tokens,
    );
    const { reserveX, reserveY, transferHookX, transferHookY } =
      await reserveTransferLegs({
        pool: params.pool,
        tokenXMint: params.tokenXMint,
        tokenYMint: params.tokenYMint,
        userTokenX,
        userTokenY,
        authority: programAccounts.poolAuthority,
        deposit: false,
        programAddress: this.programAddress,
      });
    const [{ preInstructions, postInstructions }, hooks] = await Promise.all([
      this.prepareTokenAccounts({
        payer: params.signer,
        owner:
          params.owner === params.signer.address ? params.signer : params.owner,
        tokens,
      }),
      resolveInstructionHooks(this.rpc, {
        transferHookX: { metas: params.transferHookX, leg: transferHookX },
        transferHookY: { metas: params.transferHookY, leg: transferHookY },
        transferHookReferral,
      }),
    ]);

    const instruction = getCancelLimitOrderInstruction(
      {
        ...programAccounts,
        pool: params.pool,
        tickArrayBitmapExtension: tickArrayBitmapExtension ?? undefined,
        reserveX,
        reserveY,
        tokenXMint: params.tokenXMint,
        tokenYMint: params.tokenYMint,
        limitOrder,
        nftAccount,
        userTokenX,
        userTokenY,
        referralToken: referralToken ?? undefined,
        signer: params.signer,
        tokenXProgram,
        tokenYProgram,
        parameters: {
          tickIds,
          minAmountX,
          minAmountY,
        },
        remainingAccountInfo: hooks.remainingAccountsInfo,
      },
      { programAddress: this.programAddress },
    );

    return {
      instructions: [
        ...preInstructions,
        withRemainingAccounts(instruction, [
          ...hooks.remainingAccounts,
          ...tickArrayMetas(tickArrays),
        ]),
        ...postInstructions,
      ],
    };
  }

  /** The ticks of an order not yet canceled, ascending. */
  private async uncanceledTickIds(limitOrder: Address): Promise<number[]> {
    const tickIds = (await this.state.decodeLimitOrderData(limitOrder))
      .filter((order) => order.amount !== 0n || order.age !== 0n)
      .map((order) => order.tickId)
      .sort((a, b) => a - b);
    assertCancelTickIds(tickIds);
    return tickIds;
  }

  async closeLimitOrder(params: {
    pool: Address;
    nftMint: Address;
    owner: TransactionSigner;
    rentReceiver: Address;
    nftAccount?: Address;
    /**
     * Defaults to the arrays holding every tick the order was placed on. An
     * explicit list must be ascending by tick array index.
     */
    tickArrays?: Address[];
  }): Promise<{ instructions: Instruction[]; limitOrder: Address }> {
    const [programAccounts, limitOrder, nftAccount] = await Promise.all([
      this.programAccounts(),
      deriveLimitOrder(params.nftMint, this.programAddress),
      params.nftAccount ?? findNftAccount(params.nftMint, params.owner.address),
    ]);
    let tickArrays = params.tickArrays;
    if (tickArrays === undefined) {
      const [orders, { tickSpacing }] = await Promise.all([
        this.state.decodeLimitOrderData(limitOrder),
        this.state.fetchPool(params.pool),
      ]);
      tickArrays = await tickArraysForTickIds(
        params.pool,
        orders.map((order) => order.tickId),
        tickSpacing,
        this.programAddress,
      );
    }
    const instruction = getCloseLimitOrderInstruction(
      {
        ...programAccounts,
        pool: params.pool,
        limitOrder,
        nftMint: params.nftMint,
        nftAccount,
        owner: params.owner,
        rentReceiver: params.rentReceiver,
      },
      { programAddress: this.programAddress },
    );

    return {
      instructions: [
        withRemainingAccounts(instruction, tickArrayMetas(tickArrays)),
      ],
      limitOrder,
    };
  }

  async updateLimitOrderDelegatePermission(params: {
    nftMint: Address;
    owner: TransactionSigner;
    permission: number;
    nftAccount?: Address;
  }): Promise<{ instructions: Instruction[] }> {
    if (
      !isIntegerIn(params.permission, 0, MAX_LIMIT_ORDER_DELEGATE_PERMISSION)
    ) {
      throw PoolError.invalidPermission();
    }
    const [programAccounts, limitOrder, nftAccount] = await Promise.all([
      this.programAccounts(),
      deriveLimitOrder(params.nftMint, this.programAddress),
      params.nftAccount ?? findNftAccount(params.nftMint, params.owner.address),
    ]);
    const instruction = getUpdateLimitOrderDelegatePermissionInstruction(
      {
        ...programAccounts,
        limitOrder,
        nftAccount,
        owner: params.owner,
        permission: params.permission,
      },
      { programAddress: this.programAddress },
    );

    return { instructions: [instruction] };
  }
}
