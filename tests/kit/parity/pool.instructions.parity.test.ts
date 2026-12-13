import { AccountRole } from "@solana/kit";
import { NATIVE_MINT } from "@solana/spl-token";
import { Keypair, type PublicKey } from "@solana/web3.js";
import BN from "bn.js";
import { beforeAll, describe, expect, it } from "vitest";
import { DlmmProClient as LegacyClient } from "../../../src";
import { encodeFixedBaseFeeData } from "../../../src/kit/base_fee";
import { MAX_TICK_ID, MIN_TICK_ID } from "../../../src/kit/constants";
import { DLMM_PRO_PROGRAM_ADDRESS } from "../../../src/kit/generated";
import { getSqrtPriceFromTickId } from "../../../src/kit/math/tick_math";
import { PoolService } from "../../../src/kit/services/pool";
import { StateService } from "../../../src/kit/services/state";
import {
  ActivationType,
  BaseFeeMode,
  CollectFeeMode,
} from "../../../src/kit/types";
import {
  createAndFundWallet,
  createDynamicConfig,
  createFundedMarket,
  createNativeMint,
  createStaticConfig,
  createSvmConnection,
  defaultDynamicPoolParameters,
  defaultStaticConfigArgs,
  initializeStaticPool,
  initializeSVM,
  mintSplTokenTo,
  nextConfigIndex,
  seedCrossArrayLiquidity,
  SQRT_PRICE_ONE,
  type Market,
} from "../../helpers";
import {
  createLegacySvmRpc,
  expectAsyncParity,
  expectInstructionParity,
  takeResolved,
  toAddress,
  toBN,
  toSigner,
} from "../helpers/parity";

