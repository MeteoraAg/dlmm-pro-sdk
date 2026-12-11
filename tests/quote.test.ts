import { BN } from "@coral-xyz/anchor";
import {
  ExtensionType,
  TOKEN_2022_PROGRAM_ID,
  unpackMint,
} from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import type { TransactionMetadata } from "litesvm";
import { describe, expect, it } from "vitest";
import {
  AccessRegistryOperatorPermission,
  ActivationType,
  BaseFeeMode,
  calculateTransferFeeExcludedAmount,
  CollectFeeMode,
  DlmmProClient,
  encodePoolExtensions,
  encodeTimeSchedulerBaseFeeData,
  getLiquidityFromAmounts,
  getSqrtPriceFromTickId,
  liquidityBitmap,
  openActivationParameters,
  PoolErrorCode,
  PoolExtension,
  quoteExactIn,
  tickArraysForSwap,
  timeBasedActivationParameters,
  type FeeLimit,
  type QuoteExactInParams,
  type QuoteExactInResult,
  type QuotePartialFillResult,
  type QuoteTickArray,
} from "../src";
import {
  createAccessRegistryOperator,
  createAndFundWallet,
  createDynamicConfig,
  createFundedMarket,
  createSvmConnection,
  createToken2022Mint,
  createTokenBadge,
  CROSS_ARRAY_RANGES,
  defaultDynamicPoolParameters,
  defaultStaticConfigArgs,
  DYNAMIC_FEE_PARAMETERS,
  findEvent,
  getTokenAmount,
  initializeStaticPool,
  initializeSVM,
  mintSplTokenTo,
  nextConfigIndex,
  openFundedPosition,
  openPosition,
  seedCrossArrayLiquidity,
  sendTransaction,
  sendTransactionExpectingError,
  SQRT_PRICE_ONE,
  warpToTime,
  type LiteSVM,
  type Market,
} from "./helpers";

/**
 * Quote, swap, and compare `EvtSwap`, user transfers, pool price state and the
 * fee split (protocol, partner, host) against the quote. `referral`, when
 * given, must be a token account of the mint the pool collects fees in, other
 * than the swapper's output account.
 */
