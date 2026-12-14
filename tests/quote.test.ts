import { generateKeyPairSigner, type Address } from "@solana/kit";
import {
  fetchMint,
  TOKEN_2022_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import type { LiteSVM, TransactionMetadata } from "litesvm";
import { describe, expect, it } from "vitest";
import {
  AccessRegistryOperatorPermission,
  ActivationType,
  BaseFeeMode,
  calculateTransferFeeExcludedAmount,
  CollectFeeMode,
  DEFAULT_ADDRESS,
  DlmmProClient,
  EVT_POOL_UPDATE_EVENT_DISCRIMINATOR,
  EVT_SWAP_EVENT_DISCRIMINATOR,
  encodePoolExtensions,
  encodeTimeSchedulerBaseFeeData,
  getEvtPoolUpdateEventDecoder,
  getEvtSwapEventDecoder,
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
  type NullableOptions,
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
  createSvmRpc,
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
  pool: Address,
  inputAmount: bigint,
  swapForY: boolean,
  referral?: Address,
): Promise<QuoteExactInResult> {
  const { quote, tickArrays, tickArrayBitmapExtension } =
    await client.pool.quoteExactIn({
      pool,
      inputAmount,
      swapForY,
      swapper: market.swapper.address,
      hasReferral: referral !== undefined,
    });
  expect(quote.amountLeft).toBe(0n);
  expect(quote.outAmount > 0n).toBe(true);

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

  const { instructions } = await client.pool.swap({
    pool,
    tokenXMint: market.tokenXMint,
    tokenYMint: market.tokenYMint,
    userTokenIn: inAccount,
    userTokenOut: outAccount,
    user: market.swapper,
    swapForY,
    referral,
    parameters: {
      inputAmount,
      minimumOutputAmount: quote.transferFeeExcludedOutAmount,
    },
    tickArrays,
    tickArrayBitmapExtension,
  });
  const meta = await sendTransaction(svm, instructions, market.swapper);

  const paid = inBefore - getTokenAmount(svm, inAccount);
  const received = getTokenAmount(svm, outAccount) - outBefore;
  const poolAfter = await client.state.fetchPool(pool);

  // Decoded through the shipped IDL, so a stale `EvtSwap` layout fails here.
  const event = findEvent(
    meta,
    EVT_SWAP_EVENT_DISCRIMINATOR,
    getEvtSwapEventDecoder(),
  );
  expect({
    amountIn: event.amountIn,
    amountLeft: event.amountLeft,
    amountOut: event.amountOut,
    transferFeeIn: event.transferFeeIn,
    transferFeeOut: event.transferFeeOut,
    mmFee: event.mmFee,
    protocolFee: event.protocolFee,
    limitOrderFee: event.limitOrderFee,
    hostFee: event.hostFee,
    partnerFee: event.partnerFee,
    feesOnInput: event.feesOnInput,
    feesOnTokenX: event.feesOnTokenX,
  }).toEqual({
    amountIn: inputAmount,
    amountLeft: 0n,
    amountOut: quote.transferFeeExcludedOutAmount,
    transferFeeIn: quote.transferFeeIn,
    transferFeeOut: quote.transferFeeOut,
    mmFee: quote.mmFee,
    protocolFee: quote.protocolFee,
    limitOrderFee: quote.limitOrderFee,
    hostFee: quote.hostFee,
    partnerFee: quote.partnerFee,
    feesOnInput,
    feesOnTokenX,
  });
  expect(quote.feesOnTokenX).toBe(event.feesOnTokenX);

  // Compared as one object so a mismatch shows the whole quote-vs-chain diff.
  expect({
    paid: paid,
    received: received,
    sqrtPrice: poolAfter.sqrtPrice,
    tickCurrentId: poolAfter.tickCurrentId,
    liquidity: poolAfter.liquidity,
  }).toEqual({
    paid: inputAmount,
    received: quote.transferFeeExcludedOutAmount,
    sqrtPrice: quote.nextSqrtPrice,
    tickCurrentId: quote.nextTickId,
    liquidity: quote.nextLiquidity,
  });

  const zero = 0n;
  const [protocolX, protocolY] = feesOnTokenX
    ? [quote.protocolFee, zero]
    : [zero, quote.protocolFee];
  const [partnerX, partnerY] = feesOnTokenX
    ? [quote.partnerFee, zero]
    : [zero, quote.partnerFee];
  expect({
    protocolFeeX: poolAfter.protocolFeeX - poolBefore.protocolFeeX,
    protocolFeeY: poolAfter.protocolFeeY - poolBefore.protocolFeeY,
    partnerFeeX:
      poolAfter.poolPartner.pendingFeeX - poolBefore.poolPartner.pendingFeeX,
    partnerFeeY:
      poolAfter.poolPartner.pendingFeeY - poolBefore.poolPartner.pendingFeeY,
    untouchedFeeGrowth: feesOnTokenX
      ? poolAfter.feeGrowthGlobalY === poolBefore.feeGrowthGlobalY
      : poolAfter.feeGrowthGlobalX === poolBefore.feeGrowthGlobalX,
  }).toEqual({
    protocolFeeX: protocolX,
    protocolFeeY: protocolY,
    partnerFeeX: partnerX,
    partnerFeeY: partnerY,
    untouchedFeeGrowth: true,
  });

  if (referral && referralBefore !== null) {
    // The host fee leaves the reserve as a transfer, so the referral receives
    // it net of that mint's transfer fee.
    const feeMint = feesOnTokenX ? market.tokenXMint : market.tokenYMint;
    const feeMintInfo = await fetchMint(createSvmRpc(svm), feeMint);
    const expectedHostFee = calculateTransferFeeExcludedAmount(
      feeMintInfo,
      svm.getClock().epoch,
      quote.hostFee,
    ).amount;
    expect(quote.hostFee > 0n, "swap too small to produce a host fee").toBe(
      true,
    );
    expect(getTokenAmount(svm, referral) - referralBefore).toBe(
      expectedHostFee,
    );
  } else {
    expect(quote.hostFee).toBe(0n);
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
): Promise<{ feeMarket: Market; pool: Address }> {
  const tokenXMint = await createToken2022Mint(svm, market.payer, [
    {
      type: "TransferFeeConfig",
      transferFeeBasisPoints: 100,
      maximumFee: 1_000_000_000n,
    },
  ]);

  const lpTokenX = await mintSplTokenTo(
    svm,
    market.payer,
    tokenXMint,
    market.lpOwner.address,
    TOKEN_2022_PROGRAM_ADDRESS,
  );
  const swapperTokenX = await mintSplTokenTo(
    svm,
    market.payer,
    tokenXMint,
    market.swapper.address,
    TOKEN_2022_PROGRAM_ADDRESS,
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
    owner: market.lpOwner.address,
    payer: market.payer,
    tickRanges: CROSS_ARRAY_RANGES,
  });
  const poolState = await client.state.fetchPool(pool);
  const liquidities = [
    getLiquidityFromAmounts({
      maxTokenX: 10_000n,
      maxTokenY: 10_000n,
      tickLowerId: CROSS_ARRAY_RANGES[0].tickLowerId,
      tickUpperId: CROSS_ARRAY_RANGES[0].tickUpperId,
      tickCurrentId: poolState.tickCurrentId,
      currentSqrtPrice: poolState.sqrtPrice,
    }),
    getLiquidityFromAmounts({
      maxTokenX: 0n,
      maxTokenY: 200_000n,
      tickLowerId: CROSS_ARRAY_RANGES[1].tickLowerId,
      tickUpperId: CROSS_ARRAY_RANGES[1].tickUpperId,
      tickCurrentId: poolState.tickCurrentId,
      currentSqrtPrice: poolState.sqrtPrice,
    }),
  ];
  const { instructions: addInstructions } = await client.position.addLiquidity({
    pool,
    nftMint: opened.nftMint,
    owner: market.lpOwner.address,
    signer: market.lpOwner,
    tokenXMint,
    tokenYMint: market.tokenYMint,
    userTokenX: lpTokenX,
    userTokenY: market.lpTokenY,
    tickRanges: CROSS_ARRAY_RANGES,
    tickArrayBitmapExtension: null,
    parameters: {
      // headroom for the 1% transfer fee on the X deposit
      maxAmountX: 11_000n,
      maxAmountY: 210_000n,
      expectedLayoutVersion: null,
      bitmap: liquidityBitmap([0, 1]),
      liquidities,
    },
  });
  await sendTransaction(svm, addInstructions, market.lpOwner);
  return { feeMarket, pool };
}

/** A pool collecting fees in token Y only, seeded over `CROSS_ARRAY_RANGES`. */
async function initializeOnlyYPool(
  svm: LiteSVM,
  client: DlmmProClient,
  market: Market,
): Promise<Address> {
  // A non-whitelisted quote mint needs a token badge for OnlyY.
  const registryOperator = await createAndFundWallet(svm);
  await createAccessRegistryOperator(
    svm,
    market.admin,
    registryOperator.address,
    [AccessRegistryOperatorPermission.CreateTokenBadge],
  );
  const tokenBadgeY = await createTokenBadge(svm, {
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

const NO_FEE_LIMIT: NullableOptions<FeeLimit> = {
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
  pool: Address,
  fill: {
    inputAmount: bigint;
    swapForY: boolean;
    tickIdLimit: number | null;
    maxTickArrays?: number;
  },
): Promise<{ quote: QuotePartialFillResult; meta: TransactionMetadata }> {
  const { inputAmount, swapForY, tickIdLimit } = fill;
  const { quote, tickArrays, tickArrayBitmapExtension } =
    await client.pool.quotePartialFill({
      pool,
      swapper: market.swapper.address,
      ...fill,
    });

  const [inAccount, outAccount] = swapForY
    ? [market.swapperTokenX, market.swapperTokenY]
    : [market.swapperTokenY, market.swapperTokenX];
  const inBefore = getTokenAmount(svm, inAccount);
  const outBefore = getTokenAmount(svm, outAccount);

  const { instructions } = await client.pool.swapPartialFill({
    pool,
    tokenXMint: market.tokenXMint,
    tokenYMint: market.tokenYMint,
    userTokenIn: inAccount,
    userTokenOut: outAccount,
    user: market.swapper,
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
  const meta = await sendTransaction(svm, instructions, market.swapper);
  const poolAfter = await client.state.fetchPool(pool);

  expect({
    paid: inBefore - getTokenAmount(svm, inAccount),
    received: getTokenAmount(svm, outAccount) - outBefore,
    sqrtPrice: poolAfter.sqrtPrice,
    tickCurrentId: poolAfter.tickCurrentId,
    liquidity: poolAfter.liquidity,
  }).toEqual({
    paid: quote.amountIn,
    received: quote.transferFeeExcludedOutAmount,
    sqrtPrice: quote.nextSqrtPrice,
    tickCurrentId: quote.nextTickId,
    liquidity: quote.nextLiquidity,
  });
  return { quote, meta };
}

function expectSwapEvent(
  meta: TransactionMetadata,
  quote: QuotePartialFillResult,
): void {
  const event = findEvent(
    meta,
    EVT_SWAP_EVENT_DISCRIMINATOR,
    getEvtSwapEventDecoder(),
  );
  expect({
    amountIn: event.amountIn,
    amountLeft: event.amountLeft,
    amountOut: event.amountOut,
    transferFeeIn: event.transferFeeIn,
    transferFeeOut: event.transferFeeOut,
    mmFee: event.mmFee,
    protocolFee: event.protocolFee,
    limitOrderFee: event.limitOrderFee,
    hostFee: event.hostFee,
    partnerFee: event.partnerFee,
  }).toEqual({
    amountIn: quote.amountIn,
    amountLeft: quote.amountLeft,
    amountOut: quote.transferFeeExcludedOutAmount,
    transferFeeIn: quote.transferFeeIn,
    transferFeeOut: quote.transferFeeOut,
    mmFee: quote.mmFee,
    protocolFee: quote.protocolFee,
    limitOrderFee: quote.limitOrderFee,
    hostFee: quote.hostFee,
    partnerFee: quote.partnerFee,
  });
}

describe("quoteExactIn matches on-chain swap", () => {
  it("across tick arrays in both directions", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmRpc(svm));
    const market = await createFundedMarket({ svm });
    const pool = await initializeStaticPool(svm, client, market);
    await seedCrossArrayLiquidity(svm, client, market, pool);

    await assertQuoteMatchesExecution(svm, client, market, pool, 50_000n, true);
    await assertQuoteMatchesExecution(
      svm,
      client,
      market,
      pool,
      30_000n,
      false,
    );
    await assertQuoteMatchesExecution(svm, client, market, pool, 1_234n, true);
  });

  it("with dynamic fee enabled", async () => {
    const svm = initializeSVM();
    // LiteSVM's clock starts at unix_timestamp 0; the dynamic-fee reference
    // update assumes elapsed time since the epoch exceeds the filter period.
    warpToTime(svm, 1_755_000_000n);
    const client = new DlmmProClient(createSvmRpc(svm));
    const market = await createFundedMarket({ svm });

    const configArgs = defaultStaticConfigArgs();
    configArgs.poolFees.dynamicFeeParameter = DYNAMIC_FEE_PARAMETERS;
    const pool = await initializeStaticPool(svm, client, market, {
      configArgs,
    });
    await seedCrossArrayLiquidity(svm, client, market, pool);

    // consecutive swaps so the volatility accumulator kicks in
    await assertQuoteMatchesExecution(svm, client, market, pool, 50_000n, true);
    await assertQuoteMatchesExecution(svm, client, market, pool, 20_000n, true);
    await assertQuoteMatchesExecution(
      svm,
      client,
      market,
      pool,
      40_000n,
      false,
    );
  });

  it("binds only the tick arrays the traversal reaches to the pool", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmRpc(svm));
    const market = await createFundedMarket({ svm });
    const pool = await initializeStaticPool(svm, client, market);
    await seedCrossArrayLiquidity(svm, client, market, pool);

    const poolState = await client.state.fetchPool(pool);
    const selection = await tickArraysForSwap({
      pool,
      poolState,
      swapForY: true,
    });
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
      inputAmount: 1_000n,
      swapForY: true,
      hasReferral: false,
      currentSlot: clock.slot,
      currentTimestamp: clock.unixTimestamp,
      epoch: clock.epoch,
    };
    const baseline = quoteExactIn(params);
    const foreign = (await generateKeyPairSigner()).address;

    // An array at an index the bitmap walk never visits is skipped unread.
    const unreached = quoteExactIn({
      ...params,
      tickArrays: [...tickArrays, { pool: foreign, tickIndex: 999, ticks: [] }],
    });
    expect(unreached.outAmount).toBe(baseline.outAmount);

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
    const client = new DlmmProClient(createSvmRpc(svm));
    const market = await createFundedMarket({ svm });
    const pool = await initializeStaticPool(svm, client, market);
    await seedCrossArrayLiquidity(svm, client, market, pool);

    const inputAmount = 50_000n;
    const outBefore = getTokenAmount(svm, market.swapperTokenY);
    const { quote, tickArrays, tickArrayBitmapExtension } =
      await client.pool.quoteExactIn({
        pool,
        inputAmount,
        swapForY: true,
        hasReferral: true,
        swapper: market.swapper.address,
      });
    const { instructions: swapInstructions } = await client.pool.swap({
      pool,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      userTokenIn: market.swapperTokenX,
      userTokenOut: market.swapperTokenY,
      user: market.swapper,
      swapForY: true,
      referral: market.swapperTokenY,
      parameters: {
        inputAmount,
        minimumOutputAmount: 0n,
      },
      tickArrays,
      tickArrayBitmapExtension,
    });
    await sendTransaction(svm, swapInstructions, market.swapper);
    expect(quote.hostFee > 0n).toBe(true);
    expect(getTokenAmount(svm, market.swapperTokenY) - outBefore).toBe(
      quote.transferFeeExcludedOutAmount + quote.hostFee,
    );
  });

  it("splits fees to the partner and referral", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmRpc(svm));
    const market = await createFundedMarket({ svm });

    // The dynamic config's creator authority becomes the pool partner.
    const config = await createDynamicConfig(
      svm,
      market.operator,
      market.payer,
      nextConfigIndex(),
      market.creator.address,
      { permission: 0n, partnerFeeBps: 2_500 },
    );
    const { instructions, pool } =
      await client.pool.initializePoolWithDynamicConfig({
        config,
        poolCreatorAuthority: market.creator,
        tokenXMint: market.tokenXMint,
        tokenYMint: market.tokenYMint,
        creator: market.creator.address,
        payer: market.payer,
        parameters: defaultDynamicPoolParameters(SQRT_PRICE_ONE),
      });
    await sendTransaction(svm, instructions, market.payer);
    await seedCrossArrayLiquidity(svm, client, market, pool);

    // Fees are collected in the output token, so the referral holds that mint.
    const sold = await assertQuoteMatchesExecution(
      svm,
      client,
      market,
      pool,
      100_000n,
      true,
      market.lpTokenY,
    );
    expect(sold.partnerFee > 0n).toBe(true);
    const bought = await assertQuoteMatchesExecution(
      svm,
      client,
      market,
      pool,
      60_000n,
      false,
      market.lpTokenX,
    );
    expect(bought.partnerFee > 0n).toBe(true);
  });

  it("with fees collected on token Y only", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmRpc(svm));
    const market = await createFundedMarket({ svm });
    const pool = await initializeOnlyYPool(svm, client, market);

    // X -> Y takes the fee from the Y output, Y -> X from the Y input.
    await assertQuoteMatchesExecution(svm, client, market, pool, 50_000n, true);
    await assertQuoteMatchesExecution(
      svm,
      client,
      market,
      pool,
      30_000n,
      false,
    );
  });

  it("with a token-2022 transfer-fee mint on both swap directions", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmRpc(svm));
    const market = await createFundedMarket({ svm });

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
      50_000n,
      true,
    );
    // Y -> X: transfer fee reduces what the user receives
    await assertQuoteMatchesExecution(
      svm,
      client,
      feeMarket,
      pool,
      30_000n,
      false,
    );
  });

  it("rejects an input the transfer fee takes whole", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmRpc(svm));
    const market = await createFundedMarket({ svm });
    const { feeMarket, pool } = await initializeTransferFeePool(
      svm,
      client,
      market,
    );

    // The 1% fee rounds up to the single unit sent.
    const inputAmount = 1n;
    await expect(
      client.pool.quoteExactIn({ pool, inputAmount, swapForY: true }),
    ).rejects.toMatchObject({ code: PoolErrorCode.AmountIsZero });

    const poolState = await client.state.fetchPool(pool);
    const { instructions } = await client.pool.swap({
      pool,
      tokenXMint: feeMarket.tokenXMint,
      tokenYMint: feeMarket.tokenYMint,
      userTokenIn: feeMarket.swapperTokenX,
      userTokenOut: feeMarket.swapperTokenY,
      user: feeMarket.swapper,
      swapForY: true,
      parameters: { inputAmount, minimumOutputAmount: 0n },
      tickArrays: (await tickArraysForSwap({ pool, poolState, swapForY: true }))
        .tickArrays,
    });
    await sendTransactionExpectingError(
      svm,
      instructions,
      feeMarket.swapper,
      "AmountIsZero",
    );
  });

  it("on a liquidity-mining pool", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmRpc(svm));
    const market = await createFundedMarket({ svm });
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
    await assertQuoteMatchesExecution(svm, client, market, pool, 50_000n, true);
    await assertQuoteMatchesExecution(
      svm,
      client,
      market,
      pool,
      30_000n,
      false,
    );
  });

  it("rejects quoting until the time-based activation point", async () => {
    const svm = initializeSVM();
    warpToTime(svm, 1_700_000_000n);
    const current = Number(svm.getClock().unixTimestamp);
    const swapPoint = current + 60;
    const client = new DlmmProClient(createSvmRpc(svm));
    const market = await createFundedMarket({ svm });

    const parameters = defaultDynamicPoolParameters(SQRT_PRICE_ONE);
    parameters.extensions = encodePoolExtensions([
      PoolExtension.ActivationAccess,
    ]);
    parameters.activationType = ActivationType.Timestamp;
    parameters.activationPoint = BigInt(swapPoint);
    parameters.poolActivation = {
      whitelistedSwap: DEFAULT_ADDRESS,
      whitelistedAddLiquidity: DEFAULT_ADDRESS,
      whitelistedRemoveLiquidity: DEFAULT_ADDRESS,
      activations: [
        openActivationParameters(),
        timeBasedActivationParameters({
          swapPoint: BigInt(swapPoint),
          addLiquidityPoint: BigInt(current),
          removeLiquidityPoint: BigInt(swapPoint),
        }),
      ],
    };
    const config = await createDynamicConfig(
      svm,
      market.operator,
      market.payer,
      nextConfigIndex(),
      market.creator.address,
    );
    const { instructions, pool } =
      await client.pool.initializePoolWithDynamicConfig({
        config,
        poolCreatorAuthority: market.creator,
        tokenXMint: market.tokenXMint,
        tokenYMint: market.tokenYMint,
        creator: market.creator.address,
        payer: market.payer,
        parameters,
      });
    await sendTransaction(svm, instructions, market.payer);
    await seedCrossArrayLiquidity(svm, client, market, pool);

    const inputAmount = 1_000n;
    await expect(
      client.pool.quoteExactIn({
        pool,
        inputAmount,
        swapForY: true,
        swapper: market.swapper.address,
      }),
    ).rejects.toMatchObject({ code: PoolErrorCode.InvalidActivationAccess });

    const poolState = await client.state.fetchPool(pool);
    const { instructions: swapInstructions } = await client.pool.swap({
      pool,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      userTokenIn: market.swapperTokenX,
      userTokenOut: market.swapperTokenY,
      user: market.swapper,
      swapForY: true,
      parameters: { inputAmount, minimumOutputAmount: 0n },
      tickArrays: (
        await tickArraysForSwap({
          pool,
          poolState,
          swapForY: true,
        })
      ).tickArrays,
    });
    await sendTransactionExpectingError(
      svm,
      swapInstructions,
      market.swapper,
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
    const client = new DlmmProClient(createSvmRpc(svm));
    const market = await createFundedMarket({ svm });
    const pool = await initializeStaticPool(svm, client, market);
    await seedCrossArrayLiquidity(svm, client, market, pool);

    const inputAmount = 100_000_000n;
    const { quote, tickArrays, tickArrayBitmapExtension } =
      await client.pool.quoteExactIn({
        pool,
        inputAmount,
        swapForY: true,
        swapper: market.swapper.address,
      });
    expect(quote.amountLeft > 0n).toBe(true);

    const { instructions } = await client.pool.swap({
      pool,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      userTokenIn: market.swapperTokenX,
      userTokenOut: market.swapperTokenY,
      user: market.swapper,
      swapForY: true,
      parameters: { inputAmount, minimumOutputAmount: 0n },
      tickArrays,
      tickArrayBitmapExtension,
    });
    await sendTransactionExpectingError(
      svm,
      instructions,
      market.swapper,
      "NotConsumingFullAmountIn",
    );
  });

  it("with a time-scheduled base fee", async () => {
    const svm = initializeSVM();
    const start = 1_700_000_000n;
    warpToTime(svm, start);
    const client = new DlmmProClient(createSvmRpc(svm));
    const market = await createFundedMarket({ svm });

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

    const inputAmount = 50_000n;
    const atCliff = await client.pool.quoteExactIn({
      pool,
      inputAmount,
      swapForY: true,
      swapper: market.swapper.address,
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
    expect(afterPeriod.outAmount).not.toBe(atCliff.quote.outAmount);
    expect(afterPeriod.mmFee).not.toBe(atCliff.quote.mmFee);
  });
});

describe("quotePartialFill matches on-chain swapPartialFill", () => {
  const surplus = 100_000_000n;

  async function seededPool(): Promise<{
    svm: LiteSVM;
    client: DlmmProClient;
    market: Market;
    pool: Address;
  }> {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmRpc(svm));
    const market = await createFundedMarket({ svm });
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
    expect(quote.amountLeft > 0n).toBe(true);
    expect(quote.nextSqrtPrice).toBe(getSqrtPriceFromTickId(tickIdLimit));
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
    expect(sold.quote.amountLeft > 0n).toBe(true);
    expect({
      sqrtPrice: sold.quote.nextSqrtPrice,
      tickId: sold.quote.nextTickId,
      liquidity: sold.quote.nextLiquidity,
    }).toEqual({
      sqrtPrice: getSqrtPriceFromTickId(-50),
      tickId: -51,
      liquidity: liquidity,
    });

    const bought = await executeQuotedPartialFill(svm, client, market, pool, {
      inputAmount: surplus,
      swapForY: false,
      tickIdLimit: 50,
    });
    expectSwapEvent(bought.meta, bought.quote);
    expect(bought.quote.amountLeft > 0n).toBe(true);
    expect({
      sqrtPrice: bought.quote.nextSqrtPrice,
      tickId: bought.quote.nextTickId,
      liquidity: bought.quote.nextLiquidity,
    }).toEqual({
      sqrtPrice: getSqrtPriceFromTickId(50),
      tickId: 50,
      liquidity: liquidity,
    });
  });

  it("moving the price for free through a range without liquidity", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmRpc(svm));
    const market = await createFundedMarket({ svm });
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
        { inputAmount: 1_000n, swapForY, tickIdLimit },
      );
      expect(quote.amountIn).toBe(0n);
      expect(quote.nextTickId).toBe(nextTickId);

      // Nothing is transferred, so the program reports the move alone.
      const event = findEvent(
        meta,
        EVT_POOL_UPDATE_EVENT_DISCRIMINATOR,
        getEvtPoolUpdateEventDecoder(),
      );
      expect({
        postTickId: event.postTickId,
        postSqrtPrice: event.postSqrtPrice,
      }).toEqual({
        postTickId: nextTickId,
        postSqrtPrice: getSqrtPriceFromTickId(tickIdLimit),
      });
    }
  });

  it("taking no fee from the input for a move that fills nothing", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmRpc(svm));
    const market = await createFundedMarket({ svm });
    const pool = await initializeOnlyYPool(svm, client, market);
    // A single unit of Y: any fee on it would round up to all of it.
    const unit = 1n;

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
    expect(flipped.quote.amountIn).toBe(0n);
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
    expect(moved.quote.amountIn).toBe(0n);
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
    expect(quote.amountLeft > 0n).toBe(true);
    expect(quote.nextLiquidity).toBe(0n);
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
    expect(quote.amountLeft).toBe(surplus);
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
    expect(quote.nextSqrtPrice).toBe(getSqrtPriceFromTickId(lastLoadedTickId));
    expect(quote.nextTickId).toBe(lastLoadedTickId - 1);
  });

  it("failing with NothingFilled when no tick ahead holds liquidity", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmRpc(svm));
    const market = await createFundedMarket({ svm });
    const pool = await initializeStaticPool(svm, client, market);
    // The current tick array holds liquidity, all of it above the price.
    await openFundedPosition(svm, client, market, pool, [
      { tickLowerId: 10, tickUpperId: 120 },
    ]);

    const inputAmount = 1_000n;
    await expect(
      client.pool.quotePartialFill({
        pool,
        inputAmount,
        swapForY: true,
        tickIdLimit: null,
        swapper: market.swapper.address,
      }),
    ).rejects.toMatchObject({ code: PoolErrorCode.NothingFilled });

    const poolState = await client.state.fetchPool(pool);
    const { instructions } = await client.pool.swapPartialFill({
      pool,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      userTokenIn: market.swapperTokenX,
      userTokenOut: market.swapperTokenY,
      user: market.swapper,
      swapForY: true,
      parameters: {
        inputAmount,
        minimumOutputAmount: 0n,
        tickIdLimit: null,
        feeLimit: NO_FEE_LIMIT,
      },
      tickArrays: (await tickArraysForSwap({ pool, poolState, swapForY: true }))
        .tickArrays,
    });
    await sendTransactionExpectingError(
      svm,
      instructions,
      market.swapper,
      "NothingFilled",
    );
  });

  it("failing with LiquidityIsZero when no tick array ahead holds liquidity", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmRpc(svm));
    const market = await createFundedMarket({ svm });
    const pool = await initializeStaticPool(svm, client, market);
    // The only liquidity sits in the tick array above the current one.
    await openFundedPosition(svm, client, market, pool, [
      { tickLowerId: 130, tickUpperId: 200 },
    ]);

    const inputAmount = 1_000n;
    await expect(
      client.pool.quotePartialFill({
        pool,
        inputAmount,
        swapForY: true,
        tickIdLimit: null,
        swapper: market.swapper.address,
      }),
    ).rejects.toMatchObject({ code: PoolErrorCode.LiquidityIsZero });

    const { instructions } = await client.pool.swapPartialFill({
      pool,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      userTokenIn: market.swapperTokenX,
      userTokenOut: market.swapperTokenY,
      user: market.swapper,
      swapForY: true,
      parameters: {
        inputAmount,
        minimumOutputAmount: 0n,
        tickIdLimit: null,
        feeLimit: NO_FEE_LIMIT,
      },
      tickArrays: [],
    });
    await sendTransactionExpectingError(
      svm,
      instructions,
      market.swapper,
      "LiquidityIsZero",
    );
  });

  it("with a token-2022 transfer fee recomputed for the input it takes", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmRpc(svm));
    const market = await createFundedMarket({ svm });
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
    expect(quote.amountLeft > 0n).toBe(true);
    expect(quote.transferFeeIn > 0n).toBe(true);
  });
});