describe("pool instruction parity", () => {
  const svm = initializeSVM();
  const connection = createSvmConnection(svm);
  const legacy = new LegacyClient(connection);
  const rpc = createLegacySvmRpc(svm);
  const provider = { rpc, programAddress: DLMM_PRO_PROGRAM_ADDRESS };
  const kit = {
    pool: new PoolService({ ...provider, state: new StateService(provider) }),
  };

  let market: Market;
  let pool: PublicKey;
  let solPool: PublicKey;

  beforeAll(async () => {
    market = await createFundedMarket({ svm, client: legacy });
    pool = await initializeStaticPool(svm, legacy, market);
    await seedCrossArrayLiquidity(svm, legacy, market, pool);
    createNativeMint(svm);
    solPool = await initializeStaticPool(svm, legacy, {
      ...market,
      tokenYMint: NATIVE_MINT,
    });
  });

  const kitDynamicParameters = (initialSqrtPrice: bigint) => ({
    poolFees: {
      baseFeeParameter: {
        baseFeeMode: BaseFeeMode.Fixed,
        data: encodeFixedBaseFeeData(1_000_000),
      },
      dynamicFeeParameter: null,
    },
    tickSpacing: 1,
    collectFeeMode: CollectFeeMode.OutputToken,
    initialSqrtPrice,
    activationType: ActivationType.Timestamp,
    activationPoint: null,
    extensions: 0,
    poolActivation: null,
  });

  it("quotes", async () => {
    for (const inputAmount of [0n, 1n, 50_000n, 10n ** 12n]) {
      for (const swapForY of [true, false]) {
        for (const hasReferral of [true, false]) {
          await expectAsyncParity(
            () =>
              legacy.pool.quoteExactIn({
                pool,
                inputAmount: toBN(inputAmount),
                swapForY,
                hasReferral,
                swapper: market.swapper.publicKey,
                maxTickArrays: 2,
              }),
            () =>
              kit.pool.quoteExactIn({
                pool: toAddress(pool),
                inputAmount,
                swapForY,
                hasReferral,
                swapper: toAddress(market.swapper.publicKey),
                maxTickArrays: 2,
              }),
          );
          for (const tickIdLimit of [null, -300, 300, MIN_TICK_ID - 1]) {
            await expectAsyncParity(
              () =>
                legacy.pool.quotePartialFill({
                  pool,
                  inputAmount: toBN(inputAmount),
                  swapForY,
                  hasReferral,
                  tickIdLimit,
                }),
              () =>
                kit.pool.quotePartialFill({
                  pool: toAddress(pool),
                  inputAmount,
                  swapForY,
                  hasReferral,
                  tickIdLimit,
                }),
            );
          }
        }
      }
    }
    expect(takeResolved()).toBe(48);
  });

  it("swap", async () => {
    const newcomer = createAndFundWallet(svm);
    const referral = mintSplTokenTo(
      svm,
      market.payer,
      market.tokenXMint,
      Keypair.generate().publicKey,
    );
    for (const swapForY of [true, false]) {
      const { tickArrays } = await legacy.pool.quoteExactIn({
        pool,
        inputAmount: new BN(50_000),
        swapForY,
      });
      const accounts = {
        pool,
        tokenXMint: market.tokenXMint,
        tokenYMint: market.tokenYMint,
        swapForY,
        tickArrays,
      };
      const kitAccounts = {
        pool: toAddress(pool),
        tokenXMint: toAddress(market.tokenXMint),
        tokenYMint: toAddress(market.tokenYMint),
        swapForY,
        tickArrays: tickArrays.map(toAddress),
      };
      for (const inputAmount of [0n, 50_000n, 1n << 64n]) {
        for (const user of [market.swapper.publicKey, newcomer.publicKey]) {
          await expectInstructionParity(
            () =>
              legacy.pool.swap({
                ...accounts,
                user,
                parameters: {
                  inputAmount: toBN(inputAmount),
                  minimumOutputAmount: new BN(1),
                },
              }),
            () =>
              kit.pool.swap({
                ...kitAccounts,
                user: toSigner(user),
                parameters: { inputAmount, minimumOutputAmount: 1n },
              }),
          );
        }
      }
      await expectInstructionParity(
        () =>
          legacy.pool.swap({
            ...accounts,
            user: market.swapper.publicKey,
            userTokenIn: swapForY ? market.swapperTokenX : market.swapperTokenY,
            userTokenOut: swapForY
              ? market.swapperTokenY
              : market.swapperTokenX,
            tickArrayBitmapExtension: null,
            referral,
            parameters: {
              inputAmount: new BN(50_000),
              minimumOutputAmount: new BN(0),
            },
          }),
        () =>
          kit.pool.swap({
            ...kitAccounts,
            user: toSigner(market.swapper.publicKey),
            userTokenIn: toAddress(
              swapForY ? market.swapperTokenX : market.swapperTokenY,
            ),
            userTokenOut: toAddress(
              swapForY ? market.swapperTokenY : market.swapperTokenX,
            ),
            tickArrayBitmapExtension: null,
            referral: toAddress(referral),
            parameters: { inputAmount: 50_000n, minimumOutputAmount: 0n },
          }),
      );
    }
    expect(takeResolved()).toBe(6);
  });

  it("swapPartialFill", async () => {
    const { tickArrays } = await legacy.pool.quotePartialFill({
      pool,
      inputAmount: new BN(50_000),
      swapForY: true,
      tickIdLimit: -300,
    });
    const limits = [
      { tickIdLimit: null, bps: null, numerator: null },
      { tickIdLimit: -300, bps: 100, numerator: 5_000_000n },
      { tickIdLimit: MAX_TICK_ID + 1, bps: null, numerator: null },
      { tickIdLimit: -300, bps: 70_000, numerator: null },
    ];
    for (const { tickIdLimit, bps, numerator } of limits) {
      await expectInstructionParity(
        () =>
          legacy.pool.swapPartialFill({
            pool,
            tokenXMint: market.tokenXMint,
            tokenYMint: market.tokenYMint,
            user: market.swapper.publicKey,
            swapForY: true,
            tickArrays,
            parameters: {
              inputAmount: new BN(50_000),
              minimumOutputAmount: new BN(0),
              tickIdLimit,
              feeLimit: {
                maxTransferFeeInputMintBps: bps,
                maxTransferFeeOutputMintBps: bps,
                maxTradingFeeNumerator:
                  numerator === null ? null : toBN(numerator),
              },
            },
          }),
        () =>
          kit.pool.swapPartialFill({
            pool: toAddress(pool),
            tokenXMint: toAddress(market.tokenXMint),
            tokenYMint: toAddress(market.tokenYMint),
            user: toSigner(market.swapper.publicKey),
            swapForY: true,
            tickArrays: tickArrays.map(toAddress),
            parameters: {
              inputAmount: 50_000n,
              minimumOutputAmount: 0n,
              tickIdLimit,
              feeLimit: {
                maxTransferFeeInputMintBps: bps,
                maxTransferFeeOutputMintBps: bps,
                maxTradingFeeNumerator: numerator,
              },
            },
          }),
      );
    }
    expect(takeResolved()).toBe(2);
  });

  it("syncPoolPrice", async () => {
    const newcomer = createAndFundWallet(svm);
    for (const target of [pool, solPool]) {
      for (const tickId of [-300, 0, 300, MAX_TICK_ID + 1, 0.5]) {
        for (const user of [market.swapper.publicKey, newcomer.publicKey]) {
          await expectInstructionParity(
            () => legacy.pool.syncPoolPrice({ pool: target, user, tickId }),
            () =>
              kit.pool.syncPoolPrice({
                pool: toAddress(target),
                user: toSigner(user),
                tickId,
              }),
          );
        }
      }
    }
    expect(takeResolved()).toBe(12);
  });

  it("initializePoolWithStaticConfig", async () => {
    const authority = Keypair.generate().publicKey;
    const configs = [
      await createStaticConfig(
        svm,
        connection,
        market.operator,
        market.payer,
        nextConfigIndex(),
      ),
      await createStaticConfig(
        svm,
        connection,
        market.operator,
        market.payer,
        nextConfigIndex(),
        defaultStaticConfigArgs(authority),
      ),
    ];
    const prices = [
      SQRT_PRICE_ONE,
      new BN(getSqrtPriceFromTickId(MAX_TICK_ID - 1).toString()),
    ];
    for (const config of configs) {
      for (const initialSqrtPrice of prices) {
        for (const tokenYMint of [market.tokenYMint, market.tokenXMint]) {
          await expectInstructionParity(
            () =>
              legacy.pool.initializePoolWithStaticConfig({
                config,
                tokenXMint: market.tokenXMint,
                tokenYMint,
                creator: market.creator.publicKey,
                payer: market.payer.publicKey,
                initialSqrtPrice,
              }),
            () =>
              kit.pool.initializePoolWithStaticConfig({
                config: toAddress(config),
                tokenXMint: toAddress(market.tokenXMint),
                tokenYMint: toAddress(tokenYMint),
                creator: toAddress(market.creator.publicKey),
                payer: toSigner(market.payer.publicKey),
                initialSqrtPrice: BigInt(initialSqrtPrice.toString()),
              }),
          );
        }
      }
    }
    const built = await kit.pool.initializePoolWithStaticConfig({
      config: toAddress(configs[1]),
      tokenXMint: toAddress(market.tokenXMint),
      tokenYMint: toAddress(market.tokenYMint),
      creator: toAddress(market.creator.publicKey),
      payer: toSigner(market.payer.publicKey),
      poolCreatorAuthority: toSigner(authority),
      initialSqrtPrice: BigInt(SQRT_PRICE_ONE.toString()),
    });
    const attached = built.instructions[0].accounts?.find(
      (account) => account.address === toAddress(authority),
    );
    expect(attached).toMatchObject({
      role: AccountRole.READONLY_SIGNER,
      signer: { address: toAddress(authority) },
    });
    expect(takeResolved()).toBe(4);
  });

  it("initializePoolWithDynamicConfig", async () => {
    const authority = createAndFundWallet(svm);
    const config = await createDynamicConfig(
      svm,
      connection,
      market.operator,
      market.payer,
      nextConfigIndex(),
      authority.publicKey,
    );
    const badge = Keypair.generate().publicKey;
    for (const initialSqrtPrice of [SQRT_PRICE_ONE, new BN(1)]) {
      await expectInstructionParity(
        () =>
          legacy.pool.initializePoolWithDynamicConfig({
            config,
            poolCreatorAuthority: authority.publicKey,
            tokenXMint: market.tokenXMint,
            tokenYMint: market.tokenYMint,
            creator: market.creator.publicKey,
            payer: market.payer.publicKey,
            parameters: defaultDynamicPoolParameters(initialSqrtPrice),
            tokenBadgeX: badge,
          }),
        () =>
          kit.pool.initializePoolWithDynamicConfig({
            config: toAddress(config),
            poolCreatorAuthority: toSigner(authority.publicKey),
            tokenXMint: toAddress(market.tokenXMint),
            tokenYMint: toAddress(market.tokenYMint),
            creator: toAddress(market.creator.publicKey),
            payer: toSigner(market.payer.publicKey),
            parameters: kitDynamicParameters(
              BigInt(initialSqrtPrice.toString()),
            ),
            tokenBadgeX: toAddress(badge),
          }),
      );
    }
    expect(takeResolved()).toBe(1);
  });

  it("initializeLaunchPool", async () => {
    for (const tokenYMint of [market.tokenYMint, NATIVE_MINT]) {
      for (const payer of [market.lpOwner.publicKey, market.payer.publicKey]) {
        await expectInstructionParity(
          () =>
            legacy.pool.initializeLaunchPool({
              tokenXMint: market.tokenXMint,
              tokenYMint,
              creator: market.creator.publicKey,
              payer,
              parameters: defaultDynamicPoolParameters(SQRT_PRICE_ONE),
            }),
          () =>
            kit.pool.initializeLaunchPool({
              tokenXMint: toAddress(market.tokenXMint),
              tokenYMint: toAddress(tokenYMint),
              creator: toAddress(market.creator.publicKey),
              payer: toSigner(payer),
              parameters: kitDynamicParameters(
                BigInt(SQRT_PRICE_ONE.toString()),
              ),
            }),
        );
      }
    }
    expect(takeResolved()).toBe(4);
  });

  it("initializeTickArray, initializeTickBitmapExtension and increaseOracleLength", async () => {
    const funder = market.payer.publicKey;
    for (const index of [-3, 0, 7]) {
      await expectInstructionParity(
        () => legacy.pool.initializeTickArray({ pool, index, funder }),
        () =>
          kit.pool.initializeTickArray({
            pool: toAddress(pool),
            index,
            funder: toSigner(funder),
          }),
      );
    }
    await expectInstructionParity(
      () => legacy.pool.initializeTickBitmapExtension({ pool, funder }),
      () =>
        kit.pool.initializeTickBitmapExtension({
          pool: toAddress(pool),
          funder: toSigner(funder),
        }),
    );
    for (const lengthToAdd of [0, 1, 20, 65_536]) {
      await expectInstructionParity(
        () =>
          legacy.pool.increaseOracleLength({
            pool,
            payer: funder,
            lengthToAdd,
          }),
        () =>
          kit.pool.increaseOracleLength({
            pool: toAddress(pool),
            payer: toSigner(funder),
            lengthToAdd,
          }),
      );
    }
    expect(takeResolved()).toBe(6);
  });

  it("claimPartnerFee", async () => {
    const partner = createAndFundWallet(svm);
    for (const target of [pool, solPool]) {
      const tokenYMint = target === pool ? market.tokenYMint : NATIVE_MINT;
      for (const signer of [market.lpOwner.publicKey, partner.publicKey]) {
        for (const minAmount of [undefined, 5n, 1n << 64n]) {
          await expectInstructionParity(
            () =>
              legacy.pool.claimPartnerFee({
                pool: target,
                tokenXMint: market.tokenXMint,
                tokenYMint,
                signer,
                maxAmountX: new BN(1_000),
                maxAmountY: new BN(2_000),
                minAmountX:
                  minAmount === undefined ? undefined : toBN(minAmount),
              }),
            () =>
              kit.pool.claimPartnerFee({
                pool: toAddress(target),
                tokenXMint: toAddress(market.tokenXMint),
                tokenYMint: toAddress(tokenYMint),
                signer: toSigner(signer),
                maxAmountX: 1_000n,
                maxAmountY: 2_000n,
                minAmountX: minAmount,
              }),
          );
        }
      }
    }
    expect(takeResolved()).toBe(8);
  });
});