async function assertQuoteMatchesExecution(
  svm: LiteSVM,
  client: DlmmProClient,
  market: Market,
  pool: PublicKey,
  inputAmount: BN,
  swapForY: boolean,
  referral?: PublicKey,
): Promise<QuoteExactInResult> {
  const { quote, tickArrays, tickArrayBitmapExtension } =
    await client.pool.quoteExactIn({
      pool,
      inputAmount,
      swapForY,
      swapper: market.swapper.publicKey,
      hasReferral: referral !== undefined,
    });
  expect(quote.amountLeft.toString()).toBe("0");
  expect(quote.outAmount.gtn(0)).toBe(true);

  const [inAccount, outAccount] = swapForY
    ? [market.swapperTokenX, market.swapperTokenY]
    : [market.swapperTokenY, market.swapperTokenX];
  const inBefore = getTokenAmount(svm, inAccount);
  const outBefore = getTokenAmount(svm, outAccount);
  const referralBefore = referral ? getTokenAmount(svm, referral) : null;
  const poolBefore = await client.state.fetchPool(pool);
  const feesOnInput =
    poolBefore.collectFeeMode === CollectFeeMode.OnlyY && !swapForY;
  const feesOnTokenX =
    poolBefore.collectFeeMode === CollectFeeMode.OutputToken && !swapForY;

  const { tx } = await client.pool.swap({
    pool,
    tokenXMint: market.tokenXMint,
    tokenYMint: market.tokenYMint,
    userTokenIn: inAccount,
    userTokenOut: outAccount,
    user: market.swapper.publicKey,
    swapForY,
    referral,
    parameters: {
      inputAmount,
      minimumOutputAmount: quote.transferFeeExcludedOutAmount,
    },
    tickArrays,
    tickArrayBitmapExtension,
  });
  const meta = sendTransaction(svm, tx, [market.swapper]);

  const paid = inBefore.sub(getTokenAmount(svm, inAccount));
  const received = getTokenAmount(svm, outAccount).sub(outBefore);
  const poolAfter = await client.state.fetchPool(pool);

  // Decoded through the shipped IDL, so a stale `EvtSwap` layout fails here.
  const event = findEvent(meta, "evtSwap");
  expect({
    amountIn: event.amountIn.toString(),
    amountLeft: event.amountLeft.toString(),
    amountOut: event.amountOut.toString(),
    transferFeeIn: event.transferFeeIn.toString(),
    transferFeeOut: event.transferFeeOut.toString(),
    mmFee: event.mmFee.toString(),
    protocolFee: event.protocolFee.toString(),
    limitOrderFee: event.limitOrderFee.toString(),
    hostFee: event.hostFee.toString(),
    partnerFee: event.partnerFee.toString(),
    feesOnInput: event.feesOnInput,
    feesOnTokenX: event.feesOnTokenX,
  }).toEqual({
    amountIn: inputAmount.toString(),
    amountLeft: "0",
    amountOut: quote.transferFeeExcludedOutAmount.toString(),
    transferFeeIn: quote.transferFeeIn.toString(),
    transferFeeOut: quote.transferFeeOut.toString(),
    mmFee: quote.mmFee.toString(),
    protocolFee: quote.protocolFee.toString(),
    limitOrderFee: quote.limitOrderFee.toString(),
    hostFee: quote.hostFee.toString(),
    partnerFee: quote.partnerFee.toString(),
    feesOnInput,
    feesOnTokenX,
  });
  expect(quote.feesOnTokenX).toBe(event.feesOnTokenX);

  // Compared as one object so a mismatch shows the whole quote-vs-chain diff.
  expect({
    paid: paid.toString(),
    received: received.toString(),
    sqrtPrice: poolAfter.sqrtPrice.toString(),
    tickCurrentId: poolAfter.tickCurrentId,
    liquidity: poolAfter.liquidity.toString(),
  }).toEqual({
    paid: inputAmount.toString(),
    received: quote.transferFeeExcludedOutAmount.toString(),
    sqrtPrice: quote.nextSqrtPrice.toString(),
    tickCurrentId: quote.nextTickId,
    liquidity: quote.nextLiquidity.toString(),
  });

  const zero = new BN(0);
  const [protocolX, protocolY] = feesOnTokenX
    ? [quote.protocolFee, zero]
    : [zero, quote.protocolFee];
  const [partnerX, partnerY] = feesOnTokenX
    ? [quote.partnerFee, zero]
    : [zero, quote.partnerFee];
  expect({
    protocolFeeX: poolAfter.protocolFeeX
      .sub(poolBefore.protocolFeeX)
      .toString(),
    protocolFeeY: poolAfter.protocolFeeY
      .sub(poolBefore.protocolFeeY)
      .toString(),
    partnerFeeX: poolAfter.poolPartner.pendingFeeX
      .sub(poolBefore.poolPartner.pendingFeeX)
      .toString(),
    partnerFeeY: poolAfter.poolPartner.pendingFeeY
      .sub(poolBefore.poolPartner.pendingFeeY)
      .toString(),
    untouchedFeeGrowth: feesOnTokenX
      ? poolAfter.feeGrowthGlobalY.eq(poolBefore.feeGrowthGlobalY)
      : poolAfter.feeGrowthGlobalX.eq(poolBefore.feeGrowthGlobalX),
  }).toEqual({
    protocolFeeX: protocolX.toString(),
    protocolFeeY: protocolY.toString(),
    partnerFeeX: partnerX.toString(),
    partnerFeeY: partnerY.toString(),
    untouchedFeeGrowth: true,
  });

  if (referral && referralBefore) {
    // The host fee leaves the reserve as a transfer, so the referral receives
    // it net of that mint's transfer fee.
    const feeMint = feesOnTokenX ? market.tokenXMint : market.tokenYMint;
    const feeMintInfo = await client.connection.getAccountInfo(feeMint);
    const expectedHostFee = calculateTransferFeeExcludedAmount(
      unpackMint(feeMint, feeMintInfo!, feeMintInfo!.owner),
      BigInt(svm.getClock().epoch),
      quote.hostFee,
    ).amount;
    expect(quote.hostFee.gtn(0), "swap too small to produce a host fee").toBe(
      true,
    );
    expect(getTokenAmount(svm, referral).sub(referralBefore).toString()).toBe(
      expectedHostFee.toString(),
    );
  } else {
    expect(quote.hostFee.toString()).toBe("0");
  }
  return quote;
}

/**
 * A pool whose token X is a Token-2022 mint with a 1% transfer fee, seeded
 * over `CROSS_ARRAY_RANGES`.
 */
async function initializeTransferFeePool(
  svm: LiteSVM,
  client: DlmmProClient,
  market: Market,
): Promise<{ feeMarket: Market; pool: PublicKey }> {
  const tokenXMint = createToken2022Mint(svm, market.payer, [
    {
      type: ExtensionType.TransferFeeConfig,
      transferFeeBasisPoints: 100,
      maximumFee: 1_000_000_000n,
    },
  ]);

  const lpTokenX = mintSplTokenTo(
    svm,
    market.payer,
    tokenXMint,
    market.lpOwner.publicKey,
    TOKEN_2022_PROGRAM_ID,
  );
  const swapperTokenX = mintSplTokenTo(
    svm,
    market.payer,
    tokenXMint,
    market.swapper.publicKey,
    TOKEN_2022_PROGRAM_ID,
  );

  const feeMarket = {
    ...market,
    tokenXMint,
    swapperTokenX,
  };
  const pool = await initializeStaticPool(svm, client, feeMarket);

  // Seed with explicit liquidity so the transfer-fee-included deposit
  // amounts stay within the max bounds.
  const opened = await openPosition(svm, client, {
    pool,
    owner: market.lpOwner.publicKey,
    payer: market.payer,
    tickRanges: CROSS_ARRAY_RANGES,
  });
  const poolState = await client.state.fetchPool(pool);
  const liquidities = [
    getLiquidityFromAmounts({
      maxTokenX: new BN(10_000),
      maxTokenY: new BN(10_000),
      tickLowerId: CROSS_ARRAY_RANGES[0].tickLowerId,
      tickUpperId: CROSS_ARRAY_RANGES[0].tickUpperId,
      tickCurrentId: poolState.tickCurrentId,
      currentSqrtPrice: poolState.sqrtPrice,
    }),
    getLiquidityFromAmounts({
      maxTokenX: new BN(0),
      maxTokenY: new BN(200_000),
      tickLowerId: CROSS_ARRAY_RANGES[1].tickLowerId,
      tickUpperId: CROSS_ARRAY_RANGES[1].tickUpperId,
      tickCurrentId: poolState.tickCurrentId,
      currentSqrtPrice: poolState.sqrtPrice,
    }),
  ];
  const { tx: addTx } = await client.position.addLiquidity({
    pool,
    nftMint: opened.nftMint,
    owner: market.lpOwner.publicKey,
    signer: market.lpOwner.publicKey,
    tokenXMint,
    tokenYMint: market.tokenYMint,
    userTokenX: lpTokenX,
    userTokenY: market.lpTokenY,
    tickRanges: CROSS_ARRAY_RANGES,
    tickArrayBitmapExtension: null,
    parameters: {
      // headroom for the 1% transfer fee on the X deposit
      maxAmountX: new BN(11_000),
      maxAmountY: new BN(210_000),
      expectedLayoutVersion: null,
      bitmap: liquidityBitmap([0, 1]),
      liquidities,
    },
  });
  sendTransaction(svm, addTx, [market.lpOwner]);
  return { feeMarket, pool };
}

