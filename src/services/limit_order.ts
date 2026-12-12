import { Transaction, type AccountMeta, type PublicKey } from "@solana/web3.js";
import BN from "bn.js";
import { LIMIT_ORDER_MAX_TICK, MAX_TICK_ID, MIN_TICK_ID } from "../constants";
import type { DlmmProClientContext } from "../dlmm_pro";
import { PoolError } from "../errors";
import {
  bitmapExtensionForTickArrays,
  deriveLimitOrder,
  derivePoolAuthority,
  deriveReserve,
  deriveTickArray,
  findNftAccount,
  getTokenProgram,
  isUsableTickId,
  MAX_LIMIT_ORDER_DELEGATE_PERMISSION,
  readClock,
  readTransferFeeMint,
  reserveTransferLegs,
  resolveInstructionHooks,
  tickArrayMetas,
  tickArraysForTickIds,
  tickIndexFromId,
} from "../helpers";
import {
  assertI32,
  assertTickIdLimit,
  assertU64,
  isIntegerIn,
} from "../helpers/validation";
import {
  calculateTransferFeeExcludedAmount,
  calculateTransferFeeIncludedAmount,
  type QuotePartialFillResult,
} from "../quote";
import type { FeeLimit, OpenLimitOrderParameters } from "../types";
import { PoolService } from "./pool";
import { DlmmProProgram } from "./program";

