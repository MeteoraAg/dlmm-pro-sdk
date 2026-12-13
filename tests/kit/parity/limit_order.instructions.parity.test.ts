import {
  ExtensionType,
  ExtraAccountMetaAccountDataLayout,
  ExtraAccountMetaLayout,
  getExtraAccountMetaAddress,
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
} from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import { AccountRole } from "@solana/kit";
import { beforeAll, describe, expect, it } from "vitest";
import { DlmmProClient as LegacyClient } from "../../../src";
import {
  LIMIT_ORDER_MAX_TICK,
  MAX_TICK_ID,
  MIN_TICK_ID,
} from "../../../src/kit/constants";
import { DLMM_PRO_PROGRAM_ADDRESS } from "../../../src/kit/generated";
import { LimitOrderService } from "../../../src/kit/services/limit_order";
import { StateService } from "../../../src/kit/services/state";
import {
  approveNftDelegate,
  createAndFundWallet,
  createFundedMarket,
  createNativeMint,
  createSvmConnection,
  createToken2022Mint,
  defaultStaticConfigArgs,
  getOrCreateAssociatedTokenAccount,
  initializeStaticPool,
  initializeSVM,
  mintSplTokenTo,
  seedPoolLiquidity,
  sendTransaction,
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

type Parameters = {
  isAskSide: boolean;
  maxAmount: bigint;
  relativeTick: {
    spacingAlignedMinTickId: number;
    spacingAlignedMaxTickId: number;
  } | null;
  ticks: { id: number; amount: bigint }[];
};

type OpenArgs = {
  pool: PublicKey;
  owner?: PublicKey;
  payer?: PublicKey;
  tokenMint: PublicKey;
  userToken?: PublicKey;
  parameters: Parameters;
  tickArrays?: PublicKey[];
  tokenProgram?: PublicKey;
  tickArrayBitmapExtension?: PublicKey | null;
  referral?: PublicKey;
  nftAccount?: PublicKey;
  transferHook?: PublicKey[];
};

type CancelArgs = {
  pool: PublicKey;
  nftMint: PublicKey;
  owner: PublicKey;
  signer?: PublicKey;
  tokenXMint: PublicKey;
  tokenYMint: PublicKey;
  userTokenX?: PublicKey;
  userTokenY?: PublicKey;
  tickIds?: number[];
  minAmountX?: bigint;
  minAmountY?: bigint;
  tickArrays?: PublicKey[];
  tokenXProgram?: PublicKey;
  tokenYProgram?: PublicKey;
  tickArrayBitmapExtension?: PublicKey | null;
  nftAccount?: PublicKey;
  referralToken?: PublicKey;
  transferHookX?: PublicKey[];
  transferHookY?: PublicKey[];
  transferHookReferral?: PublicKey[];
};

type CrossedArgs = {
  pool: PublicKey;
  isAskSide: boolean;
  tickId: number;
  amount?: bigint;
  owner?: PublicKey;
  payer?: PublicKey;
  minimumOutputAmount?: bigint;
  feeLimit?: {
    maxTransferFeeInputMintBps: number | null;
    maxTransferFeeOutputMintBps: number | null;
    maxTradingFeeNumerator: bigint | null;
  };
  maxTickArrays?: number;
};

const legacyParameters = (parameters: Parameters) => ({
  ...parameters,
  maxAmount: toBN(parameters.maxAmount),
  ticks: parameters.ticks.map((tick) => ({
    id: tick.id,
    amount: toBN(tick.amount),
  })),
});

const legacyMetas = (keys?: PublicKey[]) =>
  keys?.map((pubkey) => ({ pubkey, isSigner: false, isWritable: false }));

const kitMetas = (keys?: PublicKey[]) =>
  keys?.map((key) => ({
    address: toAddress(key),
    role: AccountRole.READONLY,
  }));

const optionalBN = (value?: bigint) =>
  value === undefined ? undefined : toBN(value);

const optionalAddress = (key?: PublicKey | null) =>
  key === undefined || key === null ? key : toAddress(key);

describe("limit order instruction parity", () => {
  const svm = initializeSVM();
  const connection = createSvmConnection(svm);
  const legacy = new LegacyClient(connection);
  const rpc = createLegacySvmRpc(svm);
  const provider = { rpc, programAddress: DLMM_PRO_PROGRAM_ADDRESS };
  const kit = new LimitOrderService({
    ...provider,
    state: new StateService(provider),
  });

  const orderAmount = 100_000n;
  let market: Market;
  let delegate: Keypair;
  let pool: PublicKey;
  let solPool: PublicKey;
  let spacedPool: PublicKey;
  let extensionPool: PublicKey;
  let feePool: PublicKey;
  let feeMint: PublicKey;
  let hookMint: PublicKey;
  let emptyPool: PublicKey;
  let referralToken: PublicKey;
  let multi: { nftMint: PublicKey; nftAccount: PublicKey };
  let partial: { nftMint: PublicKey; nftAccount: PublicKey };
  let canceled: { nftMint: PublicKey; nftAccount: PublicKey };
  let outer: { nftMint: PublicKey; nftAccount: PublicKey };

  async function place(
    target: PublicKey,
    isAskSide: boolean,
    ids: number[],
    referral?: PublicKey,
  ) {
    const nftMint = Keypair.generate();
    const { tx, nftAccount } = await legacy.limitOrder.openLimitOrder({
      pool: target,
      nftMint: nftMint.publicKey,
      owner: market.lpOwner.publicKey,
      payer: market.payer.publicKey,
      tokenMint: isAskSide ? market.tokenXMint : market.tokenYMint,
      userToken: isAskSide ? market.lpTokenX : market.lpTokenY,
      parameters: {
        isAskSide,
        maxAmount: toBN(orderAmount * BigInt(ids.length)),
        relativeTick: null,
        ticks: ids.map((id) => ({ id, amount: toBN(orderAmount) })),
      },
      referral,
    });
    sendTransaction(svm, tx, [market.payer, market.lpOwner, nftMint]);
    return { nftMint: nftMint.publicKey, nftAccount };
  }

  async function cancel(order: { nftMint: PublicKey }, tickIds: number[]) {
    const { tx } = await legacy.limitOrder.cancelLimitOrder({
      pool,
      nftMint: order.nftMint,
      owner: market.lpOwner.publicKey,
      signer: market.lpOwner.publicKey,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      tickIds,
    });
    sendTransaction(svm, tx, [market.lpOwner]);
  }

  beforeAll(async () => {
    market = await createFundedMarket({ svm, client: legacy });
    delegate = createAndFundWallet(svm);
    pool = await initializeStaticPool(svm, legacy, market);
    await seedPoolLiquidity(svm, legacy, market, pool);
    emptyPool = await initializeStaticPool(svm, legacy, market);
    createNativeMint(svm);
    solPool = await initializeStaticPool(svm, legacy, {
      ...market,
      tokenYMint: NATIVE_MINT,
    });
    spacedPool = await initializeStaticPool(svm, legacy, market, {
      configArgs: { ...defaultStaticConfigArgs(), tickSpacing: 10 },
    });
    await seedPoolLiquidity(svm, legacy, market, spacedPool, [
      { tickLowerId: -200, tickUpperId: 200 },
    ]);
    extensionPool = await initializeStaticPool(svm, legacy, market);
    await seedPoolLiquidity(svm, legacy, market, extensionPool);
    const { tx: extensionTx } = await legacy.pool.initializeTickBitmapExtension(
      { pool: extensionPool, funder: market.payer.publicKey },
    );
    sendTransaction(svm, extensionTx, [market.payer]);

    feeMint = createToken2022Mint(svm, market.payer, [
      {
        type: ExtensionType.TransferFeeConfig,
        transferFeeBasisPoints: 100,
        maximumFee: 1_000_000_000n,
      },
    ]);
    mintSplTokenTo(
      svm,
      market.payer,
      feeMint,
      market.swapper.publicKey,
      TOKEN_2022_PROGRAM_ID,
    );
    feePool = await initializeStaticPool(svm, legacy, {
      ...market,
      tokenXMint: feeMint,
    });

    const hookProgram = PublicKey.unique();
    hookMint = createToken2022Mint(svm, market.payer, [
      { type: ExtensionType.TransferHook, programId: hookProgram },
    ]);
    mintSplTokenTo(
      svm,
      market.payer,
      hookMint,
      market.lpOwner.publicKey,
      TOKEN_2022_PROGRAM_ID,
    );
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
              addressConfig: PublicKey.unique().toBuffer(),
              isSigner: false,
              isWritable: false,
            },
          ],
        },
      },
      data,
    );
    svm.setAccount(getExtraAccountMetaAddress(hookMint, hookProgram), {
      lamports: Number(svm.minimumBalanceForRentExemption(BigInt(data.length))),
      data,
      owner: hookProgram,
      executable: false,
    });

    referralToken = getOrCreateAssociatedTokenAccount(
      svm,
      market.payer,
      market.tokenXMint,
      Keypair.generate().publicKey,
    );
    multi = await place(pool, true, [2, 3, 4], referralToken);
    partial = await place(pool, true, [2, 3]);
    await cancel(partial, [2]);
    canceled = await place(pool, true, [2]);
    await cancel(canceled, [2]);
    outer = await place(extensionPool, true, [65_600]);
    approveNftDelegate(svm, {
      nftAccount: multi.nftAccount,
      owner: market.lpOwner,
      delegate: delegate.publicKey,
    });
  });

  const open = (args: OpenArgs) => {
    const nftMint = Keypair.generate().publicKey;
    const owner = args.owner ?? market.lpOwner.publicKey;
    const payer = args.payer ?? market.payer.publicKey;
    return expectInstructionParity(
      () =>
        legacy.limitOrder.openLimitOrder({
          ...args,
          nftMint,
          owner,
          payer,
          parameters: legacyParameters(args.parameters),
          transferHook: legacyMetas(args.transferHook),
        }),
      () =>
        kit.openLimitOrder({
          pool: toAddress(args.pool),
          nftMint: toSigner(nftMint),
          owner: toSigner(owner),
          payer: toSigner(payer),
          tokenMint: toAddress(args.tokenMint),
          userToken: optionalAddress(args.userToken) ?? undefined,
          parameters: args.parameters,
          tickArrays: args.tickArrays?.map(toAddress),
          tokenProgram: optionalAddress(args.tokenProgram) ?? undefined,
          tickArrayBitmapExtension: optionalAddress(
            args.tickArrayBitmapExtension,
          ),
          referral: optionalAddress(args.referral),
          nftAccount: optionalAddress(args.nftAccount) ?? undefined,
          transferHook: kitMetas(args.transferHook),
        }),
    );
  };

  const cancelOrder = (args: CancelArgs) => {
    const signer = args.signer ?? args.owner;
    return expectInstructionParity(
      () =>
        legacy.limitOrder.cancelLimitOrder({
          ...args,
          signer,
          minAmountX: optionalBN(args.minAmountX),
          minAmountY: optionalBN(args.minAmountY),
          transferHookX: legacyMetas(args.transferHookX),
          transferHookY: legacyMetas(args.transferHookY),
          transferHookReferral: legacyMetas(args.transferHookReferral),
        }),
      () =>
        kit.cancelLimitOrder({
          pool: toAddress(args.pool),
          nftMint: toAddress(args.nftMint),
          owner: toAddress(args.owner),
          signer: toSigner(signer),
          tokenXMint: toAddress(args.tokenXMint),
          tokenYMint: toAddress(args.tokenYMint),
          userTokenX: optionalAddress(args.userTokenX) ?? undefined,
          userTokenY: optionalAddress(args.userTokenY) ?? undefined,
          tickIds: args.tickIds,
          minAmountX: args.minAmountX,
          minAmountY: args.minAmountY,
          tickArrays: args.tickArrays?.map(toAddress),
          tokenXProgram: optionalAddress(args.tokenXProgram) ?? undefined,
          tokenYProgram: optionalAddress(args.tokenYProgram) ?? undefined,
          tickArrayBitmapExtension: optionalAddress(
            args.tickArrayBitmapExtension,
          ),
          nftAccount: optionalAddress(args.nftAccount) ?? undefined,
          referralToken: optionalAddress(args.referralToken),
          transferHookX: kitMetas(args.transferHookX),
          transferHookY: kitMetas(args.transferHookY),
          transferHookReferral: kitMetas(args.transferHookReferral),
        }),
    );
  };

  const crossed = (args: CrossedArgs) => {
    const nftMint = Keypair.generate().publicKey;
    const owner = args.owner ?? market.swapper.publicKey;
    const payer = args.payer ?? owner;
    const amount = args.amount ?? 200_000_000n;
    const { feeLimit } = args;
    return expectInstructionParity(
      () =>
        legacy.limitOrder.openCrossedLimitOrder({
          pool: args.pool,
          nftMint,
          owner,
          payer,
          isAskSide: args.isAskSide,
          amount: toBN(amount),
          tickId: args.tickId,
          minimumOutputAmount: optionalBN(args.minimumOutputAmount),
          feeLimit: feeLimit && {
            ...feeLimit,
            maxTradingFeeNumerator:
              feeLimit.maxTradingFeeNumerator === null
                ? null
                : toBN(feeLimit.maxTradingFeeNumerator),
          },
          maxTickArrays: args.maxTickArrays,
        }),
      () =>
        kit.openCrossedLimitOrder({
          pool: toAddress(args.pool),
          nftMint: toSigner(nftMint),
          owner: toSigner(owner),
          payer: toSigner(payer),
          isAskSide: args.isAskSide,
          amount,
          tickId: args.tickId,
          minimumOutputAmount: args.minimumOutputAmount,
          feeLimit,
          maxTickArrays: args.maxTickArrays,
        }),
    );
  };

  const ask = (
    ids: number[],
    relativeTick: Parameters["relativeTick"] = null,
  ): Parameters => ({
    isAskSide: true,
    maxAmount: orderAmount * BigInt(ids.length),
    relativeTick,
    ticks: ids.map((id) => ({ id, amount: orderAmount })),
  });

  const bid = (ids: number[]): Parameters => ({
    ...ask(ids),
    isAskSide: false,
  });

  it("openLimitOrder", async () => {
    const lp = market.lpOwner.publicKey;
    const newcomer = createAndFundWallet(svm).publicKey;
    const askArgs = { pool, tokenMint: market.tokenXMint };
    const bidArgs = { pool, tokenMint: market.tokenYMint };

    await open({ ...askArgs, parameters: ask([2]) });
    await open({ ...bidArgs, parameters: bid([-2]) });
    await open({ ...askArgs, parameters: ask([2, 3, 4]) });
    await open({
      ...askArgs,
      userToken: market.lpTokenX,
      parameters: ask([2, 3, 4]),
    });
    await open({ ...askArgs, owner: lp, payer: lp, parameters: ask([2]) });
    await open({ ...askArgs, owner: newcomer, parameters: ask([2]) });
    await open({
      ...askArgs,
      owner: newcomer,
      payer: newcomer,
      parameters: bid([-2]),
      tokenMint: market.tokenYMint,
    });
    await open({
      ...askArgs,
      parameters: ask([2], {
        spacingAlignedMinTickId: -10,
        spacingAlignedMaxTickId: 10,
      }),
    });
    await open({
      ...askArgs,
      parameters: ask([2], {
        spacingAlignedMinTickId: -300,
        spacingAlignedMaxTickId: 300,
      }),
    });
    await open({ ...askArgs, referral: referralToken, parameters: ask([2]) });
    await open({
      ...askArgs,
      tickArrayBitmapExtension: null,
      parameters: ask([2]),
    });
    await open({
      ...askArgs,
      tickArrayBitmapExtension: PublicKey.unique(),
      parameters: ask([2]),
    });
    await open({
      ...askArgs,
      tickArrays: [PublicKey.unique(), PublicKey.unique()],
      parameters: ask([2]),
    });
    await open({
      ...askArgs,
      nftAccount: PublicKey.unique(),
      tokenProgram: TOKEN_2022_PROGRAM_ID,
      parameters: ask([2]),
    });
    await open({
      ...askArgs,
      transferHook: [],
      parameters: ask([2]),
    });
    await open({
      ...askArgs,
      transferHook: [PublicKey.unique()],
      parameters: ask([2]),
    });
    await open({
      pool,
      tokenMint: hookMint,
      userToken: PublicKey.unique(),
      tokenProgram: TOKEN_2022_PROGRAM_ID,
      parameters: ask([2]),
    });

    await open({
      ...askArgs,
      pool: extensionPool,
      parameters: ask([65_600]),
    });
    await open({
      ...askArgs,
      pool: extensionPool,
      parameters: ask([2]),
    });
    await open({
      ...askArgs,
      pool: extensionPool,
      parameters: ask([2], {
        spacingAlignedMinTickId: 65_490,
        spacingAlignedMaxTickId: 65_600,
      }),
    });
    await open({
      ...askArgs,
      pool: spacedPool,
      parameters: ask([10, 20]),
    });
    await open({
      ...askArgs,
      pool: spacedPool,
      parameters: ask([1], {
        spacingAlignedMinTickId: -20,
        spacingAlignedMaxTickId: 20,
      }),
    });

    for (const owner of [market.swapper.publicKey, newcomer]) {
      await open({
        pool: solPool,
        owner,
        payer: owner,
        tokenMint: NATIVE_MINT,
        parameters: bid([-2]),
      });
      await open({
        pool: solPool,
        owner,
        payer: market.payer.publicKey,
        tokenMint: NATIVE_MINT,
        parameters: bid([-3, -2]),
      });
    }
    await open({
      pool: solPool,
      tokenMint: market.tokenXMint,
      parameters: ask([2]),
    });
    expect(takeResolved()).toBe(27);

    const spaced = { ...askArgs, pool: spacedPool };
    const rejected: Parameters[] = [
      { ...ask([2]), maxAmount: 1n << 64n },
      { ...ask([2]), maxAmount: -1n },
      { ...ask([]), maxAmount: 0n },
      ask(Array.from({ length: LIMIT_ORDER_MAX_TICK + 1 }, (_, i) => i)),
      {
        ...ask([2]),
        ticks: [{ id: 2, amount: 0n }],
      },
      { ...ask([2]), ticks: [{ id: 2, amount: 1n << 64n }] },
      ask([3, 2]),
      ask([2, 2]),
      ask([2 ** 31]),
      ask([0.5]),
      ask([2], {
        spacingAlignedMinTickId: 10,
        spacingAlignedMaxTickId: -10,
      }),
      ask([2], {
        spacingAlignedMinTickId: -(2 ** 31) - 1,
        spacingAlignedMaxTickId: 10,
      }),
      ask([2], {
        spacingAlignedMinTickId: -10,
        spacingAlignedMaxTickId: 2 ** 31,
      }),
      ask([2], {
        spacingAlignedMinTickId: -15,
        spacingAlignedMaxTickId: 20,
      }),
      ask([5]),
      ask([MAX_TICK_ID + 1]),
      ask([MIN_TICK_ID - 1]),
    ];
    for (const parameters of rejected) {
      await open({ ...spaced, parameters });
    }
    await open({ ...askArgs, pool: PublicKey.unique(), parameters: ask([2]) });
    expect(takeResolved()).toBe(0);
  });

  it("openCrossedLimitOrder", async () => {
    const newcomer = createAndFundWallet(svm).publicKey;

    for (const [isAskSide, tickId] of [
      [false, 10],
      [true, -10],
      [false, -10],
      [true, 10],
      [false, 0],
      [true, 0],
      [false, 300],
      [true, -300],
    ] as const) {
      await crossed({ pool, isAskSide, tickId });
      await crossed({ pool: emptyPool, isAskSide, tickId });
    }
    for (const amount of [1n, 1_000_000n, 200_000_000n, (1n << 64n) - 1n]) {
      await crossed({ pool, isAskSide: false, tickId: 10, amount });
    }
    await crossed({
      pool,
      isAskSide: false,
      tickId: 10,
      owner: createAndFundWallet(svm).publicKey,
      payer: market.payer.publicKey,
    });
    await crossed({
      pool,
      isAskSide: true,
      tickId: -10,
      owner: market.lpOwner.publicKey,
      payer: market.payer.publicKey,
    });
    await crossed({ pool, isAskSide: false, tickId: 10, owner: newcomer });
    await crossed({
      pool,
      isAskSide: false,
      tickId: 10,
      minimumOutputAmount: 1n,
      maxTickArrays: 1,
    });
    await crossed({
      pool,
      isAskSide: false,
      tickId: 10,
      feeLimit: {
        maxTransferFeeInputMintBps: 100,
        maxTransferFeeOutputMintBps: 100,
        maxTradingFeeNumerator: 5_000_000n,
      },
    });
    for (const owner of [market.swapper.publicKey, newcomer]) {
      await crossed({ pool: solPool, isAskSide: false, tickId: 300, owner });
      await crossed({ pool: solPool, isAskSide: false, tickId: -10, owner });
      await crossed({
        pool: solPool,
        isAskSide: false,
        tickId: 300,
        owner,
        payer: market.payer.publicKey,
      });
      await crossed({ pool: solPool, isAskSide: true, tickId: -300, owner });
    }
    await crossed({
      pool: feePool,
      isAskSide: true,
      tickId: -300,
      amount: 1_000_000n,
    });
    await crossed({
      pool: feePool,
      isAskSide: false,
      tickId: 300,
      amount: 1_000_000n,
    });
    await crossed({
      pool: spacedPool,
      isAskSide: false,
      tickId: 100,
    });
    expect(takeResolved()).toBe(36);

    await crossed({ pool, isAskSide: false, tickId: 10, amount: 0n });
    await crossed({ pool, isAskSide: false, tickId: 10, amount: -1n });
    await crossed({ pool, isAskSide: false, tickId: 10, amount: 1n << 64n });
    for (const tickId of [MAX_TICK_ID + 1, MIN_TICK_ID - 1, 0.5, NaN]) {
      await crossed({ pool, isAskSide: false, tickId });
    }
    for (const tickId of [5, 1, -15]) {
      await crossed({ pool: spacedPool, isAskSide: false, tickId });
    }
    await crossed({
      pool,
      isAskSide: false,
      tickId: 10,
      minimumOutputAmount: 1n << 64n,
    });
    await crossed({
      pool,
      isAskSide: false,
      tickId: 10,
      minimumOutputAmount: -1n,
    });
    for (const bps of [70_000, -1]) {
      await crossed({
        pool,
        isAskSide: false,
        tickId: 10,
        feeLimit: {
          maxTransferFeeInputMintBps: bps,
          maxTransferFeeOutputMintBps: null,
          maxTradingFeeNumerator: null,
        },
      });
    }
    await crossed({
      pool,
      isAskSide: false,
      tickId: 10,
      feeLimit: {
        maxTransferFeeInputMintBps: null,
        maxTransferFeeOutputMintBps: null,
        maxTradingFeeNumerator: 1n << 64n,
      },
    });
    await crossed({ pool: PublicKey.unique(), isAskSide: false, tickId: 10 });
    expect(takeResolved()).toBe(0);
  });

  it("cancelLimitOrder", async () => {
    const lp = market.lpOwner.publicKey;
    const accounts = {
      pool,
      owner: lp,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
    };
    const newcomer = createAndFundWallet(svm).publicKey;

    await cancelOrder({ ...accounts, nftMint: multi.nftMint });
    await cancelOrder({ ...accounts, nftMint: partial.nftMint });
    await cancelOrder({ ...accounts, nftMint: multi.nftMint, tickIds: [3] });
    await cancelOrder({
      ...accounts,
      nftMint: multi.nftMint,
      tickIds: [2, 3, 4],
    });
    await cancelOrder({
      ...accounts,
      nftMint: multi.nftMint,
      tickIds: [-5000, 5000],
    });
    await cancelOrder({
      ...accounts,
      nftMint: multi.nftMint,
      userTokenX: market.lpTokenX,
      userTokenY: market.lpTokenY,
    });
    await cancelOrder({
      ...accounts,
      nftMint: multi.nftMint,
      minAmountX: 5n,
      minAmountY: 7n,
    });
    await cancelOrder({
      ...accounts,
      nftMint: multi.nftMint,
      referralToken,
    });
    await cancelOrder({
      ...accounts,
      nftMint: multi.nftMint,
      referralToken,
      transferHookReferral: [],
    });
    await cancelOrder({
      ...accounts,
      nftMint: multi.nftMint,
      tickArrays: [PublicKey.unique()],
      tickArrayBitmapExtension: PublicKey.unique(),
      nftAccount: multi.nftAccount,
      tokenXProgram: TOKEN_2022_PROGRAM_ID,
      tokenYProgram: TOKEN_2022_PROGRAM_ID,
      transferHookX: [PublicKey.unique()],
      transferHookY: [],
    });
    await cancelOrder({
      ...accounts,
      nftMint: multi.nftMint,
      tickArrayBitmapExtension: null,
    });
    await cancelOrder({
      ...accounts,
      tokenXMint: hookMint,
      tokenXProgram: TOKEN_2022_PROGRAM_ID,
      userTokenX: PublicKey.unique(),
      nftMint: multi.nftMint,
    });

    for (const signer of [delegate.publicKey, newcomer]) {
      await cancelOrder({ ...accounts, signer, nftMint: multi.nftMint });
      await cancelOrder({
        ...accounts,
        signer,
        nftMint: multi.nftMint,
        tickIds: [3],
        referralToken,
      });
    }
    await cancelOrder({
      ...accounts,
      owner: newcomer,
      signer: delegate.publicKey,
      nftMint: multi.nftMint,
      tickIds: [2],
    });
    await cancelOrder({
      ...accounts,
      owner: newcomer,
      nftMint: multi.nftMint,
      tickIds: [2],
    });

    await cancelOrder({
      ...accounts,
      pool: extensionPool,
      nftMint: outer.nftMint,
    });
    await cancelOrder({
      ...accounts,
      pool: extensionPool,
      nftMint: multi.nftMint,
      tickIds: [2],
    });
    await cancelOrder({
      ...accounts,
      pool: spacedPool,
      nftMint: multi.nftMint,
      tickIds: [10, 20],
    });
    for (const owner of [market.swapper.publicKey, newcomer]) {
      await cancelOrder({
        pool: solPool,
        owner,
        tokenXMint: market.tokenXMint,
        tokenYMint: NATIVE_MINT,
        nftMint: Keypair.generate().publicKey,
        tickIds: [-3, -2],
      });
      await cancelOrder({
        pool: solPool,
        owner,
        signer: delegate.publicKey,
        tokenXMint: market.tokenXMint,
        tokenYMint: NATIVE_MINT,
        nftMint: Keypair.generate().publicKey,
        tickIds: [-2],
      });
    }
    expect(takeResolved()).toBe(25);

    for (const tickIds of [
      [],
      [2, 2],
      [3, 2],
      [2 ** 31],
      [0.5],
      [-(2 ** 31) - 1],
    ]) {
      await cancelOrder({ ...accounts, nftMint: multi.nftMint, tickIds });
    }
    for (const minAmount of [1n << 64n, -1n]) {
      await cancelOrder({
        ...accounts,
        nftMint: multi.nftMint,
        minAmountX: minAmount,
      });
      await cancelOrder({
        ...accounts,
        nftMint: multi.nftMint,
        minAmountY: minAmount,
      });
    }
    await cancelOrder({ ...accounts, nftMint: canceled.nftMint });
    await cancelOrder({
      ...accounts,
      nftMint: Keypair.generate().publicKey,
    });
    await cancelOrder({
      ...accounts,
      pool: PublicKey.unique(),
      nftMint: multi.nftMint,
    });
    expect(takeResolved()).toBe(0);
  });

  it("closeLimitOrder", async () => {
    const lp = market.lpOwner.publicKey;
    const close = (args: {
      pool: PublicKey;
      nftMint: PublicKey;
      owner?: PublicKey;
      rentReceiver?: PublicKey;
      nftAccount?: PublicKey;
      tickArrays?: PublicKey[];
    }) => {
      const owner = args.owner ?? lp;
      const rentReceiver = args.rentReceiver ?? owner;
      return expectInstructionParity(
        () =>
          legacy.limitOrder.closeLimitOrder({ ...args, owner, rentReceiver }),
        () =>
          kit.closeLimitOrder({
            pool: toAddress(args.pool),
            nftMint: toAddress(args.nftMint),
            owner: toSigner(owner),
            rentReceiver: toAddress(rentReceiver),
            nftAccount: optionalAddress(args.nftAccount) ?? undefined,
            tickArrays: args.tickArrays?.map(toAddress),
          }),
      );
    };

    for (const order of [multi, partial, canceled]) {
      await close({ pool, nftMint: order.nftMint });
    }
    await close({
      pool,
      nftMint: multi.nftMint,
      rentReceiver: market.payer.publicKey,
    });
    await close({
      pool,
      nftMint: multi.nftMint,
      owner: delegate.publicKey,
    });
    await close({ pool, nftMint: multi.nftMint, nftAccount: multi.nftAccount });
    await close({
      pool,
      nftMint: multi.nftMint,
      tickArrays: [PublicKey.unique(), PublicKey.unique()],
    });
    await close({
      pool,
      nftMint: Keypair.generate().publicKey,
      tickArrays: [],
    });
    await close({
      pool: extensionPool,
      nftMint: outer.nftMint,
    });
    await close({ pool: spacedPool, nftMint: multi.nftMint });
    expect(takeResolved()).toBe(10);

    await close({ pool, nftMint: Keypair.generate().publicKey });
    await close({ pool: PublicKey.unique(), nftMint: multi.nftMint });
    expect(takeResolved()).toBe(0);
  });

  it("updateLimitOrderDelegatePermission", async () => {
    const update = (args: {
      nftMint: PublicKey;
      owner?: PublicKey;
      permission: number;
      nftAccount?: PublicKey;
    }) => {
      const owner = args.owner ?? market.lpOwner.publicKey;
      return expectInstructionParity(
        () =>
          legacy.limitOrder.updateLimitOrderDelegatePermission({
            ...args,
            owner,
          }),
        () =>
          kit.updateLimitOrderDelegatePermission({
            nftMint: toAddress(args.nftMint),
            owner: toSigner(owner),
            permission: args.permission,
            nftAccount: optionalAddress(args.nftAccount) ?? undefined,
          }),
      );
    };

    for (const permission of [0, 1]) {
      await update({ nftMint: multi.nftMint, permission });
    }
    await update({
      nftMint: multi.nftMint,
      permission: 1,
      owner: delegate.publicKey,
    });
    await update({
      nftMint: multi.nftMint,
      permission: 1,
      nftAccount: multi.nftAccount,
    });
    await update({ nftMint: Keypair.generate().publicKey, permission: 1 });
    expect(takeResolved()).toBe(5);

    for (const permission of [2, 255, -1, 0.5, NaN]) {
      await update({ nftMint: multi.nftMint, permission });
    }
    expect(takeResolved()).toBe(0);
  });
});
