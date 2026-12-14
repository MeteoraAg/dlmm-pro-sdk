import { generateKeyPairSigner, type Address } from "@solana/kit";
import { beforeAll, describe, expect, it } from "vitest";
import {
  buildLiquidityShape,
  deriveLimitOrder,
  deriveReserve,
  deriveTickArrayBitmapExtension,
  DlmmProClient,
  EVT_CANCEL_LIMIT_ORDER_EVENT_DISCRIMINATOR,
  EVT_SWAP_EVENT_DISCRIMINATOR,
  getEvtCancelLimitOrderEventDecoder,
  getEvtSwapEventDecoder,
  getSqrtPriceFromTickId,
  LimitOrderDelegatePermission,
  limitOrderDelegatePermissionMask,
  limitOrderTicksFromShape,
  MAX_TICK_ID,
  PoolErrorCode,
  relativeTickFromSlippage,
  StrategyType,
  tickArraysForTickIds,
  type EvtCancelLimitOrderEvent,
} from "../src";
import {
  accountExists,
  createFundedMarket,
  createSvmRpc,
  defaultStaticConfigArgs,
  findEvent,
  getExtensionBitmapSetIndicesFromState,
  getOrCreateAssociatedTokenAccount,
  getTokenAmount,
  gridWeights,
  initializeStaticPool,
  initializeSVM,
  lpAccounts,
  pushPrice,
  seedPoolLiquidity,
  sendTransaction,
  type AccountRequest,
  type Market,
} from "./helpers";

type CancelEvent = EvtCancelLimitOrderEvent;

