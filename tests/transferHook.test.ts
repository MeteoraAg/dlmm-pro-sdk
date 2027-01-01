import {
  AccountRole,
  generateKeyPairSigner,
  lamports,
  type Address,
} from "@solana/kit";
import {
  findExtraAccountMetaListPda,
  getCreateAssociatedTokenIdempotentInstruction,
  getExtraAccountMetasEncoder,
  getMintToInstruction,
  TOKEN_2022_PROGRAM_ADDRESS,
  type ExtraAccountMeta,
} from "@solana-program/token-2022";
import type { LiteSVM } from "litesvm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessRegistryOperatorPermission,
  DEFAULT_ADDRESS,
  DlmmProClient,
  encodePoolExtensions,
  getExtraAccountMetasForTransferHook,
  liquidityBitmap,
  PoolExtension,
  PositionDelegatePermission,
  positionDelegatePermissionMask,
} from "../src";
import { U64_MAX } from "../src/math";
import {
  accrueFees,
  addLiquidity,
  approveNftDelegate,
  associatedTokenAddress,
  createAccessRegistryOperator,
  createAndFundWallet,
  createDynamicConfig,
  createFundedMarket,
  createSvmRpc,
  createToken,
  createToken2022Mint,
  createTokenBadge,
  DEFAULT_TICK_RANGES,
  defaultDynamicPoolParameters,
  getTokenAmount,
  initializeStaticPool,
  initializeSVM,
  lpAccounts,
  mintSplTokenTo,
  nextConfigIndex,
  openPosition,
  removeLiquidity,
  seedPoolLiquidity,
  sendTransaction,
  SQRT_PRICE_ONE,
  warpToTime,
  type Market,
} from "./helpers";

// A builtin that accepts any instruction, so it can stand in for a hook program.
const HOOK_PROGRAM = "ComputeBudget111111111111111111111111111111" as Address;
// sha256("spl-transfer-hook-interface:execute")[..8]
const EXECUTE_DISCRIMINATOR = [105, 37, 101, 197, 75, 251, 102, 26];

/** Lists one extra account for the hook of `mint`. */
async function setExtraAccountMetaList(
  svm: LiteSVM,
  mint: Address,
  hookProgram: Address,
  config: ExtraAccountMeta["config"],
): Promise<Address> {
  const [address] = await findExtraAccountMetaListPda(
    { mint },
    { programAddress: hookProgram },
  );
  // A u32 count and one meta, after the u64 discriminator and u32 length.
  const data = new Uint8Array(
    getExtraAccountMetasEncoder().encode([
      { config, isSigner: false, isWritable: false },
    ]),
  );
  data.set(EXECUTE_DISCRIMINATOR);
  new DataView(data.buffer).setUint32(8, data.length - (8 + 4), true);
  svm.setAccount({
    address,
    data,
    executable: false,
    lamports: lamports(svm.minimumBalanceForRentExemption(BigInt(data.length))),
    programAddress: hookProgram,
    space: BigInt(data.length),
  });
  return address;
}