/** Tick array indexes the order's ticks land in; for a relative order, every one its band can resolve them to. */
function orderTickArrayIndexes(
  parameters: OpenLimitOrderParameters,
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
  private readonly pool: PoolService;

  constructor(client: DlmmProClientContext) {
    super(client);
    this.pool = new PoolService(client);
  }

  /** The `nftMint` keypair must co-sign the transaction. */
  async openLimitOrder(params: {
    pool: PublicKey;
    nftMint: PublicKey;
    owner: PublicKey;
    payer: PublicKey;
    tokenMint: PublicKey;
    /** Defaults to the owner's associated token account, created when missing. */
    userToken?: PublicKey;
    parameters: OpenLimitOrderParameters;
    /**
     * Defaults to the arrays holding the order's ticks; for a relative order,
     * every array the band can resolve them to. An explicit list must be
     * ascending by tick array index.
     */
    tickArrays?: PublicKey[];
    tokenProgram?: PublicKey;
    /** Defaults to the extension when the pool has one and a tick array lies outside the inline bitmap. */
    tickArrayBitmapExtension?: PublicKey | null;
    referral?: PublicKey | null;
    nftAccount?: PublicKey;
    /** Hook metas for the token the order deposits; resolved from the mint when omitted. */
    transferHook?: AccountMeta[];
  }): Promise<{
    tx: Transaction;
    limitOrder: PublicKey;
    nftAccount: PublicKey;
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
      if (ticks[index].amount.isZero()) {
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
    const [userToken] = this.resolveTokenAccounts(params.owner, tokens);
    const reserve = deriveReserve(
      params.tokenMint,
      params.pool,
      this.programId,
    );
    const [{ preInstructions, postInstructions }, hooks] = await Promise.all([
      this.prepareTokenAccounts({
        payer: params.payer,
        owner: params.owner,
        tokens,
      }),
      resolveInstructionHooks(this.connection, this.commitment, {
        [isAskSide ? "transferHookX" : "transferHookY"]: {
          metas: params.transferHook,
          leg: {
            mint: params.tokenMint,
            source: userToken,
            destination: reserve,
            authority: params.owner,
          },
        },
      }),
    ]);
    const tickArrayIndexes = orderTickArrayIndexes(
      params.parameters,
      tickSpacing,
    );
    const tickArrays =
      params.tickArrays ??
      tickArrayIndexes.map((index) =>
        deriveTickArray(params.pool, index, this.programId),
      );
    const tickArrayBitmapExtension =
      params.tickArrayBitmapExtension !== undefined
        ? params.tickArrayBitmapExtension
        : bitmapExtensionForTickArrays(
            params.pool,
            pool.isBitmapExtensionInitialized,
            tickArrayIndexes,
            this.programId,
          );
    const limitOrder = deriveLimitOrder(params.nftMint, this.programId);
    const nftAccount =
      params.nftAccount ?? findNftAccount(params.nftMint, params.owner);
    const tx = await this.program.methods
      .openLimitOrder(params.parameters, hooks.remainingAccountsInfo)
      .accountsPartial({
        pool: params.pool,
        nftMint: params.nftMint,
        nftAccount,
        tickArrayBitmapExtension,
        reserve,
        tokenMint: params.tokenMint,
        limitOrder,
        userToken,
        referral: params.referral ?? null,
        payer: params.payer,
        owner: params.owner,
        tokenProgram,
      })
      .remainingAccounts([
        ...hooks.remainingAccounts,
        ...tickArrayMetas(tickArrays),
      ])
      .preInstructions(preInstructions)
      .postInstructions(postInstructions)
      .transaction();

    tx.feePayer = params.payer;
    return { tx, limitOrder, nftAccount };
  }

  /**
   * A limit order that crosses the price, in one transaction: a
   * `swapPartialFill` up to `tickId`, then an order on `tickId` for the rest
   * of `amount`. The order is sized from a quote, so the swap is offered one
   * unit more than the quote fills and no more. When more liquidity sits
   * before the tick at execution, the price stops short of it, the program
   * rejects the order and the transaction reverts. The `nftMint` keypair must
   * co-sign when `limitOrder` is returned.
   */
  async openCrossedLimitOrder(params: {
    pool: PublicKey;
    nftMint: PublicKey;
    owner: PublicKey;
    payer: PublicKey;
    isAskSide: boolean;
    /** Most the owner spends, transfer fee included. */
    amount: BN;
    /** A usable tick id: the swap stops on it and the order rests on it. */
    tickId: number;
    /** Least the swap pays out; defaults to no minimum. */
    minimumOutputAmount?: BN;
    /** Defaults to no bound. */
    feeLimit?: FeeLimit;
    /** Initialized tick arrays the swap loads; default 3. */
    maxTickArrays?: number;
  }): Promise<{
    tx: Transaction;
    /** `null` when the swap fills the whole amount. */
    limitOrder: PublicKey | null;
    nftAccount: PublicKey | null;
    quote: QuotePartialFillResult;
  }> {
    const { isAskSide, amount, tickId } = params;
    assertU64(amount, "amount");
    if (amount.isZero()) {
      throw PoolError.amountIsZero();
    }
    assertTickIdLimit(tickId);
    const pool = await this.state.fetchPool(params.pool);
    if (!isUsableTickId(tickId, pool.tickSpacing)) {
      throw PoolError.invalidParameters("tickId must be a usable tick id");
    }
    const [inputMint, outputMint] = isAskSide
      ? [pool.tokenXMint, pool.tokenYMint]
      : [pool.tokenYMint, pool.tokenXMint];
    const [inputFlag, outputFlag] = isAskSide
      ? [pool.tokenXFlag, pool.tokenYFlag]
      : [pool.tokenYFlag, pool.tokenXFlag];
    const [quoted, transferFeeMint, { epoch }, tokens] = await Promise.all([
      this.pool.quotePartialFill({
        pool: params.pool,
        inputAmount: amount,
        swapForY: isAskSide,
        tickIdLimit: tickId,
        swapper: params.owner,
        maxTickArrays: params.maxTickArrays,
      }),
      readTransferFeeMint(this.connection, inputMint, this.commitment),
      readClock(this.connection, this.commitment),
      this.prepareTokenAccounts({
        payer: params.payer,
        owner: params.owner,
        tokens: [
          {
            mint: inputMint,
            tokenProgram: getTokenProgram(inputFlag),
            wrapAmount: amount,
          },
          { mint: outputMint, tokenProgram: getTokenProgram(outputFlag) },
        ],
      }),
    ]);
    const { quote } = quoted;
    const [userTokenIn, userTokenOut] = tokens.accounts;

    // The unit past the quoted fill is what moves the price over a last
    // stretch without liquidity. The order takes the rest of `amount`.
    let swapAmount = amount;
    let orderAmount = new BN(0);
    if (!quote.amountLeft.isZero()) {
      const offered = calculateTransferFeeIncludedAmount(
        transferFeeMint,
        epoch,
        quote.amountIn.sub(quote.transferFeeIn).addn(1),
      ).amount;
      if (offered.lt(amount)) {
        swapAmount = offered;
        orderAmount = calculateTransferFeeExcludedAmount(
          transferFeeMint,
          epoch,
          amount.sub(offered),
        ).amount;
      }
    }

    const swap = await this.pool.swapPartialFill({
      pool: params.pool,
      tokenXMint: pool.tokenXMint,
      tokenYMint: pool.tokenYMint,
      userTokenIn,
      userTokenOut,
      user: params.owner,
      swapForY: isAskSide,
      tickArrays: quoted.tickArrays,
      tickArrayBitmapExtension: quoted.tickArrayBitmapExtension,
      parameters: {
        inputAmount: swapAmount,
        minimumOutputAmount: params.minimumOutputAmount ?? new BN(0),
        tickIdLimit: tickId,
        feeLimit: params.feeLimit ?? {
          maxTransferFeeInputMintBps: null,
          maxTransferFeeOutputMintBps: null,
          maxTradingFeeNumerator: null,
        },
      },
    });
    const order = orderAmount.isZero()
      ? null
      : await this.openLimitOrder({
          pool: params.pool,
          nftMint: params.nftMint,
          owner: params.owner,
          payer: params.payer,
          tokenMint: inputMint,
          userToken: userTokenIn,
          parameters: {
            isAskSide,
            maxAmount: amount.sub(swapAmount),
            relativeTick: null,
            ticks: [{ id: tickId, amount: orderAmount }],
          },
        });

    // One preparation of the token accounts serves both instructions, in
    // place of each builder's own.
    const programInstructions = (built: Transaction) =>
      built.instructions.filter((ix) => ix.programId.equals(this.programId));
    const tx = new Transaction().add(
      ...tokens.preInstructions,
      ...programInstructions(swap.tx),
      ...(order ? programInstructions(order.tx) : []),
      ...tokens.postInstructions,
    );
    tx.feePayer = params.payer;
    return {
      tx,
      limitOrder: order?.limitOrder ?? null,
      nftAccount: order?.nftAccount ?? null,
      quote,
    };
  }

  async cancelLimitOrder(params: {
    pool: PublicKey;
    nftMint: PublicKey;
    owner: PublicKey;
    /**
     * Owner or an approved delegate. A delegate withdraws only to the owner's
     * associated token accounts.
     */
    signer: PublicKey;
    tokenXMint: PublicKey;
    tokenYMint: PublicKey;
    /** Defaults to the owner's associated token account, created when missing. */
    userTokenX?: PublicKey;
    /** Defaults to the owner's associated token account, created when missing. */
    userTokenY?: PublicKey;
    /** Strictly ascending. Defaults to every tick of the order not yet canceled. */
    tickIds?: number[];
    /** Minimum token X to receive after transfer fees; defaults to no minimum. */
    minAmountX?: BN;
    /** Minimum token Y to receive after transfer fees; defaults to no minimum. */
    minAmountY?: BN;
    /** Defaults to the arrays holding `tickIds`. */
    tickArrays?: PublicKey[];
    tokenXProgram?: PublicKey;
    tokenYProgram?: PublicKey;
    /** Defaults to the extension when the pool has one and a tick array lies outside the inline bitmap. */
    tickArrayBitmapExtension?: PublicKey | null;
    nftAccount?: PublicKey;
    referralToken?: PublicKey | null;
    transferHookX?: AccountMeta[];
    transferHookY?: AccountMeta[];
    transferHookReferral?: AccountMeta[];
  }): Promise<{ tx: Transaction }> {
    const minAmountX = params.minAmountX ?? new BN(0);
    const minAmountY = params.minAmountY ?? new BN(0);
    assertU64(minAmountX, "minAmountX");
    assertU64(minAmountY, "minAmountY");
    const limitOrder = deriveLimitOrder(params.nftMint, this.programId);
    const referralToken = params.referralToken;
    const tickIds =
      params.tickIds ??
      (await this.state.decodeLimitOrderData(limitOrder))
        .filter((order) => !order.amount.isZero() || !order.age.isZero())
        .map((order) => order.tickId)
        .sort((a, b) => a - b);
    assertCancelTickIds(tickIds);
    const [pool, transferHookReferral] = await Promise.all([
      this.state.fetchPool(params.pool),
      this.referralHook(
        params.pool,
        referralToken,
        params.transferHookReferral,
      ),
    ]);
    const tickArrays =
      params.tickArrays ??
      tickArraysForTickIds(
        params.pool,
        tickIds,
        pool.tickSpacing,
        this.programId,
      );
    const tickArrayBitmapExtension =
      params.tickArrayBitmapExtension !== undefined
        ? params.tickArrayBitmapExtension
        : bitmapExtensionForTickArrays(
            params.pool,
            pool.isBitmapExtensionInitialized,
            tickIds.map((tickId) => tickIndexFromId(tickId, pool.tickSpacing)),
            this.programId,
          );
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
    const [userTokenX, userTokenY] = this.resolveTokenAccounts(
      params.owner,
      tokens,
    );
    const { reserveX, reserveY, transferHookX, transferHookY } =
      reserveTransferLegs({
        pool: params.pool,
        tokenXMint: params.tokenXMint,
        tokenYMint: params.tokenYMint,
        userTokenX,
        userTokenY,
        authority: derivePoolAuthority(this.programId),
        deposit: false,
        programId: this.programId,
      });
    const [{ preInstructions, postInstructions }, hooks] = await Promise.all([
      this.prepareTokenAccounts({
        payer: params.signer,
        owner: params.owner,
        ownerSigns: params.signer.equals(params.owner),
        tokens,
      }),
      resolveInstructionHooks(this.connection, this.commitment, {
        transferHookX: { metas: params.transferHookX, leg: transferHookX },
        transferHookY: { metas: params.transferHookY, leg: transferHookY },
        transferHookReferral,
      }),
    ]);

    const tx = await this.program.methods
      .cancelLimitOrder(
        {
          tickIds,
          minAmountX,
          minAmountY,
        },
        hooks.remainingAccountsInfo,
      )
      .accountsPartial({
        pool: params.pool,
        tickArrayBitmapExtension,
        reserveX,
        reserveY,
        tokenXMint: params.tokenXMint,
        tokenYMint: params.tokenYMint,
        limitOrder,
        nftAccount:
          params.nftAccount ?? findNftAccount(params.nftMint, params.owner),
        userTokenX,
        userTokenY,
        referralToken: referralToken ?? null,
        signer: params.signer,
        tokenXProgram,
        tokenYProgram,
      })
      .remainingAccounts([
        ...hooks.remainingAccounts,
        ...tickArrayMetas(tickArrays),
      ])
      .preInstructions(preInstructions)
      .postInstructions(postInstructions)
      .transaction();

    tx.feePayer = params.signer;
    return { tx };
  }

  async closeLimitOrder(params: {
    pool: PublicKey;
    nftMint: PublicKey;
    owner: PublicKey;
    rentReceiver: PublicKey;
    nftAccount?: PublicKey;
    /**
     * Defaults to the arrays holding every tick the order was placed on. An
     * explicit list must be ascending by tick array index.
     */
    tickArrays?: PublicKey[];
  }): Promise<{ tx: Transaction; limitOrder: PublicKey }> {
    const limitOrder = deriveLimitOrder(params.nftMint, this.programId);
    let tickArrays = params.tickArrays;
    if (tickArrays === undefined) {
      const [orders, { tickSpacing }] = await Promise.all([
        this.state.decodeLimitOrderData(limitOrder),
        this.state.fetchPool(params.pool),
      ]);
      tickArrays = tickArraysForTickIds(
        params.pool,
        orders.map((order) => order.tickId),
        tickSpacing,
        this.programId,
      );
    }
    const tx = await this.program.methods
      .closeLimitOrder()
      .accountsPartial({
        pool: params.pool,
        limitOrder,
        nftMint: params.nftMint,
        nftAccount:
          params.nftAccount ?? findNftAccount(params.nftMint, params.owner),
        owner: params.owner,
        rentReceiver: params.rentReceiver,
      })
      .remainingAccounts(tickArrayMetas(tickArrays))
      .transaction();

    tx.feePayer = params.owner;
    return { tx, limitOrder };
  }

  async updateLimitOrderDelegatePermission(params: {
    nftMint: PublicKey;
    owner: PublicKey;
    permission: number;
    nftAccount?: PublicKey;
  }): Promise<{ tx: Transaction }> {
    if (
      !isIntegerIn(params.permission, 0, MAX_LIMIT_ORDER_DELEGATE_PERMISSION)
    ) {
      throw PoolError.invalidPermission();
    }
    const tx = await this.program.methods
      .updateLimitOrderDelegatePermission(params.permission)
      .accountsPartial({
        limitOrder: deriveLimitOrder(params.nftMint, this.programId),
        nftAccount:
          params.nftAccount ?? findNftAccount(params.nftMint, params.owner),
        owner: params.owner,
      })
      .transaction();

    tx.feePayer = params.owner;
    return { tx };
  }
}
