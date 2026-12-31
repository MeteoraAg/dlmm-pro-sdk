import {
  getApproveInstruction,
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import { beforeAll, describe, expect, it } from "vitest";
import {
  calculateTransferFeeExcludedAmount,
  deriveTickArray,
  DlmmProClient,
  encodePoolExtensions,
  findNftAccount,
  getAmountsFromLiquidity,
  getLiquidityFromAmounts,
  getSqrtPriceFromTickId,
  liquidityBitmap,
  PoolErrorCode,
  PoolExtension,
  PositionDelegatePermission,
  positionDelegatePermissionMask,
  positionTotalLiquidity,
  type TickRange,
} from "../src";
import { readTransferFeeMint } from "../src/helpers/account_reads";
import { U64_MAX } from "../src/math";
import {
  accrueFees,
  approveNftDelegate,
  createAndFundWallet,
  createFundedMarket,
  createSvmRpc,
  createToken2022Mint,
  defaultStaticConfigArgs,
  getTokenAmount,
  initializeStaticPool,
  initializeSVM,
  lpAccounts,
  mintSplTokenTo,
  openFundedPosition,
  openPosition,
  pushPrice,
  sendTransaction,
  sendTransactionExpectingError,
  type AccountRequest,
  type Market,
} from "./helpers";

const RANGE_A: TickRange = { tickLowerId: -64, tickUpperId: 64 };
const RANGE_B: TickRange = { tickLowerId: -16, tickUpperId: 16 };
const RANGE_ABOVE: TickRange = { tickLowerId: 200, tickUpperId: 264 };
const RANGE_HIGH: TickRange = { tickLowerId: 64, tickUpperId: 192 };
const RANGE_LOW: TickRange = { tickLowerId: -192, tickUpperId: -64 };
// A fresh pool opens at tick 0's exact sqrt price.
const RANGE_AT_PRICE: TickRange = { tickLowerId: 0, tickUpperId: 64 };
// A funded RANGE_A position holds 5M of each token, so this swap moves the
// price out of RANGE_A and into the range beyond it.
const CLEAR_RANGE_A = 7_000_000n;

describe("fee compounding", () => {
  const svm = initializeSVM();
  const requests: AccountRequest[] = [];
  const client = new DlmmProClient(createSvmRpc(svm, requests));

  let market: Market;

  beforeAll(async () => {
    market = await createFundedMarket({ svm });
  });

  it("previews claimable fees that match the on-chain claim", async () => {
    const pool = await initializeStaticPool(svm, client, market);
    await openFundedPosition(svm, client, market, pool, [RANGE_A]);
    await accrueFees(svm, client, market, pool);
    const opened = await openFundedPosition(svm, client, market, pool, [
      RANGE_A,
      RANGE_B,
    ]);
    await accrueFees(svm, client, market, pool);

    const { instructions: refresh } =
      await client.position.refreshFeesAndRewards({
        pool,
        nftMint: opened.nftMint,
        owner: market.lpOwner.address,
        signer: market.lpOwner,
        bitmap: liquidityBitmap([1]),
        tickRanges: [RANGE_B],
      });
    await sendTransaction(svm, refresh, market.lpOwner);

    // Push the price above RANGE_B so slot 1 stops earning and its upper tick
    // sits below the current tick when the growth inside is evaluated.
    await pushPrice(svm, client, market, pool, "up", 10_000_000n);
    expect(
      (await client.state.fetchPool(pool)).tickCurrentId,
    ).toBeGreaterThanOrEqual(RANGE_B.tickUpperId);
    await accrueFees(svm, client, market, pool);

    const partial = await client.position.getClaimableFees({
      pool,
      nftMint: opened.nftMint,
      bitmap: liquidityBitmap([0]),
    });
    const stale = await client.state.decodePositions(opened.position);
    expect(partial.slots[1].feeX).toBe(stale[1].feePendingX);
    expect(partial.slots[1].feeY).toBe(stale[1].feePendingY);
    expect(partial.slots[0].feeX).toBeGreaterThan(0n);
    expect(partial.slots[1].feeX).toBeGreaterThan(0n);

    let xBefore = getTokenAmount(svm, market.lpTokenX);
    let yBefore = getTokenAmount(svm, market.lpTokenY);
    const { instructions: claimOne } = await client.position.claimFee({
      ...lpAccounts(market, pool, opened.nftMint),
      bitmap: liquidityBitmap([0]),
      tickRanges: [RANGE_A],
    });
    await sendTransaction(svm, claimOne, market.lpOwner);
    expect(getTokenAmount(svm, market.lpTokenX) - xBefore).toBe(partial.feeX);
    expect(getTokenAmount(svm, market.lpTokenY) - yBefore).toBe(partial.feeY);

    await accrueFees(svm, client, market, pool);
    const full = await client.position.getClaimableFees({
      pool,
      nftMint: opened.nftMint,
    });
    expect(full.bitmap).toBe(liquidityBitmap([0, 1]));
    xBefore = getTokenAmount(svm, market.lpTokenX);
    yBefore = getTokenAmount(svm, market.lpTokenY);
    const { instructions: claimAll } = await client.position.claimFee({
      ...lpAccounts(market, pool, opened.nftMint),
      bitmap: full.bitmap,
      tickRanges: [RANGE_A, RANGE_B],
    });
    await sendTransaction(svm, claimAll, market.lpOwner);
    expect(getTokenAmount(svm, market.lpTokenX) - xBefore).toBe(full.feeX);
    expect(getTokenAmount(svm, market.lpTokenY) - yBefore).toBe(full.feeY);
  });

  it("reads the pool and the position array in one request", async () => {
    const plain = await initializeStaticPool(svm, client, market);
    const mining = await initializeStaticPool(svm, client, market, {
      configArgs: {
        ...defaultStaticConfigArgs(),
        extensions: encodePoolExtensions([PoolExtension.LiquidityMining]),
      },
    });

    for (const { pool, withReward } of [
      { pool: plain, withReward: false },
      { pool: mining, withReward: true },
    ]) {
      const opened = await openFundedPosition(svm, client, market, pool, [
        RANGE_A,
      ]);
      requests.length = 0;
      const { pool: poolState, ...position } =
        await client.state.fetchPoolAndPositionArray(pool, opened.position);
      expect(requests.map(({ method }) => method)).toEqual([
        "getMultipleAccounts",
      ]);

      expect(poolState).toEqual(await client.state.fetchPool(pool));
      expect(position).toEqual(
        await client.state.fetchPositionArrayWithPositions(opened.position, {
          withReward,
        }),
      );
      expect("rewards" in position.positions[0]).toBe(withReward);
    }
  });

  it("rejects a position array of another pool", async () => {
    const first = await initializeStaticPool(svm, client, market);
    const second = await initializeStaticPool(svm, client, market);
    const opened = await openFundedPosition(svm, client, market, first, [
      RANGE_A,
    ]);

    await expect(
      client.state.fetchPoolAndPositionArray(second, opened.position),
    ).rejects.toThrow(/does not belong to pool/);
    await expect(
      client.position.getClaimableFees({
        pool: second,
        nftMint: opened.nftMint,
      }),
    ).rejects.toThrow(/does not belong to pool/);
  });

  it("claims and redeposits fees into one slot", async () => {
    const pool = await initializeStaticPool(svm, client, market);
    const opened = await openFundedPosition(svm, client, market, pool, [
      RANGE_A,
      RANGE_B,
    ]);
    await accrueFees(svm, client, market, pool);

    const poolState = await client.state.fetchPool(pool);
    const before = await client.state.decodePositions(opened.position);
    const xBefore = getTokenAmount(svm, market.lpTokenX);
    const yBefore = getTokenAmount(svm, market.lpTokenY);

    const { instructions, claimable, parameters } =
      await client.position.compoundFees({
        ...lpAccounts(market, pool, opened.nftMint),
        index: 0,
      });
    expect(instructions).toHaveLength(3);
    expect(parameters.expectedLayoutVersion).toBe(claimable.layoutVersion);
    expect(parameters.maxAmountX).toBe(claimable.feeX);
    expect(parameters.maxAmountY).toBe(claimable.feeY);
    await sendTransaction(svm, instructions, market.lpOwner);

    const liquidity = getLiquidityFromAmounts({
      maxTokenX: claimable.feeX,
      maxTokenY: claimable.feeY,
      tickLowerId: RANGE_A.tickLowerId,
      tickUpperId: RANGE_A.tickUpperId,
      tickCurrentId: poolState.tickCurrentId,
      currentSqrtPrice: poolState.sqrtPrice,
    });
    const deposited = getAmountsFromLiquidity({
      liquidity,
      tickLowerId: RANGE_A.tickLowerId,
      tickUpperId: RANGE_A.tickUpperId,
      tickCurrentId: poolState.tickCurrentId,
      currentSqrtPrice: poolState.sqrtPrice,
    });

    const after = await client.state.decodePositions(opened.position);
    expect(
      positionTotalLiquidity(after[0]) - positionTotalLiquidity(before[0]),
    ).toBe(liquidity);
    expect(positionTotalLiquidity(after[1])).toBe(
      positionTotalLiquidity(before[1]),
    );
    for (const slot of after) {
      expect(slot.feePendingX).toBe(0n);
      expect(slot.feePendingY).toBe(0n);
    }
    expect(getTokenAmount(svm, market.lpTokenX) - xBefore).toBe(
      claimable.feeX - deposited.amountX,
    );
    expect(getTokenAmount(svm, market.lpTokenY) - yBefore).toBe(
      claimable.feeY - deposited.amountY,
    );
  });

  it("reads each mint once", async () => {
    const pool = await initializeStaticPool(svm, client, market);
    const opened = await openFundedPosition(svm, client, market, pool, [
      RANGE_A,
      RANGE_B,
    ]);
    await accrueFees(svm, client, market, pool);

    requests.length = 0;
    await client.position.compoundFees({
      ...lpAccounts(market, pool, opened.nftMint),
      index: 0,
    });
    const reads = requests
      .filter(({ method }) => method === "getAccountInfo")
      .flatMap(({ addresses }) => addresses);

    for (const mint of [market.tokenXMint, market.tokenYMint]) {
      expect(reads.filter((address) => address === mint)).toHaveLength(1);
    }
  });

  it("lets a delegate compound once the owner approves both token accounts", async () => {
    const pool = await initializeStaticPool(svm, client, market);
    const opened = await openFundedPosition(svm, client, market, pool, [
      RANGE_A,
    ]);
    await accrueFees(svm, client, market, pool);
    const delegate = await createAndFundWallet(svm);
    const { instructions: permissionInstructions } =
      await client.position.updatePositionDelegatePermission({
        nftMint: opened.nftMint,
        owner: market.lpOwner,
        permission: positionDelegatePermissionMask([
          PositionDelegatePermission.ClaimFee,
          PositionDelegatePermission.AddLiquidity,
        ]),
      });
    await sendTransaction(svm, permissionInstructions, market.lpOwner);
    await approveNftDelegate(svm, {
      nftAccount: await findNftAccount(opened.nftMint, market.lpOwner.address),
      owner: market.lpOwner,
      delegate: delegate.address,
    });
    const compound = {
      ...lpAccounts(market, pool, opened.nftMint),
      signer: delegate,
      index: 0,
    };

    // The claim pays the owner's accounts and the deposit spends them with the
    // delegate as transfer authority.
    const { instructions: unapproved } =
      await client.position.compoundFees(compound);
    await sendTransactionExpectingError(
      svm,
      unapproved,
      delegate,
      "owner does not match",
    );

    await sendTransaction(
      svm,
      [
        getApproveInstruction(
          {
            source: market.lpTokenX,
            delegate: delegate.address,
            owner: market.lpOwner,
            amount: U64_MAX,
          },
          { programAddress: TOKEN_PROGRAM_ADDRESS },
        ),
        getApproveInstruction(
          {
            source: market.lpTokenY,
            delegate: delegate.address,
            owner: market.lpOwner,
            amount: U64_MAX,
          },
          { programAddress: TOKEN_PROGRAM_ADDRESS },
        ),
      ],
      market.lpOwner,
    );
    const before = await client.state.decodePositions(opened.position);
    const { instructions } = await client.position.compoundFees(compound);
    await sendTransaction(svm, instructions, delegate);
    const after = await client.state.decodePositions(opened.position);
    expect(positionTotalLiquidity(after[0])).toBeGreaterThan(
      positionTotalLiquidity(before[0]),
    );
  });

  it("bounds the deposit by the pool price unless the caller lifts the bound", async () => {
    const pool = await initializeStaticPool(svm, client, market);
    const opened = await openFundedPosition(svm, client, market, pool, [
      RANGE_A,
    ]);
    await accrueFees(svm, client, market, pool);

    const compound = { ...lpAccounts(market, pool, opened.nftMint), index: 0 };
    const { sqrtPrice } = await client.state.fetchPool(pool);
    const { instructions, parameters } =
      await client.position.compoundFees(compound);
    expect(parameters.slippage).toEqual({
      sqrtPriceSlippage: {
        minSqrtPrice: (sqrtPrice * 99n) / 100n,
        maxSqrtPrice: (sqrtPrice * 101n) / 100n,
      },
      minLiquidity: null,
    });
    const unbounded = await client.position.compoundFees({
      ...compound,
      slippage: { sqrtPriceSlippage: null, minLiquidity: null },
    });

    await openFundedPosition(svm, client, market, pool, [
      { tickLowerId: -640, tickUpperId: -64 },
    ]);
    await pushPrice(svm, client, market, pool, "down", CLEAR_RANGE_A);
    expect((await client.state.fetchPool(pool)).sqrtPrice).toBeLessThan(
      (sqrtPrice * 99n) / 100n,
    );
    await sendTransactionExpectingError(
      svm,
      instructions,
      market.lpOwner,
      "ExceededSlippage",
    );
    await sendTransaction(svm, unbounded.instructions, market.lpOwner);
  });

  it("does not deposit from the wallet when the fees are already claimed", async () => {
    const pool = await initializeStaticPool(svm, client, market);
    const opened = await openFundedPosition(svm, client, market, pool, [
      RANGE_A,
    ]);
    await accrueFees(svm, client, market, pool);

    const accounts = lpAccounts(market, pool, opened.nftMint);
    const { instructions, claimable } = await client.position.compoundFees({
      ...accounts,
      index: 0,
    });
    const withoutMinimums = await client.position.compoundFees({
      ...accounts,
      index: 0,
      minAmountX: 0n,
      minAmountY: 0n,
    });
    const { instructions: claim } = await client.position.claimFee({
      ...accounts,
      bitmap: claimable.bitmap,
      tickRanges: claimable.tickRanges,
    });
    await sendTransaction(svm, claim, market.lpOwner);

    await sendTransactionExpectingError(
      svm,
      instructions,
      market.lpOwner,
      "ExceededSlippage",
    );
    await sendTransaction(svm, withoutMinimums.instructions, market.lpOwner);
  });

  it("redeposits one side into a different slot above the price", async () => {
    const pool = await initializeStaticPool(svm, client, market);
    const opened = await openFundedPosition(
      svm,
      client,
      market,
      pool,
      [RANGE_A, RANGE_ABOVE],
      { fundedIndexes: [0] },
    );
    await accrueFees(svm, client, market, pool);

    const poolState = await client.state.fetchPool(pool);
    expect(poolState.tickCurrentId).toBeLessThan(RANGE_ABOVE.tickLowerId);
    const before = await client.state.decodePositions(opened.position);
    const xBefore = getTokenAmount(svm, market.lpTokenX);
    const yBefore = getTokenAmount(svm, market.lpTokenY);

    const { instructions, claimable, parameters } =
      await client.position.compoundFees({
        ...lpAccounts(market, pool, opened.nftMint),
        index: 1,
        maxAmountY: null,
        slippage: {
          sqrtPriceSlippage: {
            minSqrtPrice: poolState.sqrtPrice,
            maxSqrtPrice: poolState.sqrtPrice,
          },
          minLiquidity: 1n,
        },
      });
    expect(parameters.maxAmountY).toBeNull();
    expect(claimable.feeY).toBeGreaterThan(0n);
    // Slot 1 holds no liquidity yet, so the refresh leg reads none of its ticks.
    expect(claimable.tickRanges).toEqual([RANGE_A]);
    const refreshAccounts = instructions[0].accounts?.map(
      (account) => account.address,
    );
    expect(refreshAccounts).not.toContain(await deriveTickArray(pool, 1));
    await sendTransaction(svm, instructions, market.lpOwner);

    const liquidity = getLiquidityFromAmounts({
      maxTokenX: claimable.feeX,
      maxTokenY: 0n,
      tickLowerId: RANGE_ABOVE.tickLowerId,
      tickUpperId: RANGE_ABOVE.tickUpperId,
      tickCurrentId: poolState.tickCurrentId,
      currentSqrtPrice: poolState.sqrtPrice,
    });
    const deposited = getAmountsFromLiquidity({
      liquidity,
      tickLowerId: RANGE_ABOVE.tickLowerId,
      tickUpperId: RANGE_ABOVE.tickUpperId,
      tickCurrentId: poolState.tickCurrentId,
      currentSqrtPrice: poolState.sqrtPrice,
    });
    const after = await client.state.decodePositions(opened.position);
    expect(positionTotalLiquidity(after[0])).toBe(
      positionTotalLiquidity(before[0]),
    );
    expect(positionTotalLiquidity(after[1])).toBe(liquidity);
    expect(deposited.amountY).toBe(0n);
    expect(getTokenAmount(svm, market.lpTokenX) - xBefore).toBe(
      claimable.feeX - deposited.amountX,
    );
    expect(getTokenAmount(svm, market.lpTokenY) - yBefore).toBe(claimable.feeY);
  });

  it("rejects an empty claim and a slot outside the position", async () => {
    const pool = await initializeStaticPool(svm, client, market);
    const opened = await openFundedPosition(svm, client, market, pool, [
      RANGE_A,
    ]);

    await expect(
      client.position.compoundFees({
        ...lpAccounts(market, pool, opened.nftMint),
        index: 0,
      }),
    ).rejects.toMatchObject({ code: PoolErrorCode.AmountIsZero });

    await accrueFees(svm, client, market, pool);
    await expect(
      client.position.compoundFees({
        ...lpAccounts(market, pool, opened.nftMint),
        index: 1,
      }),
    ).rejects.toMatchObject({ code: PoolErrorCode.InvalidParameters });
    await expect(
      client.position.getClaimableFees({
        pool,
        nftMint: opened.nftMint,
        bitmap: liquidityBitmap([1]),
      }),
    ).rejects.toMatchObject({ code: PoolErrorCode.InvalidParameters });
  });

  it("guards the deposit with the position layout version", async () => {
    const pool = await initializeStaticPool(svm, client, market);
    const opened = await openFundedPosition(svm, client, market, pool, [
      RANGE_A,
    ]);
    await accrueFees(svm, client, market, pool);

    const preview = await client.position.getClaimableFees({
      pool,
      nftMint: opened.nftMint,
    });
    const { instructions } = await client.position.compoundFees({
      ...lpAccounts(market, pool, opened.nftMint),
      index: 0,
      expectedLayoutVersion: preview.layoutVersion + 1,
    });
    await sendTransactionExpectingError(
      svm,
      instructions,
      market.lpOwner,
      "InvalidLayoutVersion",
    );
  });

  it("redeposits only token Y once the price is above the slot", async () => {
    const pool = await initializeStaticPool(svm, client, market);
    await openFundedPosition(svm, client, market, pool, [RANGE_HIGH]);
    const opened = await openFundedPosition(svm, client, market, pool, [
      RANGE_A,
    ]);
    await accrueFees(svm, client, market, pool);
    await pushPrice(svm, client, market, pool, "up", CLEAR_RANGE_A);

    const poolState = await client.state.fetchPool(pool);
    expect(poolState.tickCurrentId).toBeGreaterThanOrEqual(RANGE_A.tickUpperId);
    const before = await client.state.decodePositions(opened.position);
    const xBefore = getTokenAmount(svm, market.lpTokenX);
    const yBefore = getTokenAmount(svm, market.lpTokenY);
    const { instructions, claimable } = await client.position.compoundFees({
      ...lpAccounts(market, pool, opened.nftMint),
      index: 0,
    });
    expect(claimable.feeX).toBeGreaterThan(0n);
    expect(claimable.feeY).toBeGreaterThan(0n);
    await sendTransaction(svm, instructions, market.lpOwner);

    const liquidity = getLiquidityFromAmounts({
      maxTokenX: claimable.feeX,
      maxTokenY: claimable.feeY,
      tickLowerId: RANGE_A.tickLowerId,
      tickUpperId: RANGE_A.tickUpperId,
      tickCurrentId: poolState.tickCurrentId,
      currentSqrtPrice: poolState.sqrtPrice,
    });
    const deposited = getAmountsFromLiquidity({
      liquidity,
      tickLowerId: RANGE_A.tickLowerId,
      tickUpperId: RANGE_A.tickUpperId,
      tickCurrentId: poolState.tickCurrentId,
      currentSqrtPrice: poolState.sqrtPrice,
    });
    const after = await client.state.decodePositions(opened.position);
    expect(deposited.amountX).toBe(0n);
    expect(deposited.amountY).toBeGreaterThan(0n);
    expect(
      positionTotalLiquidity(after[0]) - positionTotalLiquidity(before[0]),
    ).toBe(liquidity);
    expect(getTokenAmount(svm, market.lpTokenX) - xBefore).toBe(claimable.feeX);
    expect(getTokenAmount(svm, market.lpTokenY) - yBefore).toBe(
      claimable.feeY - deposited.amountY,
    );
  });

  it("redeposits only token X once the price is below the slot", async () => {
    const pool = await initializeStaticPool(svm, client, market);
    const opened = await openFundedPosition(svm, client, market, pool, [
      RANGE_A,
      RANGE_LOW,
    ]);
    await accrueFees(svm, client, market, pool);
    await pushPrice(svm, client, market, pool, "down", CLEAR_RANGE_A);

    const poolState = await client.state.fetchPool(pool);
    expect(poolState.tickCurrentId).toBeLessThan(RANGE_A.tickLowerId);
    const before = await client.state.decodePositions(opened.position);
    const xBefore = getTokenAmount(svm, market.lpTokenX);
    const yBefore = getTokenAmount(svm, market.lpTokenY);
    const { instructions, claimable } = await client.position.compoundFees({
      ...lpAccounts(market, pool, opened.nftMint),
      index: 0,
    });
    expect(claimable.feeX).toBeGreaterThan(0n);
    expect(claimable.feeY).toBeGreaterThan(0n);
    await sendTransaction(svm, instructions, market.lpOwner);

    const liquidity = getLiquidityFromAmounts({
      maxTokenX: claimable.feeX,
      maxTokenY: claimable.feeY,
      tickLowerId: RANGE_A.tickLowerId,
      tickUpperId: RANGE_A.tickUpperId,
      tickCurrentId: poolState.tickCurrentId,
      currentSqrtPrice: poolState.sqrtPrice,
    });
    const deposited = getAmountsFromLiquidity({
      liquidity,
      tickLowerId: RANGE_A.tickLowerId,
      tickUpperId: RANGE_A.tickUpperId,
      tickCurrentId: poolState.tickCurrentId,
      currentSqrtPrice: poolState.sqrtPrice,
    });
    const after = await client.state.decodePositions(opened.position);
    expect(deposited.amountY).toBe(0n);
    expect(deposited.amountX).toBeGreaterThan(0n);
    expect(
      positionTotalLiquidity(after[0]) - positionTotalLiquidity(before[0]),
    ).toBe(liquidity);
    expect(positionTotalLiquidity(after[1])).toBe(
      positionTotalLiquidity(before[1]),
    );
    expect(getTokenAmount(svm, market.lpTokenY) - yBefore).toBe(claimable.feeY);
    expect(getTokenAmount(svm, market.lpTokenX) - xBefore).toBe(
      claimable.feeX - deposited.amountX,
    );
  });

  it("skips token Y for a slot whose lower tick is the current price", async () => {
    const pool = await initializeStaticPool(svm, client, market);
    const poolState = await client.state.fetchPool(pool);
    expect(poolState.tickCurrentId).toBe(RANGE_AT_PRICE.tickLowerId);
    expect(poolState.sqrtPrice).toBe(
      getSqrtPriceFromTickId(RANGE_AT_PRICE.tickLowerId),
    );
    const opened = await openPosition(svm, client, {
      pool,
      owner: market.lpOwner.address,
      payer: market.payer,
      tickRanges: [RANGE_AT_PRICE],
    });
    const yBefore = getTokenAmount(svm, market.lpTokenY);
    const maxAmountX = 1_000n;

    const { instructions } = await client.position.compoundFees({
      ...lpAccounts(market, pool, opened.nftMint),
      index: 0,
      maxAmountX,
      maxAmountY: null,
    });
    await sendTransaction(svm, instructions, market.lpOwner);

    const liquidity = getLiquidityFromAmounts({
      maxTokenX: maxAmountX,
      maxTokenY: 0n,
      tickLowerId: RANGE_AT_PRICE.tickLowerId,
      tickUpperId: RANGE_AT_PRICE.tickUpperId,
      tickCurrentId: poolState.tickCurrentId,
      currentSqrtPrice: poolState.sqrtPrice,
    });
    const [slot] = await client.state.decodePositions(opened.position);
    expect(positionTotalLiquidity(slot)).toBe(liquidity);
    expect(getTokenAmount(svm, market.lpTokenY)).toBe(yBefore);
  });

  it("caps a transfer-fee redeposit at what the claim delivers", async () => {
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
    const feeMarket = { ...market, tokenXMint, lpTokenX, swapperTokenX };
    const pool = await initializeStaticPool(svm, client, feeMarket);
    const opened = await openPosition(svm, client, {
      pool,
      owner: market.lpOwner.address,
      payer: market.payer,
      tickRanges: [RANGE_A, RANGE_ABOVE],
    });
    const accounts = lpAccounts(feeMarket, pool, opened.nftMint);
    const { instructions: depositInstructions } =
      await client.position.addLiquidityImbalance({
        ...accounts,
        tickRanges: [RANGE_A],
        parameters: {
          maxAmountX: 5_000_000n,
          maxAmountY: 5_000_000n,
          slippage: { sqrtPriceSlippage: null, minLiquidity: null },
          expectedLayoutVersion: null,
          index: 0,
        },
      });
    await sendTransaction(svm, depositInstructions, market.lpOwner);
    await pushPrice(svm, client, feeMarket, pool, "down", 2_000_000n);
    await pushPrice(svm, client, feeMarket, pool, "up", 2_000_000n);

    const poolState = await client.state.fetchPool(pool);
    const xBefore = getTokenAmount(svm, lpTokenX);
    const { instructions, claimable, parameters } =
      await client.position.compoundFees({
        ...accounts,
        index: 1,
        maxAmountY: null,
      });
    const mintX = await readTransferFeeMint(client.rpc, tokenXMint);
    const epoch = BigInt(svm.getClock().epoch);
    const claimedX = calculateTransferFeeExcludedAmount(
      mintX,
      epoch,
      claimable.feeX,
    ).amount;
    expect(claimedX).toBeLessThan(claimable.feeX);
    expect(parameters.maxAmountX).toBe(claimedX);
    await sendTransaction(svm, instructions, market.lpOwner);

    // The deposit leg pays the transfer fee again on its way into the pool.
    const liquidity = getLiquidityFromAmounts({
      maxTokenX: calculateTransferFeeExcludedAmount(mintX, epoch, claimedX)
        .amount,
      maxTokenY: 0n,
      tickLowerId: RANGE_ABOVE.tickLowerId,
      tickUpperId: RANGE_ABOVE.tickUpperId,
      tickCurrentId: poolState.tickCurrentId,
      currentSqrtPrice: poolState.sqrtPrice,
    });
    const [, slot] = await client.state.decodePositions(opened.position);
    expect(positionTotalLiquidity(slot)).toBe(liquidity);
    expect(getTokenAmount(svm, lpTokenX)).toBeGreaterThanOrEqual(xBefore);
  });
});