/** A pool collecting fees in token Y only, seeded over `CROSS_ARRAY_RANGES`. */
async function initializeOnlyYPool(
  svm: LiteSVM,
  client: DlmmProClient,
  market: Market,
): Promise<PublicKey> {
  // A non-whitelisted quote mint needs a token badge for OnlyY.
  const registryOperator = createAndFundWallet(svm);
  await createAccessRegistryOperator(
    svm,
    client.connection,
    market.admin,
    registryOperator.publicKey,
    [AccessRegistryOperatorPermission.CreateTokenBadge],
  );
  const tokenBadgeY = await createTokenBadge(svm, client.connection, {
    tokenMint: market.tokenYMint,
    signer: registryOperator,
    payer: market.payer,
  });
  const configArgs = defaultStaticConfigArgs();
  configArgs.collectFeeMode = CollectFeeMode.OnlyY;
  const pool = await initializeStaticPool(svm, client, market, {
    configArgs,
    tokenBadgeY,
  });
  await seedCrossArrayLiquidity(svm, client, market, pool);
  return pool;
}

const NO_FEE_LIMIT: FeeLimit = {
  maxTransferFeeInputMintBps: null,
  maxTransferFeeOutputMintBps: null,
  maxTradingFeeNumerator: null,
};

/**
 * Quote, `swapPartialFill`, and compare the user's transfers and the pool's
 * price state against the quote.
 */
async function executeQuotedPartialFill(
  svm: LiteSVM,
  client: DlmmProClient,
  market: Market,
  pool: PublicKey,
  fill: {
    inputAmount: BN;
    swapForY: boolean;
    tickIdLimit: number | null;
    maxTickArrays?: number;
  },
): Promise<{ quote: QuotePartialFillResult; meta: TransactionMetadata }> {
  const { inputAmount, swapForY, tickIdLimit } = fill;
  const { quote, tickArrays, tickArrayBitmapExtension } =
    await client.pool.quotePartialFill({
      pool,
      swapper: market.swapper.publicKey,
      ...fill,
    });

  const [inAccount, outAccount] = swapForY
    ? [market.swapperTokenX, market.swapperTokenY]
    : [market.swapperTokenY, market.swapperTokenX];
  const inBefore = getTokenAmount(svm, inAccount);
  const outBefore = getTokenAmount(svm, outAccount);

  const { tx } = await client.pool.swapPartialFill({
    pool,
    tokenXMint: market.tokenXMint,
    tokenYMint: market.tokenYMint,
    userTokenIn: inAccount,
    userTokenOut: outAccount,
    user: market.swapper.publicKey,
    swapForY,
    parameters: {
      inputAmount,
      minimumOutputAmount: quote.transferFeeExcludedOutAmount,
      tickIdLimit,
      feeLimit: NO_FEE_LIMIT,
    },
    tickArrays,
    tickArrayBitmapExtension,
  });
  const meta = sendTransaction(svm, tx, [market.swapper]);
  const poolAfter = await client.state.fetchPool(pool);

  expect({
    paid: inBefore.sub(getTokenAmount(svm, inAccount)).toString(),
    received: getTokenAmount(svm, outAccount).sub(outBefore).toString(),
    sqrtPrice: poolAfter.sqrtPrice.toString(),
    tickCurrentId: poolAfter.tickCurrentId,
    liquidity: poolAfter.liquidity.toString(),
  }).toEqual({
    paid: quote.amountIn.toString(),
    received: quote.transferFeeExcludedOutAmount.toString(),
    sqrtPrice: quote.nextSqrtPrice.toString(),
    tickCurrentId: quote.nextTickId,
    liquidity: quote.nextLiquidity.toString(),
  });
  return { quote, meta };
}

