import { BN, type IdlEvents } from "@coral-xyz/anchor";
import {
  ExtensionType,
  getAssociatedTokenAddressSync,
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
} from "@solana/spl-token";
import {
  Keypair,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  Transaction,
} from "@solana/web3.js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  buildLiquidityShape,
  deriveLimitOrder,
  deriveReserve,
  deriveTickArrayBitmapExtension,
  DlmmProClient,
  getSqrtPriceFromTickId,
  LimitOrderDelegatePermission,
  limitOrderDelegatePermissionMask,
  limitOrderTicksFromShape,
  MAX_TICK_ID,
  PoolErrorCode,
  relativeTickFromSlippage,
  StrategyType,
  tickArraysForTickIds,
  wrapSOLInstruction,
  type DlmmProTypes,
  type FeeLimit,
} from "../src";
import {
  accountExists,
  big,
  createAndFundWallet,
  createFundedMarket,
  createNativeMint,
  createSvmConnection,
  createToken2022Mint,
  defaultStaticConfigArgs,
  findEvent,
  getExtensionBitmapSetIndicesFromState,
  getOrCreateAssociatedTokenAccount,
  getTokenAmount,
  gridWeights,
  initializeStaticPool,
  initializeSVM,
  lpAccounts,
  mintSplTokenTo,
  openFundedPosition,
  pushPrice,
  seedPoolLiquidity,
  sendTransaction,
  sendTransactionExpectingError,
  type Market,
} from "./helpers";

type CancelEvent = IdlEvents<DlmmProTypes>["evtCancelLimitOrder"];

