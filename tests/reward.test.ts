import { generateKeyPairSigner } from "@solana/kit";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { describe, expect, it } from "vitest";
import {
  calculateRewardAmount,
  deriveRewardVault,
  DlmmProClient,
  encodePoolExtensions,
  liquidityBitmap,
  NATIVE_MINT,
  NUM_REWARDS,
  PoolExtension,
  PoolErrorCode,
  Rounding,
} from "../src";
import { U64_MAX } from "../src/math";
import {
  createFundedMarket,
  createNativeMint,
  createSvmRpc,
  createToken,
  DEFAULT_TICK_RANGES,
  defaultStaticConfigArgs,
  getOrCreateAssociatedTokenAccount,
  getTokenAmount,
  initializeStaticPool,
  initializeSVM,
  mintSplTokenTo,
  seedPoolLiquidity,
  sendTransaction,
  warpToTime,
} from "./helpers";

describe("rewards", () => {
  const svm = initializeSVM();
  const client = new DlmmProClient(createSvmRpc(svm));

  it("initializes a reward, emits, and claims", async () => {
    warpToTime(svm, 1n);

    const market = await createFundedMarket({ svm });
    const rewardMint = await createToken(svm, market.payer);
    const funderToken = await mintSplTokenTo(
      svm,
      market.payer,
      rewardMint,
      market.creator.address,
    );
    const userReward = await getOrCreateAssociatedTokenAccount(
      svm,
      market.payer,
      rewardMint,
      market.lpOwner.address,
    );

    const pool = await initializeStaticPool(svm, client, market, {
      configArgs: {
        ...defaultStaticConfigArgs(),
        extensions: encodePoolExtensions([PoolExtension.LiquidityMining]),
      },
    });
    const seeded = await seedPoolLiquidity(svm, client, market, pool);
    const decodedPositions = await client.state.decodePositions(
      seeded.position,
    );
    expect(decodedPositions).toHaveLength(DEFAULT_TICK_RANGES.length);
    expect(decodedPositions[0]).toHaveProperty("rewards");

    const { instructions: initInstructions, rewardVault } =
      await client.reward.initializeReward({
        pool,
        rewardMint,
        rewardAuthority: market.creator.address,
        creator: market.creator,
        payer: market.payer,
      });
    await sendTransaction(svm, initInstructions, market.payer);
    expect(rewardVault).toBe(await deriveRewardVault(pool, 0));
    const { extensions } = await client.state.fetchPoolWithExtensions(pool);
    expect(extensions.rewards?.[0].mint).toBe(rewardMint);
    expect(extensions.rewards?.[0].authority).toBe(market.creator.address);

    const openTime = 10n;
    const endTime = openTime + BigInt(86_400 + 60);
    const emissionPerSecond = 1n << 64n;
    const { instructions: emitInstructions } =
      await client.reward.setRewardEmission({
        pool,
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

    const { instructions: authorityInstructions } =
      await client.reward.updateRewardAuthority({
        pool,
        creator: market.creator,
        newAuthority: market.lpOwner.address,
      });
    await sendTransaction(svm, authorityInstructions, market.creator);
    expect(
      (await client.state.fetchPoolWithExtensions(pool)).extensions.rewards?.[0]
        .authority,
    ).toBe(market.lpOwner.address);

    warpToTime(svm, 610n);
    const before = getTokenAmount(svm, userReward);
    const { liquidity } = await client.state.fetchPool(pool);
    const { instructions: claimInstructions } = await client.reward.claimReward(
      {
        pool,
        nftMint: seeded.nftMint,
        owner: market.lpOwner.address,
        signer: market.lpOwner,
        rewardMint,
        userTokenAccount: userReward,
        rewardIndex: 0,
        bitmap: liquidityBitmap([0]),
        tickRanges: DEFAULT_TICK_RANGES,
      },
    );
    await sendTransaction(svm, claimInstructions, market.lpOwner);

    const seconds = 610n - openTime;
    const rewardGrowthDelta = (seconds * emissionPerSecond) / liquidity;
    const expected = (liquidity * rewardGrowthDelta) >> 64n;
    expect(getTokenAmount(svm, userReward) - before).toBe(expected);

    // The program only accepts this once emission has fully elapsed. The pool
    // never sat at zero liquidity, so nothing is ineligible and it short-circuits
    // after validating the accounts.
    warpToTime(svm, endTime + 1n);
    const { instructions: withdrawInstructions } =
      await client.reward.withdrawIneligibleRewards({
        pool,
        rewardMint,
        receiverTokenAccount: userReward,
        authority: market.lpOwner,
        rewardIndex: 0,
      });
    const afterClaim = getTokenAmount(svm, userReward);
    await sendTransaction(svm, withdrawInstructions, market.lpOwner);
    expect(getTokenAmount(svm, userReward)).toBe(afterClaim);
  });

  it("wraps only what an emission in SOL costs when maxAmount is higher", async () => {
    createNativeMint(svm);
    const market = await createFundedMarket({ svm });
    const pool = await initializeStaticPool(svm, client, market, {
      configArgs: {
        ...defaultStaticConfigArgs(),
        extensions: encodePoolExtensions([PoolExtension.LiquidityMining]),
      },
    });
    const { instructions: initInstructions, rewardVault } =
      await client.reward.initializeReward({
        pool,
        rewardMint: NATIVE_MINT,
        rewardAuthority: market.creator.address,
        creator: market.creator,
        payer: market.payer,
      });
    await sendTransaction(svm, initInstructions, market.payer);

    const openTime = 100_000n;
    const duration = 86_400n;
    const { instructions } = await client.reward.setRewardEmission({
      pool,
      rewardMint: NATIVE_MINT,
      funder: market.creator,
      authority: market.creator,
      parameters: {
        index: 0,
        openTime,
        endTime: openTime + duration,
        emissionPerSecond: 1n << 64n,
        maxAmount: U64_MAX,
      },
    });
    await sendTransaction(svm, instructions, market.creator);
    expect(getTokenAmount(svm, rewardVault)).toBe(duration);
  });

  it("rounds the reward funding amount in the requested direction", () => {
    const emission = 1n << 63n;
    expect(calculateRewardAmount(1n, emission, Rounding.Down)).toBe(0n);
    expect(calculateRewardAmount(1n, emission, Rounding.Up)).toBe(1n);
  });

  it("rejects a reward index past NUM_REWARDS", async () => {
    const unique = async () => (await generateKeyPairSigner()).address;
    await expect(
      deriveRewardVault(await unique(), NUM_REWARDS),
    ).rejects.toMatchObject({ code: PoolErrorCode.InvalidRewardIndex });
    await expect(
      client.reward.withdrawIneligibleRewards({
        pool: await unique(),
        rewardMint: await unique(),
        receiverTokenAccount: await unique(),
        authority: await generateKeyPairSigner(),
        rewardIndex: NUM_REWARDS,
        tokenProgram: TOKEN_PROGRAM_ADDRESS,
      }),
    ).rejects.toMatchObject({ code: PoolErrorCode.InvalidRewardIndex });
  });
});