function expectSwapEvent(
  meta: TransactionMetadata,
  quote: QuotePartialFillResult,
): void {
  const event = findEvent(meta, "evtSwap");
  expect({
    amountIn: event.amountIn.toString(),
    amountLeft: event.amountLeft.toString(),
    amountOut: event.amountOut.toString(),
    transferFeeIn: event.transferFeeIn.toString(),
    transferFeeOut: event.transferFeeOut.toString(),
    mmFee: event.mmFee.toString(),
    protocolFee: event.protocolFee.toString(),
    limitOrderFee: event.limitOrderFee.toString(),
    hostFee: event.hostFee.toString(),
    partnerFee: event.partnerFee.toString(),
  }).toEqual({
    amountIn: quote.amountIn.toString(),
    amountLeft: quote.amountLeft.toString(),
    amountOut: quote.transferFeeExcludedOutAmount.toString(),
    transferFeeIn: quote.transferFeeIn.toString(),
    transferFeeOut: quote.transferFeeOut.toString(),
    mmFee: quote.mmFee.toString(),
    protocolFee: quote.protocolFee.toString(),
    limitOrderFee: quote.limitOrderFee.toString(),
    hostFee: quote.hostFee.toString(),
    partnerFee: quote.partnerFee.toString(),
  });
}

