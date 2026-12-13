import { AccountRole } from "@solana/kit";
import {
  ExtensionType,
  ExtraAccountMetaAccountDataLayout,
  ExtraAccountMetaLayout,
  getExtraAccountMetaAddress,
  NATIVE_MINT,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import BN from "bn.js";
import { beforeAll, describe, expect, it } from "vitest";
import {
  DlmmProClient as LegacyClient,
  encodePoolExtensions,
  liquidityBitmap as legacyLiquidityBitmap,
  NUM_REWARDS,
  PoolExtension,
} from "../../../src";
import { DLMM_PRO_PROGRAM_ADDRESS } from "../../../src/kit/generated";
import type { SetRewardEmissionParameters } from "../../../src/kit/generated";
import { liquidityBitmap } from "../../../src/kit/helpers/liquidity";
import type { NullableOptions } from "../../../src/kit/types";
import { RewardService } from "../../../src/kit/services/reward";
import { StateService } from "../../../src/kit/services/state";
import {
  createAndFundWallet,
  createFundedMarket,
  createNativeMint,
  createSvmConnection,
  createToken,
  createToken2022Mint,
  DEFAULT_TICK_RANGES,
  defaultStaticConfigArgs,
  initializeStaticPool,
  initializeSVM,
  mintSplTokenTo,
  seedPoolLiquidity,
  type Market,
} from "../../helpers";
import {
  createLegacySvmRpc,
  expectInstructionParity,
  takeResolved,
  toAddress,
  toBN,
  toSigner,
} from "../helpers/parity";

describe("reward instruction parity", () => {
  const svm = initializeSVM();
  const connection = createSvmConnection(svm);
  const legacy = new LegacyClient(connection);
  const rpc = createLegacySvmRpc(svm);
  const provider = { rpc, programAddress: DLMM_PRO_PROGRAM_ADDRESS };
  const kit = new RewardService({
    ...provider,
    state: new StateService(provider),
  });

  let market: Market;
  let pool: PublicKey;
  let nftMint: PublicKey;
  let rewardMints: { name: string; mint: PublicKey }[];
  let hookMetas: PublicKey[];
  let funded: PublicKey;
  const newcomer = createAndFundWallet(svm);
  const delegate = createAndFundWallet(svm);

  beforeAll(async () => {
    market = await createFundedMarket({ svm, client: legacy });
    pool = await initializeStaticPool(svm, legacy, market, {
      configArgs: {
        ...defaultStaticConfigArgs(),
        extensions: encodePoolExtensions([PoolExtension.LiquidityMining]),
      },
    });
    ({ nftMint } = await seedPoolLiquidity(svm, legacy, market, pool));
    createNativeMint(svm);

    const hookProgram = PublicKey.unique();
    const hookMint = createToken2022Mint(svm, market.payer, [
      { type: ExtensionType.TransferHook, programId: hookProgram },
    ]);
    const extraAccount = PublicKey.unique();
    const validation = getExtraAccountMetaAddress(hookMint, hookProgram);
    const length = 4 + ExtraAccountMetaLayout.span;
    const data = Buffer.alloc(8 + 4 + length);
    ExtraAccountMetaAccountDataLayout.encode(
      {
        instructionDiscriminator: 0n,
        length,
        extraAccountsList: {
          count: 1,
          extraAccounts: [
            {
              discriminator: 0,
              addressConfig: extraAccount.toBuffer(),
              isSigner: false,
              isWritable: false,
            },
          ],
        },
      },
      data,
    );
    svm.setAccount(validation, {
      lamports: Number(svm.minimumBalanceForRentExemption(BigInt(data.length))),
      data,
      owner: hookProgram,
      executable: false,
    });
    hookMetas = [extraAccount, hookProgram, validation];

    const plain = createToken(svm, market.payer);
    funded = mintSplTokenTo(svm, market.payer, plain, market.creator.publicKey);
    mintSplTokenTo(svm, market.payer, plain, market.lpOwner.publicKey);
    rewardMints = [
      { name: "spl", mint: plain },
      {
        name: "transfer fee",
        mint: createToken2022Mint(svm, market.payer, [
          {
            type: ExtensionType.TransferFeeConfig,
            transferFeeBasisPoints: 100,
            maximumFee: 1_000_000n,
          },
        ]),
      },
      { name: "transfer hook", mint: hookMint },
      { name: "native", mint: NATIVE_MINT },
    ];
  });

  const kitMetas = (metas: PublicKey[]) =>
    metas.map((meta) => ({
      pubkey: meta,
      isSigner: false,
      isWritable: false,
    }));

  const kitHookMetas = (metas: PublicKey[]) =>
    metas.map((meta) => ({
      address: toAddress(meta),
      role: AccountRole.READONLY,
    }));

  it("initializeReward", async () => {
    const badge = Keypair.generate().publicKey;
    for (const { mint } of rewardMints) {
      for (const tokenBadge of [undefined, null, badge]) {
        for (const payer of [
          market.payer.publicKey,
          market.creator.publicKey,
        ]) {
          await expectInstructionParity(
            () =>
              legacy.reward.initializeReward({
                pool,
                rewardMint: mint,
                rewardAuthority: market.lpOwner.publicKey,
                creator: market.creator.publicKey,
                payer,
                tokenBadge,
              }),
            () =>
              kit.initializeReward({
                pool: toAddress(pool),
                rewardMint: toAddress(mint),
                rewardAuthority: toAddress(market.lpOwner.publicKey),
                creator: toSigner(market.creator.publicKey),
                payer: toSigner(payer),
                tokenBadge: tokenBadge && toAddress(tokenBadge),
              }),
          );
        }
      }
    }
    for (const rewardMint of [rewardMints[0].mint, PublicKey.unique()]) {
      await expectInstructionParity(
        () =>
          legacy.reward.initializeReward({
            pool,
            rewardMint,
            rewardAuthority: market.creator.publicKey,
            creator: market.creator.publicKey,
            payer: market.creator.publicKey,
            tokenProgram: TOKEN_PROGRAM_ID,
          }),
        () =>
          kit.initializeReward({
            pool: toAddress(pool),
            rewardMint: toAddress(rewardMint),
            rewardAuthority: toAddress(market.creator.publicKey),
            creator: toSigner(market.creator.publicKey),
            payer: toSigner(market.creator.publicKey),
            tokenProgram: toAddress(TOKEN_PROGRAM_ID),
          }),
      );
    }
    const unknown = PublicKey.unique();
    await expectInstructionParity(
      () =>
        legacy.reward.initializeReward({
          pool,
          rewardMint: unknown,
          rewardAuthority: market.creator.publicKey,
          creator: market.creator.publicKey,
          payer: market.creator.publicKey,
        }),
      () =>
        kit.initializeReward({
          pool: toAddress(pool),
          rewardMint: toAddress(unknown),
          rewardAuthority: toAddress(market.creator.publicKey),
          creator: toSigner(market.creator.publicKey),
          payer: toSigner(market.creator.publicKey),
        }),
    );
    expect(takeResolved()).toBe(26);
  });

  it("updateRewardAuthority", async () => {
    const unknownTarget = PublicKey.unique();
    for (const target of [pool, unknownTarget]) {
      for (const newAuthority of [
        market.lpOwner.publicKey,
        market.creator.publicKey,
        PublicKey.default,
      ]) {
        await expectInstructionParity(
          () =>
            legacy.reward.updateRewardAuthority({
              pool: target,
              creator: market.creator.publicKey,
              newAuthority,
            }),
          () =>
            kit.updateRewardAuthority({
              pool: toAddress(target),
              creator: toSigner(market.creator.publicKey),
              newAuthority: toAddress(newAuthority),
            }),
        );
      }
    }
    expect(takeResolved()).toBe(6);
  });

  it("setRewardEmission", async () => {
    const explicitAccount = Keypair.generate().publicKey;
    const parameters = (
      overrides: Partial<NullableOptions<SetRewardEmissionParameters>>,
    ) => ({
      index: 0,
      openTime: 10n as bigint | null,
      endTime: 86_500n,
      emissionPerSecond: 1n << 64n,
      maxAmount: 86_490n,
      ...overrides,
    });
    const cases: Partial<NullableOptions<SetRewardEmissionParameters>>[] = [
      {},
      { openTime: null },
      { index: 1 },
      { maxAmount: 0n },
      { endTime: 1n << 64n },
      { openTime: 1n << 64n },
      { emissionPerSecond: 1n << 128n },
      { maxAmount: 1n << 64n },
      { index: NUM_REWARDS },
    ];
    for (const { mint } of rewardMints) {
      for (const funder of [market.creator.publicKey, newcomer.publicKey]) {
        for (const funderTokenAccount of [undefined, explicitAccount]) {
          for (const overrides of cases) {
            const values = parameters(overrides);
            await expectInstructionParity(
              () =>
                legacy.reward.setRewardEmission({
                  pool,
                  rewardMint: mint,
                  funderTokenAccount,
                  funder,
                  authority: market.lpOwner.publicKey,
                  parameters: {
                    ...values,
                    openTime:
                      values.openTime === null ? null : toBN(values.openTime),
                    endTime: toBN(values.endTime),
                    emissionPerSecond: toBN(values.emissionPerSecond),
                    maxAmount: toBN(values.maxAmount),
                  },
                }),
              () =>
                kit.setRewardEmission({
                  pool: toAddress(pool),
                  rewardMint: toAddress(mint),
                  funderTokenAccount:
                    funderTokenAccount && toAddress(funderTokenAccount),
                  funder: toSigner(funder),
                  authority: toSigner(market.lpOwner.publicKey),
                  parameters: values,
                }),
            );
          }
        }
      }
    }
    await expectInstructionParity(
      () =>
        legacy.reward.setRewardEmission({
          pool,
          rewardMint: rewardMints[0].mint,
          funderTokenAccount: funded,
          funder: market.creator.publicKey,
          authority: market.creator.publicKey,
          parameters: {
            index: 0,
            openTime: null,
            endTime: new BN(100),
            emissionPerSecond: new BN(1),
            maxAmount: new BN(100),
          },
        }),
      () =>
        kit.setRewardEmission({
          pool: toAddress(pool),
          rewardMint: toAddress(rewardMints[0].mint),
          funderTokenAccount: toAddress(funded),
          funder: toSigner(market.creator.publicKey),
          authority: toSigner(market.creator.publicKey),
          parameters: parameters({
            openTime: null,
            endTime: 100n,
            emissionPerSecond: 1n,
            maxAmount: 100n,
          }),
        }),
    );
    for (const metas of [[], hookMetas]) {
      await expectInstructionParity(
        () =>
          legacy.reward.setRewardEmission({
            pool,
            rewardMint: rewardMints[2].mint,
            funder: market.creator.publicKey,
            authority: market.creator.publicKey,
            parameters: {
              index: 0,
              openTime: null,
              endTime: new BN(100),
              emissionPerSecond: new BN(1),
              maxAmount: new BN(100),
            },
            transferHookReward: kitMetas(metas),
          }),
        () =>
          kit.setRewardEmission({
            pool: toAddress(pool),
            rewardMint: toAddress(rewardMints[2].mint),
            funder: toSigner(market.creator.publicKey),
            authority: toSigner(market.creator.publicKey),
            parameters: parameters({
              openTime: null,
              endTime: 100n,
              emissionPerSecond: 1n,
              maxAmount: 100n,
            }),
            transferHookReward: kitHookMetas(metas),
          }),
      );
    }
    expect(takeResolved()).toBe(67);
  });

  it("claimReward", async () => {
    const explicitAccount = Keypair.generate().publicKey;
    const nftAccount = Keypair.generate().publicKey;
    const owner = market.lpOwner.publicKey;
    const bitmaps = [[0], [0, 1], []];
    for (const { mint } of rewardMints) {
      for (const signer of [owner, delegate.publicKey]) {
        for (const userTokenAccount of [undefined, explicitAccount]) {
          for (const indexes of bitmaps) {
            await expectInstructionParity(
              () =>
                legacy.reward.claimReward({
                  pool,
                  nftMint,
                  owner,
                  signer,
                  rewardMint: mint,
                  userTokenAccount,
                  rewardIndex: 0,
                  bitmap: legacyLiquidityBitmap(indexes),
                  tickRanges: DEFAULT_TICK_RANGES,
                }),
              () =>
                kit.claimReward({
                  pool: toAddress(pool),
                  nftMint: toAddress(nftMint),
                  owner: toAddress(owner),
                  signer: toSigner(signer),
                  rewardMint: toAddress(mint),
                  userTokenAccount:
                    userTokenAccount && toAddress(userTokenAccount),
                  rewardIndex: 0,
                  bitmap: liquidityBitmap(indexes),
                  tickRanges: DEFAULT_TICK_RANGES,
                }),
            );
          }
        }
      }
    }
    const request = {
      pool,
      nftMint,
      owner,
      signer: owner,
      rewardMint: rewardMints[0].mint,
      rewardIndex: 0,
      bitmap: legacyLiquidityBitmap([0]),
      tickRanges: DEFAULT_TICK_RANGES,
    };
    const kitRequest = {
      pool: toAddress(pool),
      nftMint: toAddress(nftMint),
      owner: toAddress(owner),
      signer: toSigner(owner),
      rewardMint: toAddress(rewardMints[0].mint),
      rewardIndex: 0,
      bitmap: liquidityBitmap([0]),
      tickRanges: DEFAULT_TICK_RANGES,
    };
    for (const rewardIndex of [1, 2, NUM_REWARDS]) {
      await expectInstructionParity(
        () => legacy.reward.claimReward({ ...request, rewardIndex }),
        () => kit.claimReward({ ...kitRequest, rewardIndex }),
      );
    }
    for (const minAmount of [0n, 5n, (1n << 64n) - 1n, 1n << 64n]) {
      await expectInstructionParity(
        () =>
          legacy.reward.claimReward({ ...request, minAmount: toBN(minAmount) }),
        () => kit.claimReward({ ...kitRequest, minAmount }),
      );
    }
    await expectInstructionParity(
      () =>
        legacy.reward.claimReward({
          ...request,
          nftAccount,
          tokenProgram: TOKEN_PROGRAM_ID,
        }),
      () =>
        kit.claimReward({
          ...kitRequest,
          nftAccount: toAddress(nftAccount),
          tokenProgram: toAddress(TOKEN_PROGRAM_ID),
        }),
    );
    await expectInstructionParity(
      () =>
        legacy.reward.claimReward({
          ...request,
          rewardMint: rewardMints[2].mint,
          transferHookReward: kitMetas(hookMetas),
        }),
      () =>
        kit.claimReward({
          ...kitRequest,
          rewardMint: toAddress(rewardMints[2].mint),
          transferHookReward: kitHookMetas(hookMetas),
        }),
    );
    const unknownPool = PublicKey.unique();
    await expectInstructionParity(
      () => legacy.reward.claimReward({ ...request, pool: unknownPool }),
      () => kit.claimReward({ ...kitRequest, pool: toAddress(unknownPool) }),
    );
    await expectInstructionParity(
      () =>
        legacy.reward.claimReward({
          ...request,
          bitmap: new BN(1).shln(64),
        }),
      () => kit.claimReward({ ...kitRequest, bitmap: 1n << 64n }),
    );
    expect(takeResolved()).toBe(38);
  });

  it("withdrawIneligibleRewards", async () => {
    const explicitAccount = Keypair.generate().publicKey;
    const authority = market.lpOwner.publicKey;
    for (const { mint } of rewardMints) {
      for (const signer of [authority, newcomer.publicKey]) {
        for (const receiverTokenAccount of [undefined, explicitAccount]) {
          for (const minAmount of [undefined, 7n, 1n << 64n]) {
            await expectInstructionParity(
              () =>
                legacy.reward.withdrawIneligibleRewards({
                  pool,
                  rewardMint: mint,
                  receiverTokenAccount,
                  authority: signer,
                  rewardIndex: 0,
                  minAmount:
                    minAmount === undefined ? undefined : toBN(minAmount),
                }),
              () =>
                kit.withdrawIneligibleRewards({
                  pool: toAddress(pool),
                  rewardMint: toAddress(mint),
                  receiverTokenAccount:
                    receiverTokenAccount && toAddress(receiverTokenAccount),
                  authority: toSigner(signer),
                  rewardIndex: 0,
                  minAmount,
                }),
            );
          }
        }
      }
    }
    const unknownPool = PublicKey.unique();
    for (const rewardIndex of [1, NUM_REWARDS]) {
      await expectInstructionParity(
        () =>
          legacy.reward.withdrawIneligibleRewards({
            pool: unknownPool,
            rewardMint: rewardMints[0].mint,
            authority,
            rewardIndex,
          }),
        () =>
          kit.withdrawIneligibleRewards({
            pool: toAddress(unknownPool),
            rewardMint: toAddress(rewardMints[0].mint),
            authority: toSigner(authority),
            rewardIndex,
          }),
      );
    }
    for (const metas of [[], hookMetas]) {
      await expectInstructionParity(
        () =>
          legacy.reward.withdrawIneligibleRewards({
            pool,
            rewardMint: rewardMints[2].mint,
            authority,
            rewardIndex: 0,
            tokenProgram: TOKEN_PROGRAM_ID,
            transferHookReward: kitMetas(metas),
          }),
        () =>
          kit.withdrawIneligibleRewards({
            pool: toAddress(pool),
            rewardMint: toAddress(rewardMints[2].mint),
            authority: toSigner(authority),
            rewardIndex: 0,
            tokenProgram: toAddress(TOKEN_PROGRAM_ID),
            transferHookReward: kitHookMetas(metas),
          }),
      );
    }
    expect(takeResolved()).toBe(35);
  });
});