describe("limit orders", () => {
  const svm = initializeSVM();
  const requests: AccountRequest[] = [];
  const client = new DlmmProClient(createSvmRpc(svm, requests));
  const tickSpacing = 1;
  const askTickId = 2;
  const bidTickId = -2;
  const orderAmount = 100_000n;
  // Large enough to fill every order the tests rest near the opening price.
  const sweepAmount = 1_000_000_000n;

  let market: Market;

  beforeAll(async () => {
    market = await createFundedMarket({ svm });
  });

  async function seededPool(): Promise<Address> {
    const pool = await initializeStaticPool(svm, client, market);
    await seedPoolLiquidity(svm, client, market, pool);
    return pool;
  }

  async function openOrder(args: {
    pool: Address;
    isAskSide: boolean;
    ticks: { id: number; amount: bigint }[];
    relativeTick?: {
      spacingAlignedMinTickId: number;
      spacingAlignedMaxTickId: number;
    } | null;
    referral?: Address;
  }) {
    const nftMintSigner = await generateKeyPairSigner();
    const opened = await client.limitOrder.openLimitOrder({
      pool: args.pool,
      nftMint: nftMintSigner,
      owner: market.lpOwner,
      payer: market.payer,
      tokenMint: args.isAskSide ? market.tokenXMint : market.tokenYMint,
      userToken: args.isAskSide ? market.lpTokenX : market.lpTokenY,
      parameters: {
        isAskSide: args.isAskSide,
        maxAmount: args.ticks.reduce((sum, tick) => sum + tick.amount, 0n),
        relativeTick: args.relativeTick ?? null,
        ticks: args.ticks,
      },
      referral: args.referral,
    });
    await sendTransaction(svm, opened.instructions, market.payer);
    return {
      nftMint: nftMintSigner.address,
      tickIds: args.ticks.map((tick) => tick.id),
      limitOrder: opened.limitOrder,
    };
  }

  /** Cancels and closes the order, checking the owner receives what the event reports. */
  async function cancelAndClose(args: {
    pool: Address;
    nftMint: Address;
    tickIds: number[];
    limitOrder: Address;
    referralToken?: Address;
  }): Promise<CancelEvent> {
    const xBefore = getTokenAmount(svm, market.lpTokenX);
    const yBefore = getTokenAmount(svm, market.lpTokenY);
    const { instructions: cancelInstructions } =
      await client.limitOrder.cancelLimitOrder({
        ...lpAccounts(market, args.pool, args.nftMint),
        tickIds: args.tickIds,
        referralToken: args.referralToken,
      });
    const cancelled = findEvent(
      await sendTransaction(svm, cancelInstructions, market.lpOwner),
      EVT_CANCEL_LIMIT_ORDER_EVENT_DISCRIMINATOR,
      getEvtCancelLimitOrderEventDecoder(),
    );
    expect({
      x: getTokenAmount(svm, market.lpTokenX) - xBefore,
      y: getTokenAmount(svm, market.lpTokenY) - yBefore,
      tickIds: cancelled.tickIds,
    }).toEqual({
      x: cancelled.ownerAmountX,
      y: cancelled.ownerAmountY,
      tickIds: args.tickIds,
    });

    const { instructions: closeInstructions } =
      await client.limitOrder.closeLimitOrder({
        pool: args.pool,
        nftMint: args.nftMint,
        owner: market.lpOwner,
        rentReceiver: market.lpOwner.address,
      });
    await sendTransaction(svm, closeInstructions, market.lpOwner);
    expect(accountExists(svm, args.limitOrder)).toBe(false);
    return cancelled;
  }

  /** A fully filled ask returns no X but its fee share, and Y for the fill. */
  function expectFilledAsk(cancelled: CancelEvent, limitOrderFee: bigint) {
    expect(limitOrderFee).toBeGreaterThan(0n);
    expect(cancelled.ownerFeeX).toBe(limitOrderFee);
    expect(cancelled.ownerAmountX).toBe(limitOrderFee);
    expect(cancelled.ownerAmountY).toBeGreaterThan(0n);
  }

  it("opens, updates permission, cancels, and closes an unfilled ask", async () => {
    const pool = await seededPool();
    const reserveBefore = getTokenAmount(
      svm,
      await deriveReserve(market.tokenXMint, pool),
    );
    const opened = await openOrder({
      pool,
      isAskSide: true,
      ticks: [{ id: askTickId, amount: orderAmount }],
    });

    expect(opened.limitOrder).toBe(await deriveLimitOrder(opened.nftMint));
    expect(
      getTokenAmount(svm, await deriveReserve(market.tokenXMint, pool)) -
        reserveBefore,
    ).toBe(orderAmount);

    const permission = limitOrderDelegatePermissionMask([
      LimitOrderDelegatePermission.CancelLimitOrder,
    ]);
    const { instructions: permInstructions } =
      await client.limitOrder.updateLimitOrderDelegatePermission({
        nftMint: opened.nftMint,
        owner: market.lpOwner,
        permission,
      });
    await sendTransaction(svm, permInstructions, market.lpOwner);
    expect(
      (await client.state.fetchLimitOrder(opened.limitOrder))
        .delegatePermission,
    ).toBe(permission);

    const cancelled = await cancelAndClose({ pool, ...opened });
    expect(cancelled.ownerAmountX).toBe(orderAmount);
    expect(cancelled.ownerAmountY).toBe(0n);
  });

  it("opens, cancels, and closes an unfilled bid", async () => {
    const pool = await seededPool();
    const reserveBefore = getTokenAmount(
      svm,
      await deriveReserve(market.tokenYMint, pool),
    );
    const opened = await openOrder({
      pool,
      isAskSide: false,
      ticks: [{ id: bidTickId, amount: orderAmount }],
    });
    expect(
      getTokenAmount(svm, await deriveReserve(market.tokenYMint, pool)) -
        reserveBefore,
    ).toBe(orderAmount);

    const cancelled = await cancelAndClose({ pool, ...opened });
    expect(cancelled.ownerAmountX).toBe(0n);
    expect(cancelled.ownerAmountY).toBe(orderAmount);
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
      EVT_SWAP_EVENT_DISCRIMINATOR,
      getEvtSwapEventDecoder(),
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
      EVT_SWAP_EVENT_DISCRIMINATOR,
      getEvtSwapEventDecoder(),
    );

    const cancelled = await cancelAndClose({ pool, ...opened });
    expect(limitOrderFee).toBeGreaterThan(0n);
    expect(cancelled.ownerFeeY).toBe(limitOrderFee);
    expect(cancelled.ownerAmountY).toBe(limitOrderFee);
    expect(cancelled.ownerAmountX).toBeGreaterThan(0n);
  });

  it("cancels a partially filled ask for leftover X and filled Y", async () => {
    const pool = await seededPool();
    const amount = 1_000_000_000n;
    const opened = await openOrder({
      pool,
      isAskSide: true,
      ticks: [{ id: askTickId, amount }],
    });
    const { limitOrderFee } = findEvent(
      await pushPrice(svm, client, market, pool, "up", 100_000_000n),
      EVT_SWAP_EVENT_DISCRIMINATOR,
      getEvtSwapEventDecoder(),
    );

    const cancelled = await cancelAndClose({ pool, ...opened });
    expect(limitOrderFee).toBeGreaterThan(0n);
    expect(cancelled.ownerFeeX).toBe(limitOrderFee);
    const leftover = cancelled.ownerAmountX - cancelled.ownerFeeX;
    expect(leftover).toBeGreaterThan(0n);
    expect(leftover).toBeLessThan(amount);
    expect(cancelled.ownerAmountY).toBeGreaterThan(0n);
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
      EVT_SWAP_EVENT_DISCRIMINATOR,
      getEvtSwapEventDecoder(),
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
      EVT_SWAP_EVENT_DISCRIMINATOR,
      getEvtSwapEventDecoder(),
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

    const { instructions: cancelInstructions } =
      await client.limitOrder.cancelLimitOrder(cancelArgs);
    const cancelled = findEvent(
      await sendTransaction(svm, cancelInstructions, market.lpOwner),
      EVT_CANCEL_LIMIT_ORDER_EVENT_DISCRIMINATOR,
      getEvtCancelLimitOrderEventDecoder(),
    );
    expect(cancelled.tickIds).toEqual(opened.tickIds);
    expect(cancelled.ownerAmountX).toBe(orderAmount * 3n);
    await expect(
      client.limitOrder.cancelLimitOrder(cancelArgs),
    ).rejects.toMatchObject({ code: PoolErrorCode.InvalidParameters });

    const { instructions: closeInstructions } =
      await client.limitOrder.closeLimitOrder({
        pool,
        nftMint: opened.nftMint,
        owner: market.lpOwner,
        rentReceiver: market.lpOwner.address,
      });
    await sendTransaction(svm, closeInstructions, market.lpOwner);
    expect(accountExists(svm, opened.limitOrder)).toBe(false);
  });

  it("pays the referral its cut of a filled order's fee on cancel", async () => {
    const pool = await seededPool();
    const referral = (await generateKeyPairSigner()).address;
    const referralToken = await getOrCreateAssociatedTokenAccount(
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
      EVT_SWAP_EVENT_DISCRIMINATOR,
      getEvtSwapEventDecoder(),
    );

    const referralBefore = getTokenAmount(svm, referralToken);
    const cancelled = await cancelAndClose({ pool, ...opened, referralToken });
    expect(cancelled.referralFee).toBeGreaterThan(0n);
    expect(cancelled.referralFeesOnTokenX).toBe(true);
    expect(getTokenAmount(svm, referralToken) - referralBefore).toBe(
      cancelled.referralFee,
    );
    expect(cancelled.ownerFeeX + cancelled.referralFee).toBe(limitOrderFee);
  });

  it("passes the bitmap extension for an ask outside the inline bitmap", async () => {
    const pool = await seededPool();
    const { instructions: extInstructions } =
      await client.pool.initializeTickBitmapExtension({
        pool,
        funder: market.payer,
      });
    await sendTransaction(svm, extInstructions, market.payer);
    const extension = await deriveTickArrayBitmapExtension(pool);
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
      owner: market.lpOwner,
      payer: market.payer,
      tokenMint: market.tokenXMint,
      userToken: market.lpTokenX,
    };

    await expect(
      client.limitOrder.openLimitOrder({
        ...openArgs,
        nftMint: await generateKeyPairSigner(),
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
        nftMint: await generateKeyPairSigner(),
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
    const unitAmount = 10_000n;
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
        expect(askLegs.map((leg) => leg.amount)).toEqual(
          ask.ticks.map((tick) => tick.amount),
        );
        expect(bidLegs.map((leg) => leg.tickId)).toEqual(openedBid.tickIds);
        expect(bidLegs.map((leg) => leg.amount)).toEqual(
          bid.ticks.map((tick) => tick.amount),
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
      expect(legs.map((leg) => leg.amount)).toEqual(
        ask.ticks.map((tick) => tick.amount),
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
      owner: market.lpOwner,
      payer: market.payer,
      tokenMint: market.tokenXMint,
      userToken: market.lpTokenX,
      tickArrays: await tickArraysForTickIds(pool, [2, 3, 4], tickSpacing),
    };
    await expect(
      client.limitOrder.openLimitOrder({
        ...openArgs,
        nftMint: await generateKeyPairSigner(),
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
        nftMint: await generateKeyPairSigner(),
        parameters: {
          isAskSide: true,
          maxAmount: orderAmount * 2n,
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
        nftMint: await generateKeyPairSigner(),
        parameters: {
          isAskSide: true,
          maxAmount: orderAmount,
          relativeTick: null,
          ticks: [{ id: 2, amount: 0n }],
        },
      }),
    ).rejects.toMatchObject({ code: PoolErrorCode.InvalidParameters });
  });

  it("rejects non-increasing cancel tick ids client-side", async () => {
    const cancelArgs = {
      ...lpAccounts(
        market,
        (await generateKeyPairSigner()).address,
        (await generateKeyPairSigner()).address,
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
});