describe("transfer hook metas", () => {
  it("returns no metas for a mint without a hook", async () => {
    const svm = initializeSVM();
    const rpc = createSvmRpc(svm);
    const payer = await createAndFundWallet(svm);
    const metas = await getExtraAccountMetasForTransferHook(rpc, {
      mint: await createToken(svm, payer),
      source: payer.address,
      destination: payer.address,
      authority: payer.address,
    });
    expect(metas).toEqual([]);
  });

  it("resolves a hook mint's extra account metas", async () => {
    const svm = initializeSVM();
    const rpc = createSvmRpc(svm);
    const payer = await createAndFundWallet(svm);
    const hookProgram = (await generateKeyPairSigner()).address;
    const mint = await createToken2022Mint(svm, payer, [
      { type: "TransferHook", programAddress: hookProgram },
    ]);
    const extraAccount = (await generateKeyPairSigner()).address;
    const validation = await setExtraAccountMetaList(svm, mint, hookProgram, {
      __kind: "Literal",
      address: extraAccount,
    });

    const metas = await getExtraAccountMetasForTransferHook(rpc, {
      mint,
      source: payer.address,
      destination: payer.address,
      authority: payer.address,
      user: payer.address,
    });
    expect(metas.map((meta) => meta.address)).toEqual([
      extraAccount,
      hookProgram,
      validation,
    ]);
  });

  it("returns the hook program for a hook without a list of extra accounts", async () => {
    const svm = initializeSVM();
    const rpc = createSvmRpc(svm);
    const payer = await createAndFundWallet(svm);
    const hookProgram = (await generateKeyPairSigner()).address;
    const mint = await createToken2022Mint(svm, payer, [
      { type: "TransferHook", programAddress: hookProgram },
    ]);
    const [list] = await findExtraAccountMetaListPda(
      { mint },
      { programAddress: hookProgram },
    );
    const leg = {
      mint,
      source: payer.address,
      destination: payer.address,
      authority: payer.address,
    };
    const expected = [{ address: hookProgram, role: AccountRole.READONLY }];

    expect(await getExtraAccountMetasForTransferHook(rpc, leg)).toEqual(
      expected,
    );
    svm.airdrop(list, lamports(1_000_000n));
    expect(await getExtraAccountMetasForTransferHook(rpc, leg)).toEqual(
      expected,
    );
  });
});

