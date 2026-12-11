import { BN } from "@coral-xyz/anchor";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey, Transaction } from "@solana/web3.js";
import { beforeAll, describe, expect, it } from "vitest";
import {
  DlmmProClient,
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
  createSvmConnection,
  getTokenAmount,
  initializeStaticPool,
  initializeSVM,
  mintSplTokenTo,
  pushPrice,
  seedCrossArrayLiquidity,
  seedPoolLiquidity,
  sendTransaction,
  sendTransactionExpectingError,
  type Market,
} from "./helpers";

describe("swap", () => {
  const svm = initializeSVM();
  const client = new DlmmProClient(createSvmConnection(svm));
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
});