describe("quoteExactIn matches on-chain swap", () => {
  it("across tick arrays in both directions", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmConnection(svm));
    const market = await createFundedMarket({ svm, client });
    const pool = await initializeStaticPool(svm, client, market);
    await seedCrossArrayLiquidity(svm, client, market, pool);

    await assertQuoteMatchesExecution(
      svm,
      client,
      market,
      pool,
      new BN(50_000),
      true,
    );
    await assertQuoteMatchesExecution(
      svm,
      client,
      market,
      pool,
      new BN(30_000),
      false,
    );
    await assertQuoteMatchesExecution(
      svm,
      client,
      market,
      pool,
      new BN(1_234),
      true,
    );
  });

  it("with dynamic fee enabled", async () => {
    const svm = initializeSVM();
    // LiteSVM's clock starts at unix_timestamp 0; the dynamic-fee reference
    // update assumes elapsed time since the epoch exceeds the filter period.
    warpToTime(svm, 1_755_000_000n);
    const client = new DlmmProClient(createSvmConnection(svm));
    const market = await createFundedMarket({ svm, client });

    const configArgs = defaultStaticConfigArgs();
    configArgs.poolFees.dynamicFeeParameter = DYNAMIC_FEE_PARAMETERS;
    const pool = await initializeStaticPool(svm, client, market, {
      configArgs,
    });
    await seedCrossArrayLiquidity(svm, client, market, pool);

    // consecutive swaps so the volatility accumulator kicks in
    await assertQuoteMatchesExecution(
      svm,
      client,
      market,
      pool,
      new BN(50_000),
      true,
    );
    await assertQuoteMatchesExecution(
      svm,
      client,
      market,
      pool,
      new BN(20_000),
      true,
    );
    await assertQuoteMatchesExecution(
      svm,
      client,
      market,
      pool,
      new BN(40_000),
      false,
    );
  });

  it("binds only the tick arrays the traversal reaches to the pool", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmConnection(svm));
    const market = await createFundedMarket({ svm, client });
    const pool = await initializeStaticPool(svm, client, market);
    await seedCrossArrayLiquidity(svm, client, market, pool);

    const poolState = await client.state.fetchPool(pool);
    const selection = tickArraysForSwap({ pool, poolState, swapForY: true });
    const tickArrays: QuoteTickArray[] = (
      await client.state.fetchTickArraysWithTicks(selection.tickArrays, {
        withReward: false,
      })
    ).map(({ tickArray, ticks }) => ({
      pool: tickArray.pool,
      tickIndex: tickArray.tickIndex,
      ticks,
    }));
    const clock = svm.getClock();
    const params: QuoteExactInParams = {
      poolAddress: pool,
      pool: poolState,
      tickArrays,
      inputAmount: new BN(1_000),
      swapForY: true,
      hasReferral: false,
      currentSlot: new BN(clock.slot.toString()),
      currentTimestamp: new BN(clock.unixTimestamp.toString()),
      epoch: clock.epoch,
    };
    const baseline = quoteExactIn(params);
    const foreign = Keypair.generate().publicKey;

    // An array at an index the bitmap walk never visits is skipped unread.
    const unreached = quoteExactIn({
      ...params,
      tickArrays: [...tickArrays, { pool: foreign, tickIndex: 999, ticks: [] }],
    });
    expect(unreached.outAmount.toString()).toBe(baseline.outAmount.toString());

    expect(() =>
      quoteExactIn({
        ...params,
        tickArrays: [
          { ...tickArrays[0], pool: foreign },
          ...tickArrays.slice(1),
        ],
      }),
    ).toThrow(
      expect.objectContaining({ code: PoolErrorCode.InvalidTickArray }),
    );
  });

  it("accepts a referral account equal to the output token account", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmConnection(svm));
    const market = await createFundedMarket({ svm, client });
    const pool = await initializeStaticPool(svm, client, market);
    await seedCrossArrayLiquidity(svm, client, market, pool);

    const inputAmount = new BN(50_000);
    const outBefore = getTokenAmount(svm, market.swapperTokenY);
    const { quote, tickArrays, tickArrayBitmapExtension } =
      await client.pool.quoteExactIn({
        pool,
        inputAmount,
        swapForY: true,
        hasReferral: true,
        swapper: market.swapper.publicKey,
      });
    const { tx: swapTx } = await client.pool.swap({
      pool,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      userTokenIn: market.swapperTokenX,
      userTokenOut: market.swapperTokenY,
      user: market.swapper.publicKey,
      swapForY: true,
      referral: market.swapperTokenY,
      parameters: {
        inputAmount,
        minimumOutputAmount: new BN(0),
      },
      tickArrays,
      tickArrayBitmapExtension,
    });
    sendTransaction(svm, swapTx, [market.swapper]);
    expect(quote.hostFee.gtn(0)).toBe(true);
    expect(
      getTokenAmount(svm, market.swapperTokenY).sub(outBefore).toString(),
    ).toBe(quote.transferFeeExcludedOutAmount.add(quote.hostFee).toString());
  });

  it("splits fees to the partner and referral", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmConnection(svm));
    const market = await createFundedMarket({ svm, client });

    // The dynamic config's creator authority becomes the pool partner.
    const config = await createDynamicConfig(
      svm,
      client.connection,
      market.operator,
      market.payer,
      nextConfigIndex(),
      market.creator.publicKey,
      { permission: new BN(0), partnerFeeBps: 2_500 },
    );
    const { tx, pool } = await client.pool.initializePoolWithDynamicConfig({
      config,
      poolCreatorAuthority: market.creator.publicKey,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      creator: market.creator.publicKey,
      payer: market.payer.publicKey,
      parameters: defaultDynamicPoolParameters(SQRT_PRICE_ONE),
    });
    sendTransaction(svm, tx, [market.payer, market.creator]);
    await seedCrossArrayLiquidity(svm, client, market, pool);

    // Fees are collected in the output token, so the referral holds that mint.
    const sold = await assertQuoteMatchesExecution(
      svm,
      client,
      market,
      pool,
      new BN(100_000),
      true,
      market.lpTokenY,
    );
    expect(sold.partnerFee.gtn(0)).toBe(true);
    const bought = await assertQuoteMatchesExecution(
      svm,
      client,
      market,
      pool,
      new BN(60_000),
      false,
      market.lpTokenX,
    );
    expect(bought.partnerFee.gtn(0)).toBe(true);
  });

  it("with fees collected on token Y only", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmConnection(svm));
    const market = await createFundedMarket({ svm, client });
    const pool = await initializeOnlyYPool(svm, client, market);

    // X -> Y takes the fee from the Y output, Y -> X from the Y input.
    await assertQuoteMatchesExecution(
      svm,
      client,
      market,
      pool,
      new BN(50_000),
      true,
    );
    await assertQuoteMatchesExecution(
      svm,
      client,
      market,
      pool,
      new BN(30_000),
      false,
    );
  });

  it("with a token-2022 transfer-fee mint on both swap directions", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmConnection(svm));
    const market = await createFundedMarket({ svm, client });

    const { feeMarket, pool } = await initializeTransferFeePool(
      svm,
      client,
      market,
    );

    // X -> Y: transfer fee reduces the pool-side input
    await assertQuoteMatchesExecution(
      svm,
      client,
      feeMarket,
      pool,
      new BN(50_000),
      true,
    );
    // Y -> X: transfer fee reduces what the user receives
    await assertQuoteMatchesExecution(
      svm,
      client,
      feeMarket,
      pool,
      new BN(30_000),
      false,
    );
  });

  it("rejects an input the transfer fee takes whole", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmConnection(svm));
    const market = await createFundedMarket({ svm, client });
    const { feeMarket, pool } = await initializeTransferFeePool(
      svm,
      client,
      market,
    );

    // The 1% fee rounds up to the single unit sent.
    const inputAmount = new BN(1);
    await expect(
      client.pool.quoteExactIn({ pool, inputAmount, swapForY: true }),
    ).rejects.toMatchObject({ code: PoolErrorCode.AmountIsZero });

    const poolState = await client.state.fetchPool(pool);
    const { tx } = await client.pool.swap({
      pool,
      tokenXMint: feeMarket.tokenXMint,
      tokenYMint: feeMarket.tokenYMint,
      userTokenIn: feeMarket.swapperTokenX,
      userTokenOut: feeMarket.swapperTokenY,
      user: feeMarket.swapper.publicKey,
      swapForY: true,
      parameters: { inputAmount, minimumOutputAmount: new BN(0) },
      tickArrays: tickArraysForSwap({ pool, poolState, swapForY: true })
        .tickArrays,
    });
    sendTransactionExpectingError(svm, tx, [feeMarket.swapper], "AmountIsZero");
  });

  it("on a liquidity-mining pool", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmConnection(svm));
    const market = await createFundedMarket({ svm, client });
    const configArgs = defaultStaticConfigArgs();
    configArgs.extensions = encodePoolExtensions([
      PoolExtension.LiquidityMining,
    ]);
    const pool = await initializeStaticPool(svm, client, market, {
      configArgs,
    });
    await seedCrossArrayLiquidity(svm, client, market, pool);

    const { extensions } = await client.state.fetchPoolWithExtensions(pool);
    expect(extensions.rewards).toBeDefined();
    await assertQuoteMatchesExecution(
      svm,
      client,
      market,
      pool,
      new BN(50_000),
      true,
    );
    await assertQuoteMatchesExecution(
      svm,
      client,
      market,
      pool,
      new BN(30_000),
      false,
    );
  });

  it("rejects quoting until the time-based activation point", async () => {
    const svm = initializeSVM();
    warpToTime(svm, 1_700_000_000n);
    const current = Number(svm.getClock().unixTimestamp);
    const swapPoint = current + 60;
    const client = new DlmmProClient(createSvmConnection(svm));
    const market = await createFundedMarket({ svm, client });

    const parameters = defaultDynamicPoolParameters(SQRT_PRICE_ONE);
    parameters.extensions = encodePoolExtensions([
      PoolExtension.ActivationAccess,
    ]);
    parameters.activationType = ActivationType.Timestamp;
    parameters.activationPoint = new BN(swapPoint);
    parameters.poolActivation = {
      whitelistedSwap: PublicKey.default,
      whitelistedAddLiquidity: PublicKey.default,
      whitelistedRemoveLiquidity: PublicKey.default,
      activations: [
        openActivationParameters(),
        timeBasedActivationParameters({
          swapPoint: new BN(swapPoint),
          addLiquidityPoint: new BN(current),
          removeLiquidityPoint: new BN(swapPoint),
        }),
      ],
    };
    const config = await createDynamicConfig(
      svm,
      client.connection,
      market.operator,
      market.payer,
      nextConfigIndex(),
      market.creator.publicKey,
    );
    const { tx, pool } = await client.pool.initializePoolWithDynamicConfig({
      config,
      poolCreatorAuthority: market.creator.publicKey,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      creator: market.creator.publicKey,
      payer: market.payer.publicKey,
      parameters,
    });
    sendTransaction(svm, tx, [market.payer, market.creator]);
    await seedCrossArrayLiquidity(svm, client, market, pool);

    const inputAmount = new BN(1_000);
    await expect(
      client.pool.quoteExactIn({
        pool,
        inputAmount,
        swapForY: true,
        swapper: market.swapper.publicKey,
      }),
    ).rejects.toMatchObject({ code: PoolErrorCode.InvalidActivationAccess });

    const poolState = await client.state.fetchPool(pool);
    const { tx: swapTx } = await client.pool.swap({
      pool,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      userTokenIn: market.swapperTokenX,
      userTokenOut: market.swapperTokenY,
      user: market.swapper.publicKey,
      swapForY: true,
      parameters: { inputAmount, minimumOutputAmount: new BN(0) },
      tickArrays: tickArraysForSwap({
        pool,
        poolState,
        swapForY: true,
      }).tickArrays,
    });
    sendTransactionExpectingError(
      svm,
      swapTx,
      [market.swapper],
      "InvalidActivationAccess",
    );

    warpToTime(svm, BigInt(swapPoint));
    await assertQuoteMatchesExecution(
      svm,
      client,
      market,
      pool,
      inputAmount,
      true,
    );
  });

  it("reports amountLeft where the program rejects a partial fill", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmConnection(svm));
    const market = await createFundedMarket({ svm, client });
    const pool = await initializeStaticPool(svm, client, market);
    await seedCrossArrayLiquidity(svm, client, market, pool);

    const inputAmount = new BN(100_000_000);
    const { quote, tickArrays, tickArrayBitmapExtension } =
      await client.pool.quoteExactIn({
        pool,
        inputAmount,
        swapForY: true,
        swapper: market.swapper.publicKey,
      });
    expect(quote.amountLeft.gtn(0)).toBe(true);

    const { tx } = await client.pool.swap({
      pool,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      userTokenIn: market.swapperTokenX,
      userTokenOut: market.swapperTokenY,
      user: market.swapper.publicKey,
      swapForY: true,
      parameters: { inputAmount, minimumOutputAmount: new BN(0) },
      tickArrays,
      tickArrayBitmapExtension,
    });
    sendTransactionExpectingError(
      svm,
      tx,
      [market.swapper],
      "NotConsumingFullAmountIn",
    );
  });

  it("with a time-scheduled base fee", async () => {
    const svm = initializeSVM();
    const start = 1_700_000_000n;
    warpToTime(svm, start);
    const client = new DlmmProClient(createSvmConnection(svm));
    const market = await createFundedMarket({ svm, client });

    const configArgs = defaultStaticConfigArgs();
    configArgs.poolFees.baseFeeParameter = {
      baseFeeMode: BaseFeeMode.TimeSchedulerLinear,
      data: encodeTimeSchedulerBaseFeeData({
        cliffFeeNumerator: 400_000_000,
        periodFrequency: 60,
        reductionFactor: 1_366_666,
        numberOfPeriod: 120,
      }),
    };
    const pool = await initializeStaticPool(svm, client, market, {
      configArgs,
    });
    await seedCrossArrayLiquidity(svm, client, market, pool);

    const inputAmount = new BN(50_000);
    const atCliff = await client.pool.quoteExactIn({
      pool,
      inputAmount,
      swapForY: true,
      swapper: market.swapper.publicKey,
    });
    warpToTime(svm, start + 60n);
    const afterPeriod = await assertQuoteMatchesExecution(
      svm,
      client,
      market,
      pool,
      inputAmount,
      true,
    );
    expect(afterPeriod.outAmount.toString()).not.toBe(
      atCliff.quote.outAmount.toString(),
    );
    expect(afterPeriod.mmFee.toString()).not.toBe(
      atCliff.quote.mmFee.toString(),
    );
  });
});

