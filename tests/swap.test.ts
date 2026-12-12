import { BN } from "@coral-xyz/anchor";
import {
  ExtensionType,
  getAssociatedTokenAddressSync,
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
} from "@solana/spl-token";
import { PublicKey, Transaction } from "@solana/web3.js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  DlmmProClient,
  getSqrtPriceFromTickId,
  MAX_TICK_ID,
  MIN_TICK_ID,
  PoolErrorCode,
  type SwapPartialFillParameters,
} from "../src";
import { U64_MAX } from "../src/math";
import {
  accountExists,
  big,
  createAndFundWallet,
  createFundedMarket,
  createNativeMint,
  createSvmConnection,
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
  type Market,
} from "./helpers";

describe("swap", () => {
  const svm = initializeSVM();
  const connection = createSvmConnection(svm);
  const client = new DlmmProClient(connection);
  const inputAmount = new BN(50_000);

  let market: Market;
  let pool: PublicKey;

  beforeAll(async () => {
    market = await createFundedMarket({ svm, client });
    pool = await initializeStaticPool(svm, client, market);
    await seedCrossArrayLiquidity(svm, client, market, pool);
  });

  it("swaps X for Y across a tick array boundary with tickArraysForSwap", async () => {
    const xBefore = getTokenAmount(svm, market.swapperTokenX);
    const yBefore = getTokenAmount(svm, market.swapperTokenY);

    await pushPrice(svm, client, market, pool, "down", inputAmount);

    expect(
      xBefore.sub(getTokenAmount(svm, market.swapperTokenX)).eq(inputAmount),
    ).toBe(true);
    expect(big(getTokenAmount(svm, market.swapperTokenY))).toBeGreaterThan(
      big(yBefore),
    );
    const poolState = await client.state.fetchPool(pool);
    expect(poolState.tickCurrentId).toBeLessThan(-128);
  });

  it("passes the pool's bitmap extension unless told not to", async () => {
    const extended = await initializeStaticPool(svm, client, market);
    await seedPoolLiquidity(svm, client, market, extended);
    const { tx: extensionTx, tickArrayBitmapExtension } =
      await client.pool.initializeTickBitmapExtension({
        pool: extended,
        funder: market.payer.publicKey,
      });
    sendTransaction(svm, extensionTx, [market.payer]);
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
      user: market.swapper.publicKey,
      swapForY: false,
      parameters: {
        inputAmount,
        minimumOutputAmount: quote.transferFeeExcludedOutAmount,
      },
      tickArrays,
    };
    const accounts = (tx: Transaction) =>
      tx.instructions[tx.instructions.length - 1].keys.map((key) =>
        key.pubkey.toBase58(),
      );

    const { tx: omitted } = await client.pool.swap({
      ...swapArgs,
      tickArrayBitmapExtension: null,
    });
    expect(accounts(omitted)).not.toContain(
      tickArrayBitmapExtension.toBase58(),
    );

    const { tx } = await client.pool.swap(swapArgs);
    expect(accounts(tx)).toContain(tickArrayBitmapExtension.toBase58());
    sendTransaction(svm, tx, [market.swapper]);
  });

  it("reads the pool and its bitmap extension in one request", async () => {
    const plain = await initializeStaticPool(svm, client, market);
    const extended = await initializeStaticPool(svm, client, market);
    await seedPoolLiquidity(svm, client, market, extended);
    const { tx: extensionTx, tickArrayBitmapExtension } =
      await client.pool.initializeTickBitmapExtension({
        pool: extended,
        funder: market.payer.publicKey,
      });
    sendTransaction(svm, extensionTx, [market.payer]);

    for (const address of [plain, extended]) {
      const multiple = vi.spyOn(connection, "getMultipleAccountsInfo");
      const single = vi.spyOn(connection, "getAccountInfo");
      const { tickArrayBitmapExtension: extension, ...poolWithExtensions } =
        await client.state.fetchPoolAndTickArrayBitmapExtension(address);
      const requests = {
        multiple: multiple.mock.calls.length,
        single: single.mock.calls.length,
      };
      multiple.mockRestore();
      single.mockRestore();
      expect(requests).toEqual({ multiple: 1, single: 0 });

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

    const single = vi.spyOn(connection, "getAccountInfo");
    await client.pool.quoteExactIn({
      pool: extended,
      inputAmount,
      swapForY: false,
    });
    const reads = single.mock.calls.map(([address]) => address.toString());
    single.mockRestore();
    expect(reads).not.toContain(extended.toBase58());
    expect(reads).not.toContain(tickArrayBitmapExtension.toBase58());
  });

  it("creates the user's associated token accounts when none are passed", async () => {
    const user = createAndFundWallet(svm);
    mintSplTokenTo(svm, market.payer, market.tokenYMint, user.publicKey);
    const userTokenX = getAssociatedTokenAddressSync(
      market.tokenXMint,
      user.publicKey,
    );
    expect(accountExists(svm, userTokenX)).toBe(false);

    const { quote, tickArrays } = await client.pool.quoteExactIn({
      pool,
      inputAmount,
      swapForY: false,
    });
    const { tx } = await client.pool.swap({
      pool,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      user: user.publicKey,
      swapForY: false,
      parameters: {
        inputAmount,
        minimumOutputAmount: quote.transferFeeExcludedOutAmount,
      },
      tickArrays,
    });
    sendTransaction(svm, tx, [user]);

    expect(
      getTokenAmount(svm, userTokenX).eq(quote.transferFeeExcludedOutAmount),
    ).toBe(true);
  });

  it("rejects an input amount that does not fit in a u64", async () => {
    await expect(
      client.pool.swap({
        pool,
        tokenXMint: market.tokenXMint,
        tokenYMint: market.tokenYMint,
        userTokenIn: market.swapperTokenX,
        userTokenOut: market.swapperTokenY,
        user: market.swapper.publicKey,
        swapForY: true,
        parameters: {
          inputAmount: new BN(-1),
          minimumOutputAmount: new BN(0),
        },
        tickArrays: [],
      }),
    ).rejects.toMatchObject({ code: PoolErrorCode.InvalidParameters });
  });

  describe("swapPartialFill", () => {
    const parameters: SwapPartialFillParameters = {
      inputAmount,
      minimumOutputAmount: new BN(0),
      tickIdLimit: null,
      feeLimit: {
        maxTransferFeeInputMintBps: null,
        maxTransferFeeOutputMintBps: null,
        maxTradingFeeNumerator: null,
      },
    };
    const swapPartialFill = (
      target: PublicKey,
      overrides: Partial<SwapPartialFillParameters>,
      tickArrays: PublicKey[] = [],
    ) =>
      client.pool.swapPartialFill({
        pool: target,
        tokenXMint: market.tokenXMint,
        tokenYMint: market.tokenYMint,
        userTokenIn: market.swapperTokenY,
        userTokenOut: market.swapperTokenX,
        user: market.swapper.publicKey,
        swapForY: false,
        parameters: { ...parameters, ...overrides },
        tickArrays,
      });

    it("rejects parameters outside the instruction's ranges", async () => {
      const { feeLimit } = parameters;
      for (const overrides of [
        { inputAmount: U64_MAX.addn(1) },
        { minimumOutputAmount: new BN(-1) },
        { tickIdLimit: MIN_TICK_ID - 1 },
        { tickIdLimit: MAX_TICK_ID + 1 },
        { tickIdLimit: 0.5 },
        { feeLimit: { ...feeLimit, maxTransferFeeInputMintBps: 0x1_0000 } },
        { feeLimit: { ...feeLimit, maxTransferFeeOutputMintBps: -1 } },
        { feeLimit: { ...feeLimit, maxTradingFeeNumerator: U64_MAX.addn(1) } },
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
              maxTradingFeeNumerator: new BN(maxTradingFeeNumerator),
            },
          },
          tickArrays,
        );

      sendTransactionExpectingError(
        svm,
        (await withTradingFeeLimit(999_999)).tx,
        [market.swapper],
        "ExceededSlippage",
      );
      const yBefore = getTokenAmount(svm, market.swapperTokenY);
      sendTransaction(svm, (await withTradingFeeLimit(1_000_000)).tx, [
        market.swapper,
      ]);
      expect(
        yBefore.sub(getTokenAmount(svm, market.swapperTokenY)).toString(),
      ).toBe(inputAmount.toString());
    });
  });

  describe("syncPoolPrice", () => {
    const syncPoolPrice = async (target: PublicKey, tickId: number) => {
      const { tx } = await client.pool.syncPoolPrice({
        pool: target,
        user: market.swapper.publicKey,
        tickId,
      });
      return sendTransaction(svm, tx, [market.swapper]);
    };
    const priceOf = async (target: PublicKey) => {
      const { tickCurrentId, sqrtPrice } = await client.state.fetchPool(target);
      return { tickCurrentId, sqrtPrice: sqrtPrice.toString() };
    };
    const priceAt = (tickId: number, tickCurrentId: number) => ({
      tickCurrentId,
      sqrtPrice: getSqrtPriceFromTickId(tickId).toString(),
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

      expect(getTokenAmount(svm, market.swapperTokenX).eq(xBefore)).toBe(true);
      expect(getTokenAmount(svm, market.swapperTokenY).eq(yBefore)).toBe(true);
    });

    it("passes the tick arrays and extension that hold liquidity off the way", async () => {
      const gapped = await initializeStaticPool(svm, client, market);
      const { tx: extensionTx } =
        await client.pool.initializeTickBitmapExtension({
          pool: gapped,
          funder: market.payer.publicKey,
        });
      sendTransaction(svm, extensionTx, [market.payer]);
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
      const user = createAndFundWallet(svm);

      for (const [tickId, tickCurrentId] of [
        [300, 300],
        [-300, -301],
      ]) {
        const { tx } = await client.pool.syncPoolPrice({
          pool: empty,
          user: user.publicKey,
          tickId,
        });
        sendTransaction(svm, tx, [user]);
        expect(await priceOf(empty)).toEqual(priceAt(tickId, tickCurrentId));
      }

      for (const mint of [market.tokenXMint, market.tokenYMint]) {
        expect(
          accountExists(
            svm,
            getAssociatedTokenAddressSync(mint, user.publicKey),
          ),
        ).toBe(true);
      }
    });

    it("stops on liquidity, which takes the one unit it offers", async () => {
      const seeded = await initializeStaticPool(svm, client, market);
      await seedPoolLiquidity(svm, client, market, seeded);
      const yBefore = getTokenAmount(svm, market.swapperTokenY);

      await syncPoolPrice(seeded, 300);

      expect((await priceOf(seeded)).tickCurrentId).toBe(0);
      expect(
        yBefore.sub(getTokenAmount(svm, market.swapperTokenY)).toString(),
      ).toBe("1");
    });

    it("offers an input that covers the input mint's transfer fee", async () => {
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
      const withFee = await initializeStaticPool(svm, client, {
        ...market,
        tokenXMint,
      });
      const xBefore = getTokenAmount(svm, swapperTokenX);

      await syncPoolPrice(withFee, -300);

      expect(await priceOf(withFee)).toEqual(priceAt(-300, -301));
      expect(getTokenAmount(svm, swapperTokenX).eq(xBefore)).toBe(true);
    });

    it("wraps the one unit of a SOL input and unwraps it after", async () => {
      createNativeMint(svm);
      const empty = await initializeStaticPool(svm, client, {
        ...market,
        tokenYMint: NATIVE_MINT,
      });
      const user = createAndFundWallet(svm);

      const { tx } = await client.pool.syncPoolPrice({
        pool: empty,
        user: user.publicKey,
        tickId: 300,
      });
      sendTransaction(svm, tx, [user]);

      expect(await priceOf(empty)).toEqual(priceAt(300, 300));
      expect(
        accountExists(
          svm,
          getAssociatedTokenAddressSync(NATIVE_MINT, user.publicKey),
        ),
      ).toBe(false);
    });

    it("rejects a tick outside the tick range", async () => {
      for (const tickId of [MIN_TICK_ID - 1, MAX_TICK_ID + 1, 0.5]) {
        await expect(
          client.pool.syncPoolPrice({
            pool,
            user: market.swapper.publicKey,
            tickId,
          }),
        ).rejects.toMatchObject({ code: PoolErrorCode.InvalidParameters });
      }
    });
  });
});
