import type { Address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  ACCESS_REGISTRY_PROGRAM_ADDRESS,
  deriveOracle,
  derivePosition,
  deriveReserve,
  DLMM_PRO_PROGRAM_ADDRESS,
  DlmmProClient,
  findNftAccount,
  getAmountsFromLiquidity,
  getLiquidityFromAmounts,
} from "../../src/kit";
import {
  accountExists,
  addLiquidity,
  claimFee,
  closePosition,
  createFundedMarket,
  createSvmRpc,
  DEFAULT_TICK_RANGES,
  getPositionTotalLiquidity,
  getTokenAmount,
  initializeStaticPool,
  initializeSVM,
  openPosition,
  removeLiquidity,
  swap,
  type Market,
} from "./helpers";

describe("e2e", () => {
  const svm = initializeSVM();
  const client = new DlmmProClient(createSvmRpc(svm));
  const tickRanges = DEFAULT_TICK_RANGES;
  const tickLowerId = tickRanges[0].tickLowerId;
  const tickUpperId = tickRanges[0].tickUpperId;

  let market: Market;
  let pool: Address;
  let nftMint: Address;

  it("creates a pool", async () => {
    market = await createFundedMarket({ svm });
    pool = await initializeStaticPool(svm, client, market);
    expect(accountExists(svm, pool)).toBe(true);
    expect(accountExists(svm, await deriveOracle(pool))).toBe(true);
    await expect(client.state.fetchPool(market.payer.address)).rejects.toThrow(
      `not owned by ${DLMM_PRO_PROGRAM_ADDRESS}`,
    );
    await expect(
      client.state.fetchTokenBadge(market.payer.address),
    ).rejects.toThrow(`not owned by ${ACCESS_REGISTRY_PROGRAM_ADDRESS}`);
  });

  it("opens a position", async () => {
    const opened = await openPosition(svm, client, {
      pool,
      owner: market.lpOwner.address,
      payer: market.payer,
      tickRanges,
    });
    nftMint = opened.nftMint;
    expect(accountExists(svm, opened.position)).toBe(true);
    expect(accountExists(svm, nftMint)).toBe(true);
  });

  it("adds liquidity", async () => {
    const maxToken = 50_000n;
    await addLiquidity(svm, client, {
      pool,
      nftMint,
      signer: market.lpOwner,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      userTokenX: market.lpTokenX,
      userTokenY: market.lpTokenY,
      tickRanges,
      deposits: [
        { positionIndex: 0, maxTokenX: maxToken, maxTokenY: maxToken },
      ],
    });

    const poolState = await client.state.fetchPool(pool);
    const liquidity = getLiquidityFromAmounts({
      maxTokenX: maxToken,
      maxTokenY: maxToken,
      tickLowerId,
      tickUpperId,
      tickCurrentId: poolState.tickCurrentId,
      currentSqrtPrice: poolState.sqrtPrice,
    });
    const amounts = getAmountsFromLiquidity({
      liquidity,
      tickLowerId,
      tickUpperId,
      tickCurrentId: poolState.tickCurrentId,
      currentSqrtPrice: poolState.sqrtPrice,
    });

    expect(
      getTokenAmount(svm, await deriveReserve(market.tokenXMint, pool)),
    ).toBe(amounts.amountX);
    expect(
      getTokenAmount(svm, await deriveReserve(market.tokenYMint, pool)),
    ).toBe(amounts.amountY);
    expect(amounts.amountX).toBe(maxToken);
    expect(amounts.amountY).toBe(maxToken);
  });

  it("swaps Y to X", async () => {
    const xBefore = getTokenAmount(svm, market.swapperTokenX);
    const yBefore = getTokenAmount(svm, market.swapperTokenY);
    const inputAmount = 5_000n;
    const { quote } = await client.pool.quoteExactIn({
      pool,
      inputAmount,
      swapForY: false,
      swapper: market.swapper.address,
    });

    await swap(svm, client, {
      pool,
      user: market.swapper,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      userTokenIn: market.swapperTokenY,
      userTokenOut: market.swapperTokenX,
      inputAmount,
    });

    expect({
      paid: yBefore - getTokenAmount(svm, market.swapperTokenY),
      received: getTokenAmount(svm, market.swapperTokenX) - xBefore,
    }).toEqual({
      paid: inputAmount,
      received: quote.transferFeeExcludedOutAmount,
    });
  });

  it("swaps X to Y", async () => {
    const xBefore = getTokenAmount(svm, market.swapperTokenX);
    const yBefore = getTokenAmount(svm, market.swapperTokenY);
    const inputAmount = 5_000n;
    const { quote } = await client.pool.quoteExactIn({
      pool,
      inputAmount,
      swapForY: true,
      swapper: market.swapper.address,
    });

    await swap(svm, client, {
      pool,
      user: market.swapper,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      userTokenIn: market.swapperTokenX,
      userTokenOut: market.swapperTokenY,
      inputAmount,
    });

    expect({
      paid: xBefore - getTokenAmount(svm, market.swapperTokenX),
      received: getTokenAmount(svm, market.swapperTokenY) - yBefore,
    }).toEqual({
      paid: inputAmount,
      received: quote.transferFeeExcludedOutAmount,
    });
  });

  it("claims swap fees", async () => {
    const xBefore = getTokenAmount(svm, market.lpTokenX);
    const yBefore = getTokenAmount(svm, market.lpTokenY);
    const poolState = await client.state.fetchPool(pool);
    const liquidity = await getPositionTotalLiquidity(client, nftMint);

    // The sole position spans the active range and its fee checkpoints are
    // zero, so its fee growth inside equals the pool's global fee growth and
    // the claim is exactly liquidity * feeGrowthGlobal >> 64.
    const expectedX = (poolState.feeGrowthGlobalX * liquidity) >> 64n;
    const expectedY = (poolState.feeGrowthGlobalY * liquidity) >> 64n;

    await claimFee(svm, client, {
      pool,
      nftMint,
      signer: market.lpOwner,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      userTokenX: market.lpTokenX,
      userTokenY: market.lpTokenY,
      tickRanges,
    });

    expect(expectedX).toBeGreaterThan(0n);
    expect(expectedY).toBeGreaterThan(0n);
    expect(getTokenAmount(svm, market.lpTokenX) - xBefore).toBe(expectedX);
    expect(getTokenAmount(svm, market.lpTokenY) - yBefore).toBe(expectedY);
  });

  it("removes liquidity", async () => {
    const liquidity = await getPositionTotalLiquidity(client, nftMint);
    expect(liquidity).toBeGreaterThan(0n);

    const xBefore = getTokenAmount(svm, market.lpTokenX);
    const yBefore = getTokenAmount(svm, market.lpTokenY);
    const poolState = await client.state.fetchPool(pool);
    const expected = getAmountsFromLiquidity({
      liquidity: -liquidity,
      tickLowerId,
      tickUpperId,
      tickCurrentId: poolState.tickCurrentId,
      currentSqrtPrice: poolState.sqrtPrice,
    });

    await removeLiquidity(svm, client, {
      pool,
      nftMint,
      signer: market.lpOwner,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      userTokenX: market.lpTokenX,
      userTokenY: market.lpTokenY,
      tickRanges,
      withdrawals: [{ positionIndex: 0, liquidity }],
    });

    expect(await getPositionTotalLiquidity(client, nftMint)).toBe(0n);
    expect(getTokenAmount(svm, market.lpTokenX) - xBefore).toBe(
      expected.amountX,
    );
    expect(getTokenAmount(svm, market.lpTokenY) - yBefore).toBe(
      expected.amountY,
    );
  });

  it("closes the position", async () => {
    const position = await derivePosition(nftMint);
    const nftAccount = await findNftAccount(nftMint, market.lpOwner.address);
    const lamportsBefore = svm.getBalance(market.lpOwner.address) ?? 0n;

    await closePosition(svm, client, {
      pool,
      nftMint,
      owner: market.lpOwner,
      rentReceiver: market.lpOwner.address,
      tickRanges,
    });

    expect(accountExists(svm, position)).toBe(false);
    expect(accountExists(svm, nftMint)).toBe(false);
    expect(accountExists(svm, nftAccount)).toBe(false);
    expect(
      (svm.getBalance(market.lpOwner.address) ?? 0n) > lamportsBefore,
    ).toBe(true);
  });
});
