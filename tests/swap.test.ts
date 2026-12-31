import { type Address, type Instruction } from "@solana/kit";
import { TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { beforeAll, describe, expect, it } from "vitest";
import {
  DlmmProClient,
  getSqrtPriceFromTickId,
  MAX_TICK_ID,
  MIN_TICK_ID,
  NATIVE_MINT,
  PoolErrorCode,
  type NullableOptions,
  type SwapPartialFillParameters,
} from "../src";
import { U64_MAX } from "../src/math";
import {
  accountExists,
  associatedTokenAddress,
  createAndFundWallet,
  createFundedMarket,
  createNativeMint,
  createSvmRpc,
  createToken2022Mint,
  getTokenAmount,
  initializeStaticPool,
  initializeSVM,
  mintSplTokenTo,
  openFundedPosition,
  pushPrice,
  seedCrossArrayLiquidity,
  seedPoolLiquidity,
  sendTransaction,
  sendTransactionExpectingError,
  type AccountRequest,
  type Market,
} from "./helpers";

describe("swap", () => {
  const svm = initializeSVM();
  const requests: AccountRequest[] = [];
  const client = new DlmmProClient(createSvmRpc(svm, requests));
  const inputAmount = 50_000n;

  let market: Market;
  let pool: Address;

  beforeAll(async () => {
    market = await createFundedMarket({ svm });
    pool = await initializeStaticPool(svm, client, market);
    await seedCrossArrayLiquidity(svm, client, market, pool);
  });

  it("swaps X for Y across a tick array boundary with tickArraysForSwap", async () => {
    const xBefore = getTokenAmount(svm, market.swapperTokenX);
    const yBefore = getTokenAmount(svm, market.swapperTokenY);

    await pushPrice(svm, client, market, pool, "down", inputAmount);

    expect(xBefore - getTokenAmount(svm, market.swapperTokenX)).toBe(
      inputAmount,
    );
    expect(getTokenAmount(svm, market.swapperTokenY)).toBeGreaterThan(yBefore);
    const poolState = await client.state.fetchPool(pool);
    expect(poolState.tickCurrentId).toBeLessThan(-128);
  });

  it("passes the pool's bitmap extension unless told not to", async () => {
    const extended = await initializeStaticPool(svm, client, market);
    await seedPoolLiquidity(svm, client, market, extended);
    const { instructions: extensionInstructions, tickArrayBitmapExtension } =
      await client.pool.initializeTickBitmapExtension({
        pool: extended,
        funder: market.payer,
      });
    await sendTransaction(svm, extensionInstructions, market.payer);
    const { quote, tickArrays } = await client.pool.quoteExactIn({
      pool: extended,
      inputAmount,
      swapForY: false,
    });
    const swapArgs = {
      pool: extended,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      userTokenIn: market.swapperTokenY,
      userTokenOut: market.swapperTokenX,
      user: market.swapper,
      swapForY: false,
      parameters: {
        inputAmount,
        minimumOutputAmount: quote.transferFeeExcludedOutAmount,
      },
      tickArrays,
    };
    const accounts = (instructions: Instruction[]) =>
      instructions[instructions.length - 1].accounts?.map(
        (account) => account.address,
      );

    const { instructions: omitted } = await client.pool.swap({
      ...swapArgs,
      tickArrayBitmapExtension: null,
    });
    expect(accounts(omitted)).not.toContain(tickArrayBitmapExtension);

    const { instructions } = await client.pool.swap(swapArgs);
    expect(accounts(instructions)).toContain(tickArrayBitmapExtension);
    await sendTransaction(svm, instructions, market.swapper);
  });

  it("reads the pool and its bitmap extension in one request", async () => {
    const plain = await initializeStaticPool(svm, client, market);
    const extended = await initializeStaticPool(svm, client, market);
    await seedPoolLiquidity(svm, client, market, extended);
    const { instructions: extensionInstructions, tickArrayBitmapExtension } =
      await client.pool.initializeTickBitmapExtension({
        pool: extended,
        funder: market.payer,
      });
    await sendTransaction(svm, extensionInstructions, market.payer);

    for (const address of [plain, extended]) {
      requests.length = 0;
      const { tickArrayBitmapExtension: extension, ...poolWithExtensions } =
        await client.state.fetchPoolAndTickArrayBitmapExtension(address);
      expect(requests.map(({ method }) => method)).toEqual([
        "getMultipleAccounts",
      ]);

      expect(poolWithExtensions).toEqual(
        await client.state.fetchPoolWithExtensions(address),
      );
      expect(extension).toEqual(
        address === extended
          ? await client.state.fetchTickArrayBitmapExtension(
              tickArrayBitmapExtension,
            )
          : null,
      );
    }

    requests.length = 0;
    await client.pool.quoteExactIn({
      pool: extended,
      inputAmount,
      swapForY: false,
    });
    const reads = requests
      .filter(({ method }) => method === "getAccountInfo")
      .flatMap(({ addresses }) => addresses);
    expect(reads).not.toContain(extended);
    expect(reads).not.toContain(tickArrayBitmapExtension);
  });

  it("creates the user's associated token accounts when none are passed", async () => {
    const user = await createAndFundWallet(svm);
    await mintSplTokenTo(svm, market.payer, market.tokenYMint, user.address);
    const userTokenX = await associatedTokenAddress(
      market.tokenXMint,
      user.address,
    );
    expect(accountExists(svm, userTokenX)).toBe(false);

    const { quote, tickArrays } = await client.pool.quoteExactIn({
      pool,
      inputAmount,
      swapForY: false,
    });
    const { instructions } = await client.pool.swap({
      pool,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      user,
      swapForY: false,
      parameters: {
        inputAmount,
        minimumOutputAmount: quote.transferFeeExcludedOutAmount,
      },
      tickArrays,
    });
    await sendTransaction(svm, instructions, user);

    expect(getTokenAmount(svm, userTokenX)).toBe(
      quote.transferFeeExcludedOutAmount,
    );
  });

  it("rejects an input amount that does not fit in a u64", async () => {
    await expect(
      client.pool.swap({
        pool,
        tokenXMint: market.tokenXMint,
        tokenYMint: market.tokenYMint,
        userTokenIn: market.swapperTokenX,
        userTokenOut: market.swapperTokenY,
        user: market.swapper,
        swapForY: true,
        parameters: {
          inputAmount: -1n,
          minimumOutputAmount: 0n,
        },
        tickArrays: [],
      }),
    ).rejects.toMatchObject({ code: PoolErrorCode.InvalidParameters });
  });

  describe("swapPartialFill", () => {
    const parameters: NullableOptions<SwapPartialFillParameters> = {
      inputAmount,
      minimumOutputAmount: 0n,
      tickIdLimit: null,
      feeLimit: {
        maxTransferFeeInputMintBps: null,
        maxTransferFeeOutputMintBps: null,
        maxTradingFeeNumerator: null,
      },
    };
    const swapPartialFill = (
      target: Address,
      overrides: Partial<NullableOptions<SwapPartialFillParameters>>,
      tickArrays: Address[] = [],
    ) =>
      client.pool.swapPartialFill({
        pool: target,
        tokenXMint: market.tokenXMint,
        tokenYMint: market.tokenYMint,
        userTokenIn: market.swapperTokenY,
        userTokenOut: market.swapperTokenX,
        user: market.swapper,
        swapForY: false,
        parameters: { ...parameters, ...overrides },
        tickArrays,
      });

    it("rejects parameters outside the instruction's ranges", async () => {
      const { feeLimit } = parameters;
      for (const overrides of [
        { inputAmount: U64_MAX + 1n },
        { minimumOutputAmount: -1n },
        { tickIdLimit: MIN_TICK_ID - 1 },
        { tickIdLimit: MAX_TICK_ID + 1 },
        { tickIdLimit: 0.5 },
        { feeLimit: { ...feeLimit, maxTransferFeeInputMintBps: 0x1_0000 } },
        { feeLimit: { ...feeLimit, maxTransferFeeOutputMintBps: -1 } },
        { feeLimit: { ...feeLimit, maxTradingFeeNumerator: U64_MAX + 1n } },
      ]) {
        await expect(swapPartialFill(pool, overrides)).rejects.toMatchObject({
          code: PoolErrorCode.InvalidParameters,
        });
      }
    });

    it("passes the fee limit to the program", async () => {
      const limited = await initializeStaticPool(svm, client, market);
      await seedPoolLiquidity(svm, client, market, limited);
      const { tickArrays } = await client.pool.quotePartialFill({
        pool: limited,
        inputAmount,
        swapForY: false,
        tickIdLimit: null,
      });
      // The pool charges its fixed base fee of 1_000_000.
      const withTradingFeeLimit = (maxTradingFeeNumerator: number) =>
        swapPartialFill(
          limited,
          {
            feeLimit: {
              maxTransferFeeInputMintBps: 0,
              maxTransferFeeOutputMintBps: 0,
              maxTradingFeeNumerator: BigInt(maxTradingFeeNumerator),
            },
          },
          tickArrays,
        );

      await sendTransactionExpectingError(
        svm,
        (await withTradingFeeLimit(999_999)).instructions,
        market.swapper,
        "ExceededSlippage",
      );
      const yBefore = getTokenAmount(svm, market.swapperTokenY);
      await sendTransaction(
        svm,
        (await withTradingFeeLimit(1_000_000)).instructions,
        market.swapper,
      );
      expect(yBefore - getTokenAmount(svm, market.swapperTokenY)).toBe(
        inputAmount,
      );
    });
  });

  describe("syncPoolPrice", () => {
    const syncPoolPrice = async (target: Address, tickId: number) => {
      const { instructions } = await client.pool.syncPoolPrice({
        pool: target,
        user: market.swapper,
        tickId,
      });
      return sendTransaction(svm, instructions, market.swapper);
    };
    const priceOf = async (target: Address) => {
      const { tickCurrentId, sqrtPrice } = await client.state.fetchPool(target);
      return { tickCurrentId, sqrtPrice };
    };
    const priceAt = (tickId: number, tickCurrentId: number) => ({
      tickCurrentId,
      sqrtPrice: getSqrtPriceFromTickId(tickId),
    });

    it("moves a pool without liquidity to the tick's price and takes no token", async () => {
      const empty = await initializeStaticPool(svm, client, market);
      const xBefore = getTokenAmount(svm, market.swapperTokenX);
      const yBefore = getTokenAmount(svm, market.swapperTokenY);

      // Moving up ends on the tick, moving down one tick under it.
      for (const [tickId, tickCurrentId] of [
        [300, 300],
        [-300, -301],
      ]) {
        await syncPoolPrice(empty, tickId);
        expect(await priceOf(empty)).toEqual(priceAt(tickId, tickCurrentId));

        // On that price already, the program leaves the pool as is.
        const meta = await syncPoolPrice(empty, tickId);
        expect(meta.innerInstructions().flat()).toEqual([]);
        expect(await priceOf(empty)).toEqual(priceAt(tickId, tickCurrentId));
      }

      expect(getTokenAmount(svm, market.swapperTokenX)).toBe(xBefore);
      expect(getTokenAmount(svm, market.swapperTokenY)).toBe(yBefore);
    });

    it("passes the tick arrays and extension that hold liquidity off the way", async () => {
      const gapped = await initializeStaticPool(svm, client, market);
      const { instructions: extensionInstructions } =
        await client.pool.initializeTickBitmapExtension({
          pool: gapped,
          funder: market.payer,
        });
      await sendTransaction(svm, extensionInstructions, market.payer);
      await openFundedPosition(svm, client, market, gapped, [
        { tickLowerId: -100, tickUpperId: -50 },
        { tickLowerId: 50, tickUpperId: 100 },
      ]);

      // Each limit shares its tick array with liquidity that lies past it.
      await syncPoolPrice(gapped, -20);
      expect(await priceOf(gapped)).toEqual(priceAt(-20, -21));
      await syncPoolPrice(gapped, 20);
      expect(await priceOf(gapped)).toEqual(priceAt(20, 20));
    });

    it("creates the user's associated token accounts for a wallet that holds neither token", async () => {
      const empty = await initializeStaticPool(svm, client, market);
      const user = await createAndFundWallet(svm);

      for (const [tickId, tickCurrentId] of [
        [300, 300],
        [-300, -301],
      ]) {
        const { instructions } = await client.pool.syncPoolPrice({
          pool: empty,
          user,
          tickId,
        });
        await sendTransaction(svm, instructions, user);
        expect(await priceOf(empty)).toEqual(priceAt(tickId, tickCurrentId));
      }

      for (const mint of [market.tokenXMint, market.tokenYMint]) {
        expect(
          accountExists(svm, await associatedTokenAddress(mint, user.address)),
        ).toBe(true);
      }
    });

    it("stops on liquidity, which takes the one unit it offers", async () => {
      const seeded = await initializeStaticPool(svm, client, market);
      await seedPoolLiquidity(svm, client, market, seeded);
      const yBefore = getTokenAmount(svm, market.swapperTokenY);

      await syncPoolPrice(seeded, 300);

      expect((await priceOf(seeded)).tickCurrentId).toBe(0);
      expect(yBefore - getTokenAmount(svm, market.swapperTokenY)).toBe(1n);
    });

    it("offers an input that covers the input mint's transfer fee", async () => {
      const tokenXMint = await createToken2022Mint(svm, market.payer, [
        {
          type: "TransferFeeConfig",
          transferFeeBasisPoints: 100,
          maximumFee: 1_000_000_000n,
        },
      ]);
      const swapperTokenX = await mintSplTokenTo(
        svm,
        market.payer,
        tokenXMint,
        market.swapper.address,
        TOKEN_2022_PROGRAM_ADDRESS,
      );
      const withFee = await initializeStaticPool(svm, client, {
        ...market,
        tokenXMint,
      });
      const xBefore = getTokenAmount(svm, swapperTokenX);

      await syncPoolPrice(withFee, -300);

      expect(await priceOf(withFee)).toEqual(priceAt(-300, -301));
      expect(getTokenAmount(svm, swapperTokenX)).toBe(xBefore);
    });

    it("moves for free at a transfer fee of 100% and fails on liquidity", async () => {
      const tokenXMint = await createToken2022Mint(svm, market.payer, [
        {
          type: "TransferFeeConfig",
          transferFeeBasisPoints: 10_000,
          maximumFee: 1_000_000_000n,
        },
      ]);
      const swapperTokenX = await mintSplTokenTo(
        svm,
        market.payer,
        tokenXMint,
        market.swapper.address,
        TOKEN_2022_PROGRAM_ADDRESS,
      );
      const lpTokenX = await mintSplTokenTo(
        svm,
        market.payer,
        tokenXMint,
        market.lpOwner.address,
        TOKEN_2022_PROGRAM_ADDRESS,
      );
      const feeMarket = { ...market, tokenXMint, swapperTokenX, lpTokenX };
      const gapped = await initializeStaticPool(svm, client, feeMarket);
      await openFundedPosition(svm, client, feeMarket, gapped, [
        { tickLowerId: -100, tickUpperId: -50 },
      ]);
      const xBefore = getTokenAmount(svm, swapperTokenX);

      await syncPoolPrice(gapped, -20);
      expect(await priceOf(gapped)).toEqual(priceAt(-20, -21));
      expect(getTokenAmount(svm, swapperTokenX)).toBe(xBefore);

      const { instructions } = await client.pool.syncPoolPrice({
        pool: gapped,
        user: market.swapper,
        tickId: -300,
      });
      await sendTransactionExpectingError(
        svm,
        instructions,
        market.swapper,
        "ExceededSlippage",
      );
    });

    it("wraps the one unit of a SOL input and unwraps it after", async () => {
      createNativeMint(svm);
      const empty = await initializeStaticPool(svm, client, {
        ...market,
        tokenYMint: NATIVE_MINT,
      });
      const user = await createAndFundWallet(svm);

      const { instructions } = await client.pool.syncPoolPrice({
        pool: empty,
        user,
        tickId: 300,
      });
      await sendTransaction(svm, instructions, user);

      expect(await priceOf(empty)).toEqual(priceAt(300, 300));
      expect(
        accountExists(
          svm,
          await associatedTokenAddress(NATIVE_MINT, user.address),
        ),
      ).toBe(false);
    });

    it("rejects a tick outside the tick range", async () => {
      for (const tickId of [MIN_TICK_ID - 1, MAX_TICK_ID + 1, 0.5]) {
        await expect(
          client.pool.syncPoolPrice({
            pool,
            user: market.swapper,
            tickId,
          }),
        ).rejects.toMatchObject({ code: PoolErrorCode.InvalidParameters });
      }
    });
  });
});