describe("limit orders", () => {
  const svm = initializeSVM();
  const connection = createSvmConnection(svm);
  const client = new DlmmProClient(connection);
  const tickSpacing = 1;
  const askTickId = 2;
  const bidTickId = -2;
  const orderAmount = new BN(100_000);
  // Large enough to fill every order the tests rest near the opening price.
  const sweepAmount = new BN(1_000_000_000);

  let market: Market;

  beforeAll(async () => {
    market = await createFundedMarket({ svm, client });
  });

  async function seededPool(): Promise<PublicKey> {
    const pool = await initializeStaticPool(svm, client, market);
    await seedPoolLiquidity(svm, client, market, pool);
    return pool;
  }

  async function openOrder(args: {
    pool: PublicKey;
    isAskSide: boolean;
    ticks: { id: number; amount: BN }[];
    relativeTick?: {
      spacingAlignedMinTickId: number;
      spacingAlignedMaxTickId: number;
    } | null;
    referral?: PublicKey;
  }) {
    const nftMintKp = Keypair.generate();
    const opened = await client.limitOrder.openLimitOrder({
      pool: args.pool,
      nftMint: nftMintKp.publicKey,
      owner: market.lpOwner.publicKey,
      payer: market.payer.publicKey,
      tokenMint: args.isAskSide ? market.tokenXMint : market.tokenYMint,
      userToken: args.isAskSide ? market.lpTokenX : market.lpTokenY,
      parameters: {
        isAskSide: args.isAskSide,
        maxAmount: args.ticks.reduce(
          (sum, tick) => sum.add(tick.amount),
          new BN(0),
        ),
        relativeTick: args.relativeTick ?? null,
        ticks: args.ticks,
      },
      referral: args.referral,
    });
    sendTransaction(svm, opened.tx, [market.payer, market.lpOwner, nftMintKp]);
    return {
      nftMint: nftMintKp.publicKey,
      tickIds: args.ticks.map((tick) => tick.id),
      limitOrder: opened.limitOrder,
    };
  }

  /** Cancels and closes the order, checking the owner receives what the event reports. */
  async function cancelAndClose(args: {
    pool: PublicKey;
    nftMint: PublicKey;
    tickIds: number[];
    limitOrder: PublicKey;
    referralToken?: PublicKey;
  }): Promise<CancelEvent> {
    const xBefore = getTokenAmount(svm, market.lpTokenX);
    const yBefore = getTokenAmount(svm, market.lpTokenY);
    const { tx: cancelTx } = await client.limitOrder.cancelLimitOrder({
      ...lpAccounts(market, args.pool, args.nftMint),
      tickIds: args.tickIds,
      referralToken: args.referralToken,
    });
    const cancelled = findEvent(
      sendTransaction(svm, cancelTx, [market.lpOwner]),
      "evtCancelLimitOrder",
    );
    expect({
      x: getTokenAmount(svm, market.lpTokenX).sub(xBefore).toString(),
      y: getTokenAmount(svm, market.lpTokenY).sub(yBefore).toString(),
      tickIds: cancelled.tickIds,
    }).toEqual({
      x: cancelled.ownerAmountX.toString(),
      y: cancelled.ownerAmountY.toString(),
      tickIds: args.tickIds,
    });

    const { tx: closeTx } = await client.limitOrder.closeLimitOrder({
      pool: args.pool,
      nftMint: args.nftMint,
      owner: market.lpOwner.publicKey,
      rentReceiver: market.lpOwner.publicKey,
    });
    sendTransaction(svm, closeTx, [market.lpOwner]);
    expect(accountExists(svm, args.limitOrder)).toBe(false);
    return cancelled;
  }

  /** A fully filled ask returns no X but its fee share, and Y for the fill. */
  function expectFilledAsk(cancelled: CancelEvent, limitOrderFee: BN) {
    expect(big(limitOrderFee)).toBeGreaterThan(0n);
    expect(cancelled.ownerFeeX.toString()).toBe(limitOrderFee.toString());
    expect(cancelled.ownerAmountX.toString()).toBe(limitOrderFee.toString());
    expect(big(cancelled.ownerAmountY)).toBeGreaterThan(0n);
  }

  it("opens, updates permission, cancels, and closes an unfilled ask", async () => {
    const pool = await seededPool();
    const reserveBefore = getTokenAmount(
      svm,
      deriveReserve(market.tokenXMint, pool),
    );
    const opened = await openOrder({
      pool,
      isAskSide: true,
      ticks: [{ id: askTickId, amount: orderAmount }],
    });

    expect(opened.limitOrder.toBase58()).toBe(
      deriveLimitOrder(opened.nftMint).toBase58(),
    );
    expect(
      getTokenAmount(svm, deriveReserve(market.tokenXMint, pool))
        .sub(reserveBefore)
        .eq(orderAmount),
    ).toBe(true);

    const permission = limitOrderDelegatePermissionMask([
      LimitOrderDelegatePermission.CancelLimitOrder,
    ]);
    const { tx: permTx } =
      await client.limitOrder.updateLimitOrderDelegatePermission({
        nftMint: opened.nftMint,
        owner: market.lpOwner.publicKey,
        permission,
      });
    sendTransaction(svm, permTx, [market.lpOwner]);
    expect(
      (await client.state.fetchLimitOrder(opened.limitOrder))
        .delegatePermission,
    ).toBe(permission);

    const cancelled = await cancelAndClose({ pool, ...opened });
    expect(cancelled.ownerAmountX.toString()).toBe(orderAmount.toString());
    expect(cancelled.ownerAmountY.toString()).toBe("0");
  });

  it("opens, cancels, and closes an unfilled bid", async () => {
    const pool = await seededPool();
    const reserveBefore = getTokenAmount(
      svm,
      deriveReserve(market.tokenYMint, pool),
    );
    const opened = await openOrder({
      pool,
      isAskSide: false,
      ticks: [{ id: bidTickId, amount: orderAmount }],
    });
    expect(
      getTokenAmount(svm, deriveReserve(market.tokenYMint, pool))
        .sub(reserveBefore)
        .eq(orderAmount),
    ).toBe(true);

    const cancelled = await cancelAndClose({ pool, ...opened });
    expect(cancelled.ownerAmountX.toString()).toBe("0");
    expect(cancelled.ownerAmountY.toString()).toBe(orderAmount.toString());
  });

  it("fills an ask via swap then collects Y on cancel", async () => {
    const pool = await seededPool();
    const opened = await openOrder({
      pool,
      isAskSide: true,
      ticks: [{ id: askTickId, amount: orderAmount }],
    });
    const { limitOrderFee } = findEvent(
      await pushPrice(svm, client, market, pool, "up", sweepAmount),
      "evtSwap",
    );

    expectFilledAsk(await cancelAndClose({ pool, ...opened }), limitOrderFee);
  });

  it("fills a bid via swap then collects X on cancel", async () => {
    const pool = await seededPool();
    const opened = await openOrder({
      pool,
      isAskSide: false,
      ticks: [{ id: bidTickId, amount: orderAmount }],
    });
    const { limitOrderFee } = findEvent(
      await pushPrice(svm, client, market, pool, "down", sweepAmount),
      "evtSwap",
    );

    const cancelled = await cancelAndClose({ pool, ...opened });
    expect(big(limitOrderFee)).toBeGreaterThan(0n);
    expect(cancelled.ownerFeeY.toString()).toBe(limitOrderFee.toString());
    expect(cancelled.ownerAmountY.toString()).toBe(limitOrderFee.toString());
    expect(big(cancelled.ownerAmountX)).toBeGreaterThan(0n);
  });

  it("cancels a partially filled ask for leftover X and filled Y", async () => {
    const pool = await seededPool();
    const amount = new BN(1_000_000_000);
    const opened = await openOrder({
      pool,
      isAskSide: true,
      ticks: [{ id: askTickId, amount }],
    });
    const { limitOrderFee } = findEvent(
      await pushPrice(svm, client, market, pool, "up", new BN(100_000_000)),
      "evtSwap",
    );

    const cancelled = await cancelAndClose({ pool, ...opened });
    expect(big(limitOrderFee)).toBeGreaterThan(0n);
    expect(cancelled.ownerFeeX.toString()).toBe(limitOrderFee.toString());
    const leftover = cancelled.ownerAmountX.sub(cancelled.ownerFeeX);
    expect(big(leftover)).toBeGreaterThan(0n);
    expect(big(leftover)).toBeLessThan(big(amount));
    expect(big(cancelled.ownerAmountY)).toBeGreaterThan(0n);
  });

  it("opens, fills, and cancels a multi-tick ask", async () => {
    const pool = await seededPool();
    const opened = await openOrder({
      pool,
      isAskSide: true,
      ticks: [2, 3, 4].map((id) => ({ id, amount: orderAmount })),
    });
    expect(
      (await client.state.decodeLimitOrderData(opened.limitOrder)).length,
    ).toBe(opened.tickIds.length);

    const { limitOrderFee } = findEvent(
      await pushPrice(svm, client, market, pool, "up", sweepAmount),
      "evtSwap",
    );

    expectFilledAsk(await cancelAndClose({ pool, ...opened }), limitOrderFee);
  });

  it("opens an ask from a relative tick offset", async () => {
    const pool = await seededPool();
    const opened = await openOrder({
      pool,
      isAskSide: true,
      ticks: [{ id: askTickId, amount: orderAmount }],
      relativeTick: {
        spacingAlignedMinTickId: -10,
        spacingAlignedMaxTickId: 10,
      },
    });
    const legs = await client.state.decodeLimitOrderData(opened.limitOrder);
    expect(legs[0].tickId).toBe(askTickId);

    const { limitOrderFee } = findEvent(
      await pushPrice(svm, client, market, pool, "up", sweepAmount),
      "evtSwap",
    );

    expectFilledAsk(await cancelAndClose({ pool, ...opened }), limitOrderFee);
  });

  it("cancels every remaining tick and closes without listing ticks", async () => {
    const pool = await seededPool();
    const opened = await openOrder({
      pool,
      isAskSide: true,
      ticks: [2, 3, 4].map((id) => ({ id, amount: orderAmount })),
    });
    const cancelArgs = lpAccounts(market, pool, opened.nftMint);

    const { tx: cancelTx } =
      await client.limitOrder.cancelLimitOrder(cancelArgs);
    const cancelled = findEvent(
      sendTransaction(svm, cancelTx, [market.lpOwner]),
      "evtCancelLimitOrder",
    );
    expect(cancelled.tickIds).toEqual(opened.tickIds);
    expect(cancelled.ownerAmountX.toString()).toBe(
      orderAmount.muln(3).toString(),
    );
    await expect(
      client.limitOrder.cancelLimitOrder(cancelArgs),
    ).rejects.toMatchObject({ code: PoolErrorCode.InvalidParameters });

    const { tx: closeTx } = await client.limitOrder.closeLimitOrder({
      pool,
      nftMint: opened.nftMint,
      owner: market.lpOwner.publicKey,
      rentReceiver: market.lpOwner.publicKey,
    });
    sendTransaction(svm, closeTx, [market.lpOwner]);
    expect(accountExists(svm, opened.limitOrder)).toBe(false);
  });

  it("pays the referral its cut of a filled order's fee on cancel", async () => {
    const pool = await seededPool();
    const referral = Keypair.generate().publicKey;
    const referralToken = getOrCreateAssociatedTokenAccount(
      svm,
      market.payer,
      market.tokenXMint,
      referral,
    );
    const opened = await openOrder({
      pool,
      isAskSide: true,
      ticks: [{ id: askTickId, amount: orderAmount }],
      referral,
    });
    const { limitOrderFee } = findEvent(
      await pushPrice(svm, client, market, pool, "up", sweepAmount),
      "evtSwap",
    );

    const referralBefore = getTokenAmount(svm, referralToken);
    const cancelled = await cancelAndClose({ pool, ...opened, referralToken });
    expect(big(cancelled.referralFee)).toBeGreaterThan(0n);
    expect(cancelled.referralFeesOnTokenX).toBe(true);
    expect(
      getTokenAmount(svm, referralToken).sub(referralBefore).toString(),
    ).toBe(cancelled.referralFee.toString());
    expect(cancelled.ownerFeeX.add(cancelled.referralFee).toString()).toBe(
      limitOrderFee.toString(),
    );
  });

  it("passes the bitmap extension for an ask outside the inline bitmap", async () => {
    const pool = await seededPool();
    const { tx: extTx } = await client.pool.initializeTickBitmapExtension({
      pool,
      funder: market.payer.publicKey,
    });
    sendTransaction(svm, extTx, [market.payer]);
    const extension = deriveTickArrayBitmapExtension(pool);
    const outerTickId = 65_600;

    const opened = await openOrder({
      pool,
      isAskSide: true,
      ticks: [{ id: outerTickId, amount: orderAmount }],
    });
    expect(
      getExtensionBitmapSetIndicesFromState(
        await client.state.fetchTickArrayBitmapExtension(extension),
      ),
    ).toContain(512);

    await cancelAndClose({ pool, ...opened });
    expect(
      getExtensionBitmapSetIndicesFromState(
        await client.state.fetchTickArrayBitmapExtension(extension),
      ),
    ).not.toContain(512);
  });

  it("omits an uninitialized extension when a relative band crosses the inline bitmap", async () => {
    // Tick array 511 is the last inline one; the band reaches into 512.
    const pool = await initializeStaticPool(svm, client, market, {
      initialSqrtPrice: getSqrtPriceFromTickId(65_500),
    });
    const poolState = await client.state.fetchPool(pool);
    expect(poolState.isBitmapExtensionInitialized).toBe(0);

    const opened = await openOrder({
      pool,
      isAskSide: true,
      ticks: [{ id: askTickId, amount: orderAmount }],
      relativeTick: {
        spacingAlignedMinTickId: 65_490,
        spacingAlignedMaxTickId: 65_600,
      },
    });
    const legs = await client.state.decodeLimitOrderData(opened.limitOrder);
    expect(legs[0].tickId).toBe(poolState.tickCurrentId + askTickId);
  });

  it("rejects ticks off the pool spacing and accepts an aligned relative band", async () => {
    const spacing = 10;
    const pool = await initializeStaticPool(svm, client, market, {
      configArgs: { ...defaultStaticConfigArgs(), tickSpacing: spacing },
    });
    await seedPoolLiquidity(svm, client, market, pool, [
      { tickLowerId: -200, tickUpperId: 200 },
    ]);
    const openArgs = {
      pool,
      owner: market.lpOwner.publicKey,
      payer: market.payer.publicKey,
      tokenMint: market.tokenXMint,
      userToken: market.lpTokenX,
    };

    await expect(
      client.limitOrder.openLimitOrder({
        ...openArgs,
        nftMint: Keypair.generate().publicKey,
        parameters: {
          isAskSide: true,
          maxAmount: orderAmount,
          relativeTick: {
            spacingAlignedMinTickId: -15,
            spacingAlignedMaxTickId: 20,
          },
          ticks: [{ id: 1, amount: orderAmount }],
        },
      }),
    ).rejects.toMatchObject({ code: PoolErrorCode.InvalidParameters });
    await expect(
      client.limitOrder.openLimitOrder({
        ...openArgs,
        nftMint: Keypair.generate().publicKey,
        parameters: {
          isAskSide: true,
          maxAmount: orderAmount,
          relativeTick: null,
          ticks: [{ id: 5, amount: orderAmount }],
        },
      }),
    ).rejects.toMatchObject({ code: PoolErrorCode.InvalidParameters });

    const { tickCurrentId } = await client.state.fetchPool(pool);
    const relativeTick = relativeTickFromSlippage({
      currentTickId: tickCurrentId,
      tickSpacing: spacing,
      slippageTicks: 20,
    });
    expect(relativeTick).toEqual({
      spacingAlignedMinTickId: -20,
      spacingAlignedMaxTickId: 20,
    });
    const opened = await openOrder({
      pool,
      isAskSide: true,
      ticks: [{ id: 1, amount: orderAmount }],
      relativeTick,
    });
    const legs = await client.state.decodeLimitOrderData(opened.limitOrder);
    expect(legs.map((leg) => leg.tickId)).toEqual([spacing]);
  });

  it("requires the relative slippage to be a multiple of the spacing", () => {
    expect(() =>
      relativeTickFromSlippage({
        currentTickId: 0,
        tickSpacing: 10,
        slippageTicks: 15,
      }),
    ).toThrow(
      expect.objectContaining({ code: PoolErrorCode.InvalidParameters }),
    );
  });

  it("accepts a relative order when an unused band edge exceeds the tick range", async () => {
    const currentTickId = MAX_TICK_ID - 2;
    const pool = await initializeStaticPool(svm, client, market, {
      initialSqrtPrice: getSqrtPriceFromTickId(currentTickId),
    });
    const opened = await openOrder({
      pool,
      isAskSide: true,
      relativeTick: {
        spacingAlignedMinTickId: currentTickId,
        spacingAlignedMaxTickId: MAX_TICK_ID,
      },
      ticks: [{ id: 1, amount: orderAmount }],
    });

    const legs = await client.state.decodeLimitOrderData(opened.limitOrder);
    expect(legs.map((leg) => leg.tickId)).toEqual([currentTickId + 1]);
  });

  describe("strategy shapes", () => {
    const unitAmount = new BN(10_000);
    const shapeArgs = {
      minTickId: -20,
      maxTickId: 20,
      tickSpacing: 10,
      currentTickId: 0,
    };

    it.each([
      { name: "Spot", strategy: StrategyType.Spot },
      { name: "Curve", strategy: StrategyType.Curve },
      { name: "BidAsk", strategy: StrategyType.BidAsk },
      { name: "Wave", strategy: StrategyType.Wave },
      {
        name: "Custom",
        strategy: StrategyType.Custom,
        weights: gridWeights(-20, 10, [4, 3, 2, 1, 1]),
      },
      {
        name: "Custom with a zero gap",
        strategy: StrategyType.Custom,
        weights: gridWeights(-20, 10, [3, 2, 0, 2, 3]),
      },
    ])(
      "opens bid and ask ladders from a $name shape",
      async ({ strategy, weights }) => {
        const pool = await seededPool();
        const shape = buildLiquidityShape({
          strategy,
          ...shapeArgs,
          weights,
        });
        const ask = limitOrderTicksFromShape({
          shape,
          side: "ask",
          unitAmount,
        });
        const bid = limitOrderTicksFromShape({
          shape,
          side: "bid",
          unitAmount,
        });

        const openedAsk = await openOrder({
          pool,
          isAskSide: true,
          ticks: ask.ticks,
        });
        const openedBid = await openOrder({
          pool,
          isAskSide: false,
          ticks: bid.ticks,
        });

        const askLegs = await client.state.decodeLimitOrderData(
          openedAsk.limitOrder,
        );
        const bidLegs = await client.state.decodeLimitOrderData(
          openedBid.limitOrder,
        );
        expect(askLegs.map((leg) => leg.tickId)).toEqual(openedAsk.tickIds);
        expect(askLegs.map((leg) => leg.amount.toString())).toEqual(
          ask.ticks.map((tick) => tick.amount.toString()),
        );
        expect(bidLegs.map((leg) => leg.tickId)).toEqual(openedBid.tickIds);
        expect(bidLegs.map((leg) => leg.amount.toString())).toEqual(
          bid.ticks.map((tick) => tick.amount.toString()),
        );

        await cancelAndClose({ pool, ...openedAsk });
        await cancelAndClose({ pool, ...openedBid });
      },
    );

    it("opens a relative Curve ask from the same shape columns", async () => {
      const pool = await seededPool();
      const shape = buildLiquidityShape({
        strategy: StrategyType.Curve,
        minTickId: -2,
        maxTickId: 2,
        tickSpacing,
        currentTickId: 0,
      });
      const ask = limitOrderTicksFromShape({
        shape,
        side: "ask",
        unitAmount,
        relative: true,
      });
      expect(ask.ticks.map((tick) => tick.id)).toEqual([1, 2]);

      const opened = await openOrder({
        pool,
        isAskSide: true,
        ticks: ask.ticks,
        relativeTick: {
          spacingAlignedMinTickId: -20,
          spacingAlignedMaxTickId: 20,
        },
      });
      const legs = await client.state.decodeLimitOrderData(opened.limitOrder);
      expect(legs.map((leg) => leg.tickId)).toEqual([1, 2]);
      expect(legs.map((leg) => leg.amount.toString())).toEqual(
        ask.ticks.map((tick) => tick.amount.toString()),
      );

      await cancelAndClose({ pool, ...opened });
    });

    it("opens a one-sided Curve ask above the market", async () => {
      const pool = await seededPool();
      const shape = buildLiquidityShape({
        strategy: StrategyType.Curve,
        minTickId: 20,
        maxTickId: 60,
        tickSpacing: 10,
        currentTickId: 0,
      });
      expect(() =>
        limitOrderTicksFromShape({
          shape,
          side: "bid",
          unitAmount,
        }),
      ).toThrow(
        expect.objectContaining({ code: PoolErrorCode.InvalidParameters }),
      );

      const ask = limitOrderTicksFromShape({
        shape,
        side: "ask",
        unitAmount,
      });
      expect(ask.ticks[0].id).toBeGreaterThanOrEqual(0);

      const opened = await openOrder({
        pool,
        isAskSide: true,
        ticks: ask.ticks,
      });
      expect(
        (await client.state.decodeLimitOrderData(opened.limitOrder)).map(
          (leg) => leg.tickId,
        ),
      ).toEqual(opened.tickIds);

      await cancelAndClose({ pool, ...opened });
    });

    it("opens a one-sided Curve bid below the market", async () => {
      const pool = await seededPool();
      const shape = buildLiquidityShape({
        strategy: StrategyType.Curve,
        minTickId: -60,
        maxTickId: -20,
        tickSpacing: 10,
        currentTickId: 0,
      });
      expect(() =>
        limitOrderTicksFromShape({
          shape,
          side: "ask",
          unitAmount,
        }),
      ).toThrow(
        expect.objectContaining({ code: PoolErrorCode.InvalidParameters }),
      );

      const bid = limitOrderTicksFromShape({
        shape,
        side: "bid",
        unitAmount,
      });
      expect(bid.ticks[bid.ticks.length - 1].id).toBeLessThanOrEqual(0);

      const opened = await openOrder({
        pool,
        isAskSide: false,
        ticks: bid.ticks,
      });
      expect(
        (await client.state.decodeLimitOrderData(opened.limitOrder)).map(
          (leg) => leg.tickId,
        ),
      ).toEqual(opened.tickIds);

      await cancelAndClose({ pool, ...opened });
    });

    it("rests a bid on the active tick when includeActiveTick is set", async () => {
      const pool = await seededPool();
      const shape = buildLiquidityShape({
        strategy: StrategyType.Curve,
        ...shapeArgs,
      });
      const bid = limitOrderTicksFromShape({
        shape,
        side: "bid",
        unitAmount,
        includeActiveTick: true,
      });
      expect(bid.ticks[bid.ticks.length - 1].id).toBe(0);

      const opened = await openOrder({
        pool,
        isAskSide: false,
        ticks: bid.ticks,
      });
      expect(
        (await client.state.decodeLimitOrderData(opened.limitOrder)).map(
          (leg) => leg.tickId,
        ),
      ).toEqual(opened.tickIds);

      await cancelAndClose({ pool, ...opened });
    });
  });

  it("rejects empty, unsorted, and zero-amount ticks", async () => {
    const pool = await initializeStaticPool(svm, client, market);
    const openArgs = {
      pool,
      owner: market.lpOwner.publicKey,
      payer: market.payer.publicKey,
      tokenMint: market.tokenXMint,
      userToken: market.lpTokenX,
      tickArrays: tickArraysForTickIds(pool, [2, 3, 4], tickSpacing),
    };
    await expect(
      client.limitOrder.openLimitOrder({
        ...openArgs,
        nftMint: Keypair.generate().publicKey,
        parameters: {
          isAskSide: true,
          maxAmount: orderAmount,
          relativeTick: null,
          ticks: [],
        },
      }),
    ).rejects.toMatchObject({ code: PoolErrorCode.InvalidParameters });
    await expect(
      client.limitOrder.openLimitOrder({
        ...openArgs,
        nftMint: Keypair.generate().publicKey,
        parameters: {
          isAskSide: true,
          maxAmount: orderAmount.muln(2),
          relativeTick: null,
          ticks: [
            { id: 4, amount: orderAmount },
            { id: 2, amount: orderAmount },
          ],
        },
      }),
    ).rejects.toMatchObject({ code: PoolErrorCode.InvalidParameters });
    await expect(
      client.limitOrder.openLimitOrder({
        ...openArgs,
        nftMint: Keypair.generate().publicKey,
        parameters: {
          isAskSide: true,
          maxAmount: orderAmount,
          relativeTick: null,
          ticks: [{ id: 2, amount: new BN(0) }],
        },
      }),
    ).rejects.toMatchObject({ code: PoolErrorCode.InvalidParameters });
  });

  it("rejects non-increasing cancel tick ids client-side", async () => {
    const cancelArgs = {
      ...lpAccounts(
        market,
        Keypair.generate().publicKey,
        Keypair.generate().publicKey,
      ),
      tickArrays: [],
    };
    await expect(
      client.limitOrder.cancelLimitOrder({ ...cancelArgs, tickIds: [] }),
    ).rejects.toMatchObject({ code: PoolErrorCode.InvalidParameters });
    await expect(
      client.limitOrder.cancelLimitOrder({ ...cancelArgs, tickIds: [4, 2] }),
    ).rejects.toMatchObject({ code: PoolErrorCode.InvalidParameters });
    await expect(
      client.limitOrder.cancelLimitOrder({ ...cancelArgs, tickIds: [2, 2] }),
    ).rejects.toMatchObject({ code: PoolErrorCode.InvalidParameters });
  });

  describe("openCrossedLimitOrder", () => {
    const amount = new BN(200_000_000);

    async function buildCrossed(args: {
      pool: PublicKey;
      isAskSide: boolean;
      tickId: number;
      amount?: BN;
      maxTickArrays?: number;
      minimumOutputAmount?: BN;
      feeLimit?: FeeLimit;
      owner?: Keypair;
      payer?: Keypair;
    }) {
      const { owner = market.swapper, payer = owner, ...order } = args;
      const nftMint = Keypair.generate();
      const built = await client.limitOrder.openCrossedLimitOrder({
        ...order,
        nftMint: nftMint.publicKey,
        owner: owner.publicKey,
        payer: payer.publicKey,
        amount: args.amount ?? amount,
      });
      return { ...built, nftMint, owner };
    }
    type Crossed = Awaited<ReturnType<typeof buildCrossed>>;
    const send = (built: Crossed) =>
      sendTransaction(
        svm,
        built.tx,
        built.limitOrder ? [built.owner, built.nftMint] : [built.owner],
      );
    const tickOf = async (pool: PublicKey) =>
      (await client.state.fetchPool(pool)).tickCurrentId;
    const resting = async ({ limitOrder }: Crossed) =>
      (await client.state.decodeLimitOrderData(limitOrder!)).map((order) => ({
        tickId: order.tickId,
        amount: order.amount.toString(),
      }));
    // The unit the swap is offered past the quoted fill stays with the owner.
    const rest = ({ quote }: Crossed) => quote.amountLeft.subn(1).toString();

    it("swaps up to the tick and rests the rest of the amount on it", async () => {
      for (const { isAskSide, tickId, tickCurrentId } of [
        { isAskSide: false, tickId: 10, tickCurrentId: 10 },
        { isAskSide: true, tickId: -10, tickCurrentId: -11 },
      ]) {
        const pool = await seededPool();
        const input = isAskSide ? market.swapperTokenX : market.swapperTokenY;
        const before = getTokenAmount(svm, input);

        const built = await buildCrossed({ pool, isAskSide, tickId });
        send(built);

        expect(built.quote.amountIn.gtn(0)).toBe(true);
        expect(await tickOf(pool)).toBe(tickCurrentId);
        expect(await resting(built)).toEqual([{ tickId, amount: rest(built) }]);
        expect(before.sub(getTokenAmount(svm, input)).toString()).toBe(
          amount.subn(1).toString(),
        );
      }
    });

    it("reaches the tick over a last stretch without liquidity", async () => {
      const pool = await initializeStaticPool(svm, client, market);
      await openFundedPosition(svm, client, market, pool, [
        { tickLowerId: -128, tickUpperId: 5 },
      ]);

      const built = await buildCrossed({ pool, isAskSide: false, tickId: 10 });
      send(built);

      expect(built.quote.amountIn.gtn(0)).toBe(true);
      expect(await tickOf(pool)).toBe(10);
      expect(await resting(built)).toEqual([
        { tickId: 10, amount: rest(built) },
      ]);
    });

    it("fills the asks resting on the tick before its own bid", async () => {
      const pool = await seededPool();
      const ask = await openOrder({
        pool,
        isAskSide: true,
        ticks: [{ id: 10, amount: orderAmount }],
      });

      const built = await buildCrossed({ pool, isAskSide: false, tickId: 10 });
      const { limitOrderFee } = findEvent(send(built), "evtSwap");

      expect(await tickOf(pool)).toBe(10);
      expect(await resting(built)).toEqual([
        { tickId: 10, amount: rest(built) },
      ]);
      expectFilledAsk(await cancelAndClose({ pool, ...ask }), limitOrderFee);
    });

    it("leaves the price where it is when the tick does not cross it", async () => {
      for (const { isAskSide, tickId } of [
        { isAskSide: false, tickId: -10 },
        { isAskSide: true, tickId: 10 },
      ]) {
        const pool = await seededPool();
        const before = await client.state.fetchPool(pool);

        const built = await buildCrossed({ pool, isAskSide, tickId });
        send(built);

        const after = await client.state.fetchPool(pool);
        expect(built.quote.amountIn.isZero()).toBe(true);
        expect(after.sqrtPrice.eq(before.sqrtPrice)).toBe(true);
        expect(await resting(built)).toEqual([{ tickId, amount: rest(built) }]);
      }
    });

    it("returns the swap alone when it fills the whole amount", async () => {
      const pool = await seededPool();
      const small = new BN(1_000_000);
      const before = getTokenAmount(svm, market.swapperTokenY);

      const built = await buildCrossed({
        pool,
        isAskSide: false,
        tickId: 10,
        amount: small,
      });
      send(built);

      expect(built.limitOrder).toBeNull();
      expect(built.nftAccount).toBeNull();
      expect(await tickOf(pool)).toBeLessThan(10);
      expect(
        before.sub(getTokenAmount(svm, market.swapperTokenY)).toString(),
      ).toBe(small.toString());
    });

    it("reverts when more liquidity sits before the tick than the quote saw", async () => {
      const pool = await seededPool();
      // The ask on tick 100 puts the tick array of ticks 5 and 10 in the quote,
      // so the swap built here loads the ask opened on tick 5 afterwards.
      await openOrder({
        pool,
        isAskSide: true,
        ticks: [{ id: 100, amount: orderAmount }],
      });
      const built = await buildCrossed({ pool, isAskSide: false, tickId: 10 });
      await openOrder({
        pool,
        isAskSide: true,
        ticks: [{ id: 5, amount: orderAmount }],
      });
      const before = getTokenAmount(svm, market.swapperTokenY);

      sendTransactionExpectingError(
        svm,
        built.tx,
        [market.swapper, built.nftMint],
        "InvalidParameters",
      );

      expect(await tickOf(pool)).toBe(0);
      expect(getTokenAmount(svm, market.swapperTokenY).eq(before)).toBe(true);
    });

    it("reverts when the tick lies past the tick arrays the swap loads", async () => {
      const pool = await initializeStaticPool(svm, client, market);
      await openFundedPosition(svm, client, market, pool, [
        { tickLowerId: -10, tickUpperId: 100 },
        { tickLowerId: 130, tickUpperId: 250 },
      ]);
      const args = {
        pool,
        isAskSide: false,
        tickId: 200,
        amount: new BN(1_000_000_000),
      };

      const short = await buildCrossed({ ...args, maxTickArrays: 1 });
      expect(short.quote.nextTickId).toBeLessThan(200);
      sendTransactionExpectingError(
        svm,
        short.tx,
        [market.swapper, short.nftMint],
        "InvalidParameters",
      );
      expect(await tickOf(pool)).toBe(0);

      const built = await buildCrossed(args);
      expect(built.quote.nextTickId).toBe(200);
      send(built);
      expect(await tickOf(pool)).toBe(200);
    });

    it("sizes the swap and the order for the input mint's transfer fee", async () => {
      const tokenXMint = createToken2022Mint(svm, market.payer, [
        {
          type: ExtensionType.TransferFeeConfig,
          transferFeeBasisPoints: 100,
          maximumFee: 1_000_000_000n,
        },
      ]);
      const swapperTokenX = mintSplTokenTo(
        svm,
        market.payer,
        tokenXMint,
        market.swapper.publicKey,
        TOKEN_2022_PROGRAM_ID,
      );
      const pool = await initializeStaticPool(svm, client, {
        ...market,
        tokenXMint,
      });
      const before = getTokenAmount(svm, swapperTokenX);

      const built = await buildCrossed({
        pool,
        isAskSide: true,
        tickId: -300,
        amount: new BN(1_000_000),
      });
      send(built);

      expect(await tickOf(pool)).toBe(-301);
      // Two units put one in the pool, and 1% of the other 999,998 is the fee.
      expect(await resting(built)).toEqual([
        { tickId: -300, amount: "989998" },
      ]);
      expect(before.sub(getTokenAmount(svm, swapperTokenX)).toString()).toBe(
        "999998",
      );
    });

    it("creates the token accounts and wraps SOL once for both instructions", async () => {
      createNativeMint(svm);
      const wrapped = getOrCreateAssociatedTokenAccount(
        svm,
        market.payer,
        NATIVE_MINT,
        market.swapper.publicKey,
      );
      sendTransaction(
        svm,
        new Transaction().add(
          ...wrapSOLInstruction(market.swapper.publicKey, wrapped, 50_000_000n),
        ),
        [market.swapper],
      );

      // One owner holds wrapped SOL already, the other nothing but SOL.
      for (const owner of [market.swapper, createAndFundWallet(svm)]) {
        const pool = await initializeStaticPool(svm, client, {
          ...market,
          tokenYMint: NATIVE_MINT,
        });

        const built = await buildCrossed({
          pool,
          isAskSide: false,
          tickId: 300,
          owner,
        });
        send(built);

        expect(await tickOf(pool)).toBe(300);
        expect(await resting(built)).toEqual([
          { tickId: 300, amount: rest(built) },
        ]);
        expect(
          accountExists(
            svm,
            getAssociatedTokenAddressSync(market.tokenXMint, owner.publicKey),
          ),
        ).toBe(true);
        expect(
          accountExists(
            svm,
            getAssociatedTokenAddressSync(NATIVE_MINT, owner.publicKey),
          ),
        ).toBe(false);
      }
    });

    it("bounds the swap with the minimum output and the fee limit", async () => {
      const pool = await seededPool();
      const order = { pool, isAskSide: false, tickId: 10 };
      const { quote } = await buildCrossed(order);
      const output = quote.transferFeeExcludedOutAmount;

      const minimum = await buildCrossed({
        ...order,
        minimumOutputAmount: output.addn(1),
      });
      sendTransactionExpectingError(
        svm,
        minimum.tx,
        [market.swapper, minimum.nftMint],
        "ExceededSlippage",
      );
      const limited = await buildCrossed({
        ...order,
        feeLimit: {
          maxTransferFeeInputMintBps: null,
          maxTransferFeeOutputMintBps: null,
          maxTradingFeeNumerator: new BN(0),
        },
      });
      sendTransactionExpectingError(
        svm,
        limited.tx,
        [market.swapper, limited.nftMint],
        "ExceededSlippage",
      );

      send(await buildCrossed({ ...order, minimumOutputAmount: output }));

      expect(await tickOf(pool)).toBe(10);
    });

    it("lets another wallet pay the rent and the fee", async () => {
      const pool = await seededPool();
      const owner = Keypair.generate();
      mintSplTokenTo(svm, market.payer, market.tokenYMint, owner.publicKey);

      const built = await buildCrossed({
        pool,
        isAskSide: false,
        tickId: 10,
        owner,
        payer: market.payer,
      });
      sendTransaction(svm, built.tx, [market.payer, owner, built.nftMint]);

      expect(await tickOf(pool)).toBe(10);
      expect(
        accountExists(
          svm,
          getAssociatedTokenAddressSync(market.tokenXMint, owner.publicKey),
        ),
      ).toBe(true);
      expect(svm.getBalance(owner.publicKey) ?? 0n).toBe(0n);
    });

    it("reads the pool, each mint and the clock once", async () => {
      const pool = await seededPool();
      const single = vi.spyOn(connection, "getAccountInfo");
      const multiple = vi.spyOn(connection, "getMultipleAccountsInfo");
      await buildCrossed({ pool, isAskSide: false, tickId: 10 });
      const singles = single.mock.calls.map(([address]) => address.toString());
      const batches = multiple.mock.calls.map(([addresses]) =>
        addresses.map((address) => address.toString()),
      );
      single.mockRestore();
      multiple.mockRestore();

      expect(singles.sort()).toEqual(
        [market.tokenXMint, market.tokenYMint, SYSVAR_CLOCK_PUBKEY]
          .map((address) => address.toBase58())
          .sort(),
      );
      expect(
        batches.filter((batch) => batch.includes(pool.toBase58())),
      ).toHaveLength(1);
    });

    it("rejects a zero amount and a tick an order cannot rest on", async () => {
      const spaced = await initializeStaticPool(svm, client, market, {
        configArgs: { ...defaultStaticConfigArgs(), tickSpacing: 10 },
      });
      await expect(
        buildCrossed({
          pool: spaced,
          isAskSide: false,
          tickId: 10,
          amount: new BN(0),
        }),
      ).rejects.toMatchObject({ code: PoolErrorCode.AmountIsZero });
      for (const tickId of [5, MAX_TICK_ID + 1]) {
        await expect(
          buildCrossed({ pool: spaced, isAskSide: false, tickId }),
        ).rejects.toMatchObject({ code: PoolErrorCode.InvalidParameters });
      }
    });
  });
});