describe("quotePartialFill matches on-chain swapPartialFill", () => {
  const surplus = new BN(100_000_000);

  async function seededPool(): Promise<{
    svm: LiteSVM;
    client: DlmmProClient;
    market: Market;
    pool: PublicKey;
  }> {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmConnection(svm));
    const market = await createFundedMarket({ svm, client });
    const pool = await initializeStaticPool(svm, client, market);
    await seedCrossArrayLiquidity(svm, client, market, pool);
    return { svm, client, market, pool };
  }

  it("up to a limit on an initialized tick", async () => {
    const { svm, client, market, pool } = await seededPool();
    const tickIdLimit = CROSS_ARRAY_RANGES[0].tickLowerId;

    const { quote, meta } = await executeQuotedPartialFill(
      svm,
      client,
      market,
      pool,
      { inputAmount: surplus, swapForY: true, tickIdLimit },
    );
    expectSwapEvent(meta, quote);
    expect(quote.amountLeft.gtn(0)).toBe(true);
    expect(quote.nextSqrtPrice.toString()).toBe(
      getSqrtPriceFromTickId(tickIdLimit).toString(),
    );
    expect(quote.nextTickId).toBe(tickIdLimit - 1);
  });

  it("up to a limit between initialized ticks in both directions", async () => {
    const { svm, client, market, pool } = await seededPool();
    const { liquidity } = await client.state.fetchPool(pool);

    const sold = await executeQuotedPartialFill(svm, client, market, pool, {
      inputAmount: surplus,
      swapForY: true,
      tickIdLimit: -50,
    });
    expectSwapEvent(sold.meta, sold.quote);
    expect(sold.quote.amountLeft.gtn(0)).toBe(true);
    expect({
      sqrtPrice: sold.quote.nextSqrtPrice.toString(),
      tickId: sold.quote.nextTickId,
      liquidity: sold.quote.nextLiquidity.toString(),
    }).toEqual({
      sqrtPrice: getSqrtPriceFromTickId(-50).toString(),
      tickId: -51,
      liquidity: liquidity.toString(),
    });

    const bought = await executeQuotedPartialFill(svm, client, market, pool, {
      inputAmount: surplus,
      swapForY: false,
      tickIdLimit: 50,
    });
    expectSwapEvent(bought.meta, bought.quote);
    expect(bought.quote.amountLeft.gtn(0)).toBe(true);
    expect({
      sqrtPrice: bought.quote.nextSqrtPrice.toString(),
      tickId: bought.quote.nextTickId,
      liquidity: bought.quote.nextLiquidity.toString(),
    }).toEqual({
      sqrtPrice: getSqrtPriceFromTickId(50).toString(),
      tickId: 50,
      liquidity: liquidity.toString(),
    });
  });

  it("moving the price for free through a range without liquidity", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmConnection(svm));
    const market = await createFundedMarket({ svm, client });
    const pool = await initializeStaticPool(svm, client, market);

    for (const { swapForY, tickIdLimit, nextTickId } of [
      { swapForY: false, tickIdLimit: 300, nextTickId: 300 },
      { swapForY: true, tickIdLimit: -300, nextTickId: -301 },
    ]) {
      const { quote, meta } = await executeQuotedPartialFill(
        svm,
        client,
        market,
        pool,
        { inputAmount: new BN(1_000), swapForY, tickIdLimit },
      );
      expect(quote.amountIn.toString()).toBe("0");
      expect(quote.nextTickId).toBe(nextTickId);

      // Nothing is transferred, so the program reports the move alone.
      const event = findEvent(meta, "evtPoolUpdate");
      expect({
        postTickId: event.postTickId,
        postSqrtPrice: event.postSqrtPrice.toString(),
      }).toEqual({
        postTickId: nextTickId,
        postSqrtPrice: getSqrtPriceFromTickId(tickIdLimit).toString(),
      });
    }
  });

  it("taking no fee from the input for a move that fills nothing", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmConnection(svm));
    const market = await createFundedMarket({ svm, client });
    const pool = await initializeOnlyYPool(svm, client, market);
    // A single unit of Y: any fee on it would round up to all of it.
    const unit = new BN(1);

    // The price is on the limit's tick already, and only the tick id moves.
    await executeQuotedPartialFill(svm, client, market, pool, {
      inputAmount: surplus,
      swapForY: true,
      tickIdLimit: -50,
    });
    const flipped = await executeQuotedPartialFill(svm, client, market, pool, {
      inputAmount: unit,
      swapForY: false,
      tickIdLimit: -50,
    });
    expect(flipped.quote.amountIn.toString()).toBe("0");
    expect(flipped.quote.nextTickId).toBe(-50);

    // Past the last initialized tick the pool has no active liquidity.
    await executeQuotedPartialFill(svm, client, market, pool, {
      inputAmount: surplus,
      swapForY: false,
      tickIdLimit: 300,
    });
    const moved = await executeQuotedPartialFill(svm, client, market, pool, {
      inputAmount: unit,
      swapForY: false,
      tickIdLimit: 400,
    });
    expect(moved.quote.amountIn.toString()).toBe("0");
    expect(moved.quote.nextTickId).toBe(400);
  });

  it("without a limit, refunding what the liquidity cannot fill", async () => {
    const { svm, client, market, pool } = await seededPool();

    const { quote, meta } = await executeQuotedPartialFill(
      svm,
      client,
      market,
      pool,
      { inputAmount: surplus, swapForY: true, tickIdLimit: null },
    );
    expectSwapEvent(meta, quote);
    expect(quote.amountLeft.gtn(0)).toBe(true);
    expect(quote.nextLiquidity.toString()).toBe("0");
  });

  it("leaving the pool untouched once the limit is crossed", async () => {
    const { svm, client, market, pool } = await seededPool();

    const { quote, meta } = await executeQuotedPartialFill(
      svm,
      client,
      market,
      pool,
      { inputAmount: surplus, swapForY: true, tickIdLimit: 1 },
    );
    expect(quote.amountLeft.toString()).toBe(surplus.toString());
    expect(quote.consumedTickArrayIndexes).toEqual([]);
    // No transfer and no event.
    expect(meta.innerInstructions().flat()).toEqual([]);
  });

  it("stopping short of the limit when a tick array before it is missing", async () => {
    const { svm, client, market, pool } = await seededPool();
    const lastLoadedTickId = CROSS_ARRAY_RANGES[1].tickUpperId;

    // Tick -200 is in the third tick array, which holds liquidity.
    const { quote, meta } = await executeQuotedPartialFill(
      svm,
      client,
      market,
      pool,
      {
        inputAmount: surplus,
        swapForY: true,
        tickIdLimit: -200,
        maxTickArrays: 2,
      },
    );
    expectSwapEvent(meta, quote);
    expect(quote.nextSqrtPrice.toString()).toBe(
      getSqrtPriceFromTickId(lastLoadedTickId).toString(),
    );
    expect(quote.nextTickId).toBe(lastLoadedTickId - 1);
  });

  it("failing with NothingFilled when no tick ahead holds liquidity", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmConnection(svm));
    const market = await createFundedMarket({ svm, client });
    const pool = await initializeStaticPool(svm, client, market);
    // The current tick array holds liquidity, all of it above the price.
    await openFundedPosition(svm, client, market, pool, [
      { tickLowerId: 10, tickUpperId: 120 },
    ]);

    const inputAmount = new BN(1_000);
    await expect(
      client.pool.quotePartialFill({
        pool,
        inputAmount,
        swapForY: true,
        tickIdLimit: null,
        swapper: market.swapper.publicKey,
      }),
    ).rejects.toMatchObject({ code: PoolErrorCode.NothingFilled });

    const poolState = await client.state.fetchPool(pool);
    const { tx } = await client.pool.swapPartialFill({
      pool,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      userTokenIn: market.swapperTokenX,
      userTokenOut: market.swapperTokenY,
      user: market.swapper.publicKey,
      swapForY: true,
      parameters: {
        inputAmount,
        minimumOutputAmount: new BN(0),
        tickIdLimit: null,
        feeLimit: NO_FEE_LIMIT,
      },
      tickArrays: tickArraysForSwap({ pool, poolState, swapForY: true })
        .tickArrays,
    });
    sendTransactionExpectingError(svm, tx, [market.swapper], "NothingFilled");
  });

  it("failing with LiquidityIsZero when no tick array ahead holds liquidity", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmConnection(svm));
    const market = await createFundedMarket({ svm, client });
    const pool = await initializeStaticPool(svm, client, market);
    // The only liquidity sits in the tick array above the current one.
    await openFundedPosition(svm, client, market, pool, [
      { tickLowerId: 130, tickUpperId: 200 },
    ]);

    const inputAmount = new BN(1_000);
    await expect(
      client.pool.quotePartialFill({
        pool,
        inputAmount,
        swapForY: true,
        tickIdLimit: null,
        swapper: market.swapper.publicKey,
      }),
    ).rejects.toMatchObject({ code: PoolErrorCode.LiquidityIsZero });

    const { tx } = await client.pool.swapPartialFill({
      pool,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      userTokenIn: market.swapperTokenX,
      userTokenOut: market.swapperTokenY,
      user: market.swapper.publicKey,
      swapForY: true,
      parameters: {
        inputAmount,
        minimumOutputAmount: new BN(0),
        tickIdLimit: null,
        feeLimit: NO_FEE_LIMIT,
      },
      tickArrays: [],
    });
    sendTransactionExpectingError(svm, tx, [market.swapper], "LiquidityIsZero");
  });

  it("with a token-2022 transfer fee recomputed for the input it takes", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmConnection(svm));
    const market = await createFundedMarket({ svm, client });
    const { feeMarket, pool } = await initializeTransferFeePool(
      svm,
      client,
      market,
    );

    const { quote, meta } = await executeQuotedPartialFill(
      svm,
      client,
      feeMarket,
      pool,
      { inputAmount: surplus, swapForY: true, tickIdLimit: -50 },
    );
    expectSwapEvent(meta, quote);
    expect(quote.amountLeft.gtn(0)).toBe(true);
    expect(quote.transferFeeIn.gtn(0)).toBe(true);
  });
});