describe("a pool of a mint with a hook that reads the owners of both token accounts", () => {
  const svm = initializeSVM();
  const client = new DlmmProClient(createSvmRpc(svm));

  let market: Market;
  let pool: Address;
  let nftMint: Address;
  let tokenBadge: Address;

  beforeAll(async () => {
    warpToTime(svm, 1n);
    market = await createFundedMarket({ svm });
    const hookMint = await createToken2022Mint(svm, market.payer, [
      { type: "TransferHook", programAddress: HOOK_PROGRAM },
    ]);
    await setExtraAccountMetaList(svm, hookMint, HOOK_PROGRAM, {
      __kind: "ProgramPda",
      seeds: [
        // The owners of the token accounts at index 0, the source, and 2, the destination.
        { __kind: "AccountData", accountIndex: 0, dataIndex: 32, length: 32 },
        { __kind: "AccountData", accountIndex: 2, dataIndex: 32, length: 32 },
      ],
    });
    const lpTokenY = await mintSplTokenTo(
      svm,
      market.payer,
      hookMint,
      market.lpOwner.address,
      TOKEN_2022_PROGRAM_ADDRESS,
    );
    market = { ...market, tokenYMint: hookMint, lpTokenY };

    await createAccessRegistryOperator(
      svm,
      market.admin,
      market.operator.address,
      [AccessRegistryOperatorPermission.CreateTokenBadge],
    );
    tokenBadge = await createTokenBadge(svm, {
      tokenMint: hookMint,
      signer: market.operator,
      payer: market.payer,
    });
    const created = await client.pool.initializePoolWithDynamicConfig({
      config: await createDynamicConfig(
        svm,
        market.operator,
        market.payer,
        nextConfigIndex(),
        market.creator.address,
      ),
      poolCreatorAuthority: market.creator,
      tokenXMint: market.tokenXMint,
      tokenYMint: hookMint,
      creator: market.creator.address,
      payer: market.payer,
      parameters: {
        ...defaultDynamicPoolParameters(SQRT_PRICE_ONE),
        extensions: encodePoolExtensions([PoolExtension.LiquidityMining]),
      },
      tokenBadgeY: tokenBadge,
    });
    await sendTransaction(svm, created.instructions, market.payer);
    pool = created.pool;
    ({ nftMint } = await seedPoolLiquidity(svm, client, market, pool));
  });

  // The LP starts each test without an account of the hook token.
  beforeEach(() => {
    svm.setAccount({
      address: market.lpTokenY,
      data: new Uint8Array(),
      executable: false,
      lamports: lamports(0n),
      programAddress: DEFAULT_ADDRESS,
      space: 0n,
    });
  });

  it("deposits only token X", async () => {
    const tickRanges = [{ tickLowerId: 64, tickUpperId: 128 }];
    const { nftMint: position } = await openPosition(svm, client, {
      pool,
      owner: market.lpOwner.address,
      payer: market.payer,
      tickRanges,
    });
    await addLiquidity(svm, client, {
      ...lpAccounts(market, pool, position),
      tickRanges,
      deposits: [{ positionIndex: 0, maxTokenX: 1_000_000n, maxTokenY: 0n }],
    });
  });

  it("deposits token Y that a delegate receives in the same transaction", async () => {
    const { lpOwner, payer, tokenXMint, tokenYMint } = market;
    const tickRanges = [{ tickLowerId: -128, tickUpperId: -64 }];
    const opened = await openPosition(svm, client, {
      pool,
      owner: lpOwner.address,
      payer,
      tickRanges,
    });
    const delegate = await createAndFundWallet(svm);
    await approveNftDelegate(svm, {
      nftAccount: opened.nftAccount,
      owner: lpOwner,
      delegate: delegate.address,
    });
    const { instructions: permissionInstructions } =
      await client.position.updatePositionDelegatePermission({
        nftMint: opened.nftMint,
        owner: lpOwner,
        permission: positionDelegatePermissionMask([
          PositionDelegatePermission.AddLiquidity,
        ]),
      });
    await sendTransaction(svm, permissionInstructions, lpOwner);

    const { instructions } = await client.position.addLiquidity({
      pool,
      nftMint: opened.nftMint,
      owner: lpOwner.address,
      signer: delegate,
      tokenXMint,
      tokenYMint,
      tickRanges,
      parameters: {
        maxAmountX: 0n,
        maxAmountY: 1_000_000n,
        expectedLayoutVersion: null,
        bitmap: liquidityBitmap([0]),
        liquidities: [1_000_000n],
      },
    });
    const token = await associatedTokenAddress(
      tokenYMint,
      delegate.address,
      TOKEN_2022_PROGRAM_ADDRESS,
    );
    await sendTransaction(
      svm,
      [
        getCreateAssociatedTokenIdempotentInstruction({
          payer: delegate,
          ata: token,
          owner: delegate.address,
          mint: tokenYMint,
          tokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
        }),
        getMintToInstruction(
          { mint: tokenYMint, token, mintAuthority: payer, amount: 1_000_000n },
          { programAddress: TOKEN_2022_PROGRAM_ADDRESS },
        ),
        ...instructions,
      ],
      delegate,
    );
    expect(getTokenAmount(svm, token)).toBeLessThan(1_000_000n);
  });

  it("removes liquidity", async () => {
    await removeLiquidity(svm, client, {
      ...lpAccounts(market, pool, nftMint),
      tickRanges: DEFAULT_TICK_RANGES,
      withdrawals: [{ positionIndex: 0, liquidity: 1_000_000_000n }],
    });
  });

  it("swaps to token Y", async () => {
    const inputAmount = 1_000_000n;
    const { tickArrays } = await client.pool.quoteExactIn({
      pool,
      inputAmount,
      swapForY: true,
    });
    const { instructions } = await client.pool.swap({
      pool,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      user: market.swapper,
      swapForY: true,
      parameters: { inputAmount, minimumOutputAmount: 1n },
      tickArrays,
    });
    await sendTransaction(svm, instructions, market.swapper);
  });

  it("compounds the fees of both tokens", async () => {
    const swapperTokenY = await mintSplTokenTo(
      svm,
      market.payer,
      market.tokenYMint,
      market.swapper.address,
      TOKEN_2022_PROGRAM_ADDRESS,
    );
    await accrueFees(svm, client, { ...market, swapperTokenY }, pool);

    const { instructions, claimable } = await client.position.compoundFees({
      ...lpAccounts(market, pool, nftMint),
      index: 0,
    });
    expect(claimable.feeX).toBeGreaterThan(0n);
    expect(claimable.feeY).toBeGreaterThan(0n);
    await sendTransaction(svm, instructions, market.lpOwner);
  });

  it.each([300, -300])(
    "syncs the price of an empty pool with the hook token as token X to tick %i",
    async (tickId) => {
      const mirrored = await initializeStaticPool(
        svm,
        client,
        {
          ...market,
          tokenXMint: market.tokenYMint,
          tokenYMint: market.tokenXMint,
        },
        { tokenBadgeX: tokenBadge },
      );
      const user = await createAndFundWallet(svm);
      const { instructions } = await client.pool.syncPoolPrice({
        pool: mirrored,
        user,
        tickId,
      });
      await sendTransaction(svm, instructions, user);
    },
  );

  it("claims the partner fee", async () => {
    const { instructions } = await client.pool.claimPartnerFee({
      pool,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      signer: market.creator,
      maxAmountX: U64_MAX,
      maxAmountY: U64_MAX,
    });
    await sendTransaction(svm, instructions, market.creator);
  });

  it("cancels a limit order", async () => {
    const orderNftMint = await generateKeyPairSigner();
    const { instructions: openInstructions } =
      await client.limitOrder.openLimitOrder({
        pool,
        nftMint: orderNftMint,
        owner: market.lpOwner,
        payer: market.payer,
        tokenMint: market.tokenXMint,
        parameters: {
          isAskSide: true,
          relativeTick: null,
          maxAmount: 1_000n,
          ticks: [{ id: 5, amount: 1_000n }],
        },
      });
    await sendTransaction(svm, openInstructions, market.payer);

    const { instructions } = await client.limitOrder.cancelLimitOrder(
      lpAccounts(market, pool, orderNftMint.address),
    );
    await sendTransaction(svm, instructions, market.lpOwner);
  });

  it("funds a reward in the transaction that creates it, claims it, and withdraws ineligible rewards", async () => {
    const {
      creator,
      payer,
      lpOwner,
      operator: authority,
      tokenYMint: rewardMint,
    } = market;
    const { instructions: initInstructions } =
      await client.reward.initializeReward({
        pool,
        rewardMint,
        rewardAuthority: authority.address,
        creator,
        payer,
        tokenBadge,
      });
    await mintSplTokenTo(
      svm,
      payer,
      rewardMint,
      payer.address,
      TOKEN_2022_PROGRAM_ADDRESS,
    );
    const endTime = 86_500n;
    const { instructions: emitInstructions } =
      await client.reward.setRewardEmission({
        pool,
        rewardMint,
        funder: payer,
        authority,
        parameters: {
          index: 0,
          openTime: 10n,
          endTime,
          emissionPerSecond: 1n << 64n,
          maxAmount: endTime,
        },
      });
    await sendTransaction(
      svm,
      [...initInstructions, ...emitInstructions],
      payer,
    );
    warpToTime(svm, endTime);

    const { instructions: claimInstructions } = await client.reward.claimReward(
      {
        pool,
        nftMint,
        owner: lpOwner.address,
        signer: lpOwner,
        rewardMint,
        rewardIndex: 0,
        bitmap: liquidityBitmap([0]),
        tickRanges: DEFAULT_TICK_RANGES,
      },
    );
    await sendTransaction(svm, claimInstructions, lpOwner);

    const { instructions: withdrawInstructions } =
      await client.reward.withdrawIneligibleRewards({
        pool,
        rewardMint,
        authority,
        rewardIndex: 0,
      });
    await sendTransaction(svm, withdrawInstructions, authority);
  });
});
