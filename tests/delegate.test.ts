import {
  generateKeyPairSigner,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import { beforeAll, describe, expect, it } from "vitest";
import {
  DlmmProClient,
  encodePoolExtensions,
  LimitOrderDelegatePermission,
  limitOrderDelegatePermissionMask,
  liquidityBitmap,
  NATIVE_MINT,
  PoolErrorCode,
  PoolExtension,
  PositionDelegatePermission,
  positionDelegatePermissionMask,
  type TickRange,
} from "../src";
import {
  accountExists,
  accrueFees,
  approveNftDelegate,
  associatedTokenAddress,
  createAndFundWallet,
  createFundedMarket,
  createNativeMint,
  createSvmRpc,
  createToken,
  defaultStaticConfigArgs,
  getOrCreateAssociatedTokenAccount,
  getPositionTotalLiquidity,
  getTokenAmount,
  initializeStaticPool,
  initializeSVM,
  lpAccounts,
  mintSplTokenTo,
  openFundedPosition,
  openPosition,
  seedPoolLiquidity,
  sendTransaction,
  warpToTime,
  type Market,
} from "./helpers";

const RANGE: TickRange = { tickLowerId: -64, tickUpperId: 64 };
const RANGE_ABOVE: TickRange = { tickLowerId: 128, tickUpperId: 192 };

describe("delegate permission masks", () => {
  it("sets one bit per permission", () => {
    expect(
      positionDelegatePermissionMask([
        PositionDelegatePermission.AddLiquidity,
        PositionDelegatePermission.UpdatePositionRange,
      ]),
    ).toBe(0b10001);
    expect(positionDelegatePermissionMask([])).toBe(0);
    expect(
      limitOrderDelegatePermissionMask([
        LimitOrderDelegatePermission.CancelLimitOrder,
      ]),
    ).toBe(1);
  });

  it("rejects bits outside each enum", () => {
    expect(() =>
      positionDelegatePermissionMask([
        (PositionDelegatePermission.UpdatePositionRange + 1) as never,
      ]),
    ).toThrow(
      expect.objectContaining({ code: PoolErrorCode.InvalidPermission }),
    );
    expect(() =>
      limitOrderDelegatePermissionMask([
        PositionDelegatePermission.RemoveLiquidity as never,
      ]),
    ).toThrow(
      expect.objectContaining({ code: PoolErrorCode.InvalidPermission }),
    );
  });
});

describe("NFT delegates", () => {
  const svm = initializeSVM();
  const client = new DlmmProClient(createSvmRpc(svm));

  let market: Market;
  let pool: Address;
  let delegate: KeyPairSigner;

  beforeAll(async () => {
    warpToTime(svm, 1_755_000_000n);
    market = await createFundedMarket({ svm });
    delegate = await createAndFundWallet(svm);
    pool = await initializeStaticPool(svm, client, market);
  });

  async function grant(
    nftMint: Address,
    permissions: PositionDelegatePermission[],
  ) {
    const { instructions } =
      await client.position.updatePositionDelegatePermission({
        nftMint,
        owner: market.lpOwner,
        permission: positionDelegatePermissionMask(permissions),
      });
    await sendTransaction(svm, instructions, market.lpOwner);
  }

  function delegateAccounts(poolAddress: Address, nftMint: Address) {
    return {
      ...lpAccounts(market, poolAddress, nftMint),
      signer: delegate,
    };
  }

  it("removes liquidity to the owner's token accounts", async () => {
    const opened = await openFundedPosition(svm, client, market, pool, [RANGE]);
    await approveNftDelegate(svm, {
      nftAccount: opened.nftAccount,
      owner: market.lpOwner,
      delegate: delegate.address,
    });
    await grant(opened.nftMint, [PositionDelegatePermission.RemoveLiquidity]);
    const [position] = await client.state.decodePositions(opened.position);

    const xBefore = getTokenAmount(svm, market.lpTokenX);
    const yBefore = getTokenAmount(svm, market.lpTokenY);
    const { instructions } = await client.position.removeLiquidity({
      ...delegateAccounts(pool, opened.nftMint),
      tickRanges: [RANGE],
      parameters: {
        minAmountX: 0n,
        minAmountY: 0n,
        expectedLayoutVersion: null,
        bitmap: liquidityBitmap([0]),
        liquidities: [position.unlockedLiquidity],
      },
    });
    await sendTransaction(svm, instructions, delegate);

    expect(getTokenAmount(svm, market.lpTokenX)).toBeGreaterThan(xBefore);
    expect(getTokenAmount(svm, market.lpTokenY)).toBeGreaterThan(yBefore);
    expect(await getPositionTotalLiquidity(client, opened.nftMint)).toBe(0n);
  });

  it("claims fees to the owner's token accounts", async () => {
    const opened = await openFundedPosition(svm, client, market, pool, [RANGE]);
    await accrueFees(svm, client, market, pool);
    await approveNftDelegate(svm, {
      nftAccount: opened.nftAccount,
      owner: market.lpOwner,
      delegate: delegate.address,
    });
    await grant(opened.nftMint, [PositionDelegatePermission.ClaimFee]);

    const claimable = await client.position.getClaimableFees({
      pool,
      nftMint: opened.nftMint,
    });
    expect(claimable.feeX).toBeGreaterThan(0n);
    expect(claimable.feeY).toBeGreaterThan(0n);
    const xBefore = getTokenAmount(svm, market.lpTokenX);
    const yBefore = getTokenAmount(svm, market.lpTokenY);
    const { instructions } = await client.position.claimFee({
      ...delegateAccounts(pool, opened.nftMint),
      bitmap: liquidityBitmap([0]),
      tickRanges: [RANGE],
    });
    await sendTransaction(svm, instructions, delegate);

    expect(getTokenAmount(svm, market.lpTokenX) - xBefore).toBe(claimable.feeX);
    expect(getTokenAmount(svm, market.lpTokenY) - yBefore).toBe(claimable.feeY);
  });

  it("leaves the owner's SOL wrapped when it claims fees", async () => {
    createNativeMint(svm);
    const solPool = await initializeStaticPool(svm, client, {
      ...market,
      tokenYMint: NATIVE_MINT,
    });
    const opened = await openPosition(svm, client, {
      pool: solPool,
      owner: market.lpOwner.address,
      payer: market.payer,
      tickRanges: [RANGE],
    });
    await approveNftDelegate(svm, {
      nftAccount: opened.nftAccount,
      owner: market.lpOwner,
      delegate: delegate.address,
    });
    await grant(opened.nftMint, [PositionDelegatePermission.ClaimFee]);

    const wrappedSol = await associatedTokenAddress(
      NATIVE_MINT,
      market.lpOwner.address,
    );
    const { instructions } = await client.position.claimFee({
      ...delegateAccounts(solPool, opened.nftMint),
      tokenYMint: NATIVE_MINT,
      userTokenY: wrappedSol,
      bitmap: liquidityBitmap([0]),
      tickRanges: [RANGE],
    });
    await sendTransaction(svm, instructions, delegate);
    expect(accountExists(svm, wrappedSol)).toBe(true);
  });

  it("cancels a limit order to the owner's token accounts", async () => {
    const orderPool = await initializeStaticPool(svm, client, market);
    await seedPoolLiquidity(svm, client, market, orderPool);
    const tickId = 2;
    const orderAmount = 100_000n;
    const nftMintSigner = await generateKeyPairSigner();
    const opened = await client.limitOrder.openLimitOrder({
      pool: orderPool,
      nftMint: nftMintSigner,
      owner: market.lpOwner,
      payer: market.payer,
      tokenMint: market.tokenXMint,
      userToken: market.lpTokenX,
      parameters: {
        isAskSide: true,
        maxAmount: orderAmount,
        relativeTick: null,
        ticks: [{ id: tickId, amount: orderAmount }],
      },
    });
    await sendTransaction(svm, opened.instructions, market.payer);

    await approveNftDelegate(svm, {
      nftAccount: opened.nftAccount,
      owner: market.lpOwner,
      delegate: delegate.address,
    });
    const { instructions: permissionInstructions } =
      await client.limitOrder.updateLimitOrderDelegatePermission({
        nftMint: nftMintSigner.address,
        owner: market.lpOwner,
        permission: limitOrderDelegatePermissionMask([
          LimitOrderDelegatePermission.CancelLimitOrder,
        ]),
      });
    await sendTransaction(svm, permissionInstructions, market.lpOwner);

    const xBefore = getTokenAmount(svm, market.lpTokenX);
    const { instructions } = await client.limitOrder.cancelLimitOrder({
      ...delegateAccounts(orderPool, nftMintSigner.address),
      tickIds: [tickId],
    });
    await sendTransaction(svm, instructions, delegate);
    expect(getTokenAmount(svm, market.lpTokenX) - xBefore).toBe(orderAmount);
  });

  it("claims a reward to the owner's token account", async () => {
    const rewardMint = await createToken(svm, market.payer);
    const funderToken = await mintSplTokenTo(
      svm,
      market.payer,
      rewardMint,
      market.creator.address,
    );
    const ownerReward = await getOrCreateAssociatedTokenAccount(
      svm,
      market.payer,
      rewardMint,
      market.lpOwner.address,
    );
    const rewardPool = await initializeStaticPool(svm, client, market, {
      configArgs: {
        ...defaultStaticConfigArgs(),
        extensions: encodePoolExtensions([PoolExtension.LiquidityMining]),
      },
    });
    const opened = await openFundedPosition(svm, client, market, rewardPool, [
      RANGE,
    ]);

    const { instructions: initInstructions } =
      await client.reward.initializeReward({
        pool: rewardPool,
        rewardMint,
        rewardAuthority: market.creator.address,
        creator: market.creator,
        payer: market.payer,
      });
    await sendTransaction(svm, initInstructions, market.payer);
    const now = svm.getClock().unixTimestamp;
    const openTime = now + 10n;
    const endTime = openTime + (86_400n + 60n);
    const emissionPerSecond = 1n << 64n;
    const { instructions: emitInstructions } =
      await client.reward.setRewardEmission({
        pool: rewardPool,
        rewardMint,
        funderTokenAccount: funderToken,
        funder: market.creator,
        authority: market.creator,
        parameters: {
          index: 0,
          openTime,
          endTime,
          emissionPerSecond,
          maxAmount: ((endTime - openTime) * emissionPerSecond) >> 64n,
        },
      });
    await sendTransaction(svm, emitInstructions, market.creator);
    warpToTime(svm, now + 610n);

    await approveNftDelegate(svm, {
      nftAccount: opened.nftAccount,
      owner: market.lpOwner,
      delegate: delegate.address,
    });
    await grant(opened.nftMint, [PositionDelegatePermission.ClaimReward]);
    const before = getTokenAmount(svm, ownerReward);
    const { instructions } = await client.reward.claimReward({
      pool: rewardPool,
      nftMint: opened.nftMint,
      owner: market.lpOwner.address,
      signer: delegate,
      rewardMint,
      userTokenAccount: ownerReward,
      rewardIndex: 0,
      bitmap: liquidityBitmap([0]),
      tickRanges: [RANGE],
    });
    await sendTransaction(svm, instructions, delegate);
    expect(getTokenAmount(svm, ownerReward)).toBeGreaterThan(before);
  });

  it("expands and removes ranges with the owner as rent receiver", async () => {
    const opened = await openFundedPosition(svm, client, market, pool, [RANGE]);
    await approveNftDelegate(svm, {
      nftAccount: opened.nftAccount,
      owner: market.lpOwner,
      delegate: delegate.address,
    });
    await grant(opened.nftMint, [
      PositionDelegatePermission.UpdatePositionRange,
    ]);

    const expand = await client.position.expandPosition({
      pool,
      signer: delegate,
      payer: delegate,
      nftMint: opened.nftMint,
      owner: market.lpOwner.address,
      tickRanges: [RANGE_ABOVE],
    });
    await sendTransaction(svm, expand.instructions, delegate);
    expect(await client.state.decodePositions(opened.position)).toHaveLength(2);

    const removal = {
      pool,
      signer: delegate,
      nftMint: opened.nftMint,
      owner: market.lpOwner.address,
      rentReceiver: market.lpOwner.address,
      tickRanges: [RANGE_ABOVE],
      parameters: { bitmap: liquidityBitmap([1]), expectedLayoutVersion: null },
    };
    await expect(
      client.position.removePosition({
        ...removal,
        rentReceiver: delegate.address,
      }),
    ).rejects.toMatchObject({ code: PoolErrorCode.InvalidPermission });

    const { instructions } = await client.position.removePosition(removal);
    await sendTransaction(svm, instructions, delegate);
    const remaining = await client.state.decodePositions(opened.position);
    expect(remaining).toHaveLength(1);
    expect(remaining[0].tickLowerId).toBe(RANGE.tickLowerId);
  });

  it("refreshes fees and rewards without any permission bit", async () => {
    const opened = await openFundedPosition(svm, client, market, pool, [RANGE]);
    await approveNftDelegate(svm, {
      nftAccount: opened.nftAccount,
      owner: market.lpOwner,
      delegate: delegate.address,
    });
    expect(
      (await client.state.fetchPositionArray(opened.position))
        .delegatePermission,
    ).toBe(0);
    const { instructions } = await client.position.refreshFeesAndRewards({
      pool,
      nftMint: opened.nftMint,
      owner: market.lpOwner.address,
      signer: delegate,
      bitmap: liquidityBitmap([0]),
      tickRanges: [RANGE],
    });
    await sendTransaction(svm, instructions, delegate);
  });
});
