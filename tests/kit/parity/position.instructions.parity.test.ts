import { BN } from "@coral-xyz/anchor";
import {
  ExtensionType,
  ExtraAccountMetaAccountDataLayout,
  ExtraAccountMetaLayout,
  getExtraAccountMetaAddress,
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { Keypair, type AccountMeta, type PublicKey } from "@solana/web3.js";
import { AccountRole } from "@solana/kit";
import { beforeAll, describe, expect, it } from "vitest";
import { DlmmProClient as LegacyClient } from "../../../src";
import {
  MAX_TICK_ID,
  MIN_TICK_ID,
  POSITION_MAX_RANGE,
} from "../../../src/kit/constants";
import {
  DLMM_PRO_PROGRAM_ADDRESS,
  type AddLiquidityByWeightParameters,
  type AddLiquidityImbalanceParameters,
  type AddLiquidityParameters,
  type LockVestingPositionParameters,
  type RemoveLiquidityByBpsParameters,
  type RemoveLiquidityParameters,
  type RemovePositionParameters,
  type TickRange,
} from "../../../src/kit/generated";
import { MAX_POSITION_DELEGATE_PERMISSION } from "../../../src/kit/helpers/permissions";
import { PositionService } from "../../../src/kit/services/position";
import { StateService } from "../../../src/kit/services/state";
import type { NullableOptions } from "../../../src/kit/types";
import {
  accrueFees,
  createAndFundWallet,
  createFundedMarket,
  createNativeMint,
  createSvmConnection,
  createToken2022Mint,
  initializeStaticPool,
  initializeSVM,
  lpAccounts,
  mintSplTokenTo,
  openFundedPosition,
  openPosition,
  pushPrice,
  sendTransaction,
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

const RANGE_A: TickRange = { tickLowerId: -64, tickUpperId: 64 };
const RANGE_B: TickRange = { tickLowerId: -16, tickUpperId: 16 };
const RANGE_ABOVE: TickRange = { tickLowerId: 200, tickUpperId: 264 };
const RANGES = [RANGE_A, RANGE_B];

type Accounts = {
  pool: PublicKey;
  nftMint: PublicKey;
  owner: PublicKey;
  signer: PublicKey;
  tokenXMint: PublicKey;
  tokenYMint: PublicKey;
  userTokenX?: PublicKey;
  userTokenY?: PublicKey;
  tokenXProgram?: PublicKey;
  tokenYProgram?: PublicKey;
  nftAccount?: PublicKey;
  tickArrayBitmapExtension?: PublicKey | null;
  transferHookX?: AccountMeta[];
  transferHookY?: AccountMeta[];
};

type LegacyCompound = Pick<
  Parameters<LegacyClient["position"]["compoundFees"]>[0],
  "index" | "maxAmountX" | "maxAmountY" | "slippage" | "expectedLayoutVersion"
>;

type Variant = { name: string; accounts: Accounts; tickRanges: TickRange[] };

function legacyOf<T>(value: unknown): T {
  if (typeof value === "bigint") {
    return toBN(value) as T;
  }
  if (value instanceof Uint8Array) {
    return Buffer.from(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => legacyOf(item)) as T;
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, legacyOf(item)]),
    ) as T;
  }
  return value as T;
}

function optional(key: PublicKey | undefined) {
  return key === undefined ? undefined : toAddress(key);
}

function kitMeta(meta: AccountMeta) {
  return {
    address: toAddress(meta.pubkey),
    role: meta.isWritable ? AccountRole.WRITABLE : AccountRole.READONLY,
  };
}

function kitAccounts(accounts: Accounts) {
  const extension = accounts.tickArrayBitmapExtension;
  return {
    pool: toAddress(accounts.pool),
    nftMint: toAddress(accounts.nftMint),
    owner: toAddress(accounts.owner),
    signer: toSigner(accounts.signer),
    tokenXMint: toAddress(accounts.tokenXMint),
    tokenYMint: toAddress(accounts.tokenYMint),
    userTokenX: optional(accounts.userTokenX),
    userTokenY: optional(accounts.userTokenY),
    tokenXProgram: optional(accounts.tokenXProgram),
    tokenYProgram: optional(accounts.tokenYProgram),
    nftAccount: optional(accounts.nftAccount),
    tickArrayBitmapExtension:
      extension === undefined || extension === null
        ? extension
        : toAddress(extension),
    transferHookX: accounts.transferHookX?.map(kitMeta),
    transferHookY: accounts.transferHookY?.map(kitMeta),
  };
}

describe("position instruction parity", () => {
  const svm = initializeSVM();
  const connection = createSvmConnection(svm);
  const legacy = new LegacyClient(connection);
  const rpc = createLegacySvmRpc(svm);
  const provider = { rpc, programAddress: DLMM_PRO_PROGRAM_ADDRESS };
  const kit = {
    position: new PositionService({
      ...provider,
      state: new StateService(provider),
    }),
  };

  let market: Market;
  let newcomer: Keypair;
  let delegate: Keypair;
  let main: { pool: PublicKey; nftMint: PublicKey; nftAccount: PublicKey };
  let variants: Variant[];
  let feeStates: { name: string; accounts: Accounts }[];
  let solVariant: Variant;

  beforeAll(async () => {
    market = await createFundedMarket({ svm, client: legacy });
    newcomer = createAndFundWallet(svm);
    delegate = createAndFundWallet(svm);
    createNativeMint(svm);

    const fundedPosition = async (
      accrue: (pool: PublicKey) => Promise<unknown>,
    ) => {
      const pool = await initializeStaticPool(svm, legacy, market);
      const opened = await openFundedPosition(
        svm,
        legacy,
        market,
        pool,
        RANGES,
      );
      await accrue(pool);
      return { pool, ...opened };
    };
    const positions = {
      none: await fundedPosition(async () => undefined),
      down: await fundedPosition((pool) =>
        pushPrice(svm, legacy, market, pool, "down", new BN(200_000)),
      ),
      up: await fundedPosition((pool) =>
        pushPrice(svm, legacy, market, pool, "up", new BN(200_000)),
      ),
      both: await fundedPosition((pool) =>
        accrueFees(svm, legacy, market, pool),
      ),
    };
    feeStates = Object.entries(positions).map(([name, opened]) => ({
      name,
      accounts: lpAccounts(market, opened.pool, opened.nftMint),
    }));
    main = positions.both;
    const mainAccounts = lpAccounts(market, main.pool, main.nftMint);

    const solPool = await initializeStaticPool(svm, legacy, {
      ...market,
      tokenYMint: NATIVE_MINT,
    });
    const solPosition = await openPosition(svm, legacy, {
      pool: solPool,
      owner: market.lpOwner.publicKey,
      payer: market.payer,
      tickRanges: RANGES,
    });
    solVariant = {
      name: "native SOL",
      accounts: {
        pool: solPool,
        nftMint: solPosition.nftMint,
        owner: market.lpOwner.publicKey,
        signer: market.lpOwner.publicKey,
        tokenXMint: market.tokenXMint,
        tokenYMint: NATIVE_MINT,
      },
      tickRanges: RANGES,
    };

    const feeMint = createToken2022Mint(svm, market.payer, [
      {
        type: ExtensionType.TransferFeeConfig,
        transferFeeBasisPoints: 100,
        maximumFee: 1_000_000_000n,
      },
    ]);
    const [feeLpTokenX, feeSwapperTokenX] = [
      market.lpOwner,
      market.swapper,
    ].map((owner) =>
      mintSplTokenTo(
        svm,
        market.payer,
        feeMint,
        owner.publicKey,
        TOKEN_2022_PROGRAM_ID,
      ),
    );
    const feeMarket = {
      ...market,
      tokenXMint: feeMint,
      lpTokenX: feeLpTokenX,
      swapperTokenX: feeSwapperTokenX,
    };
    const feePool = await initializeStaticPool(svm, legacy, feeMarket);
    const feePosition = await openPosition(svm, legacy, {
      pool: feePool,
      owner: market.lpOwner.publicKey,
      payer: market.payer,
      tickRanges: [RANGE_A, RANGE_ABOVE],
    });
    const { tx: deposit } = await legacy.position.addLiquidityImbalance({
      ...lpAccounts(feeMarket, feePool, feePosition.nftMint),
      tickRanges: [RANGE_A],
      parameters: {
        maxAmountX: new BN(5_000_000),
        maxAmountY: new BN(5_000_000),
        slippage: { sqrtPriceSlippage: null, minLiquidity: null },
        expectedLayoutVersion: null,
        index: 0,
      },
    });
    sendTransaction(svm, deposit, [market.lpOwner]);
    await pushPrice(svm, legacy, feeMarket, feePool, "down", new BN(2_000_000));
    await pushPrice(svm, legacy, feeMarket, feePool, "up", new BN(2_000_000));
    const feeVariant: Variant = {
      name: "transfer fee",
      accounts: lpAccounts(feeMarket, feePool, feePosition.nftMint),
      tickRanges: [RANGE_A, RANGE_ABOVE],
    };

    const hookProgram = Keypair.generate().publicKey;
    const hookMint = createToken2022Mint(svm, market.payer, [
      { type: ExtensionType.TransferHook, programId: hookProgram },
    ]);
    mintSplTokenTo(
      svm,
      market.payer,
      hookMint,
      market.lpOwner.publicKey,
      TOKEN_2022_PROGRAM_ID,
    );
    const extraAccount = Keypair.generate().publicKey;
    const length = 4 + ExtraAccountMetaLayout.span;
    const validationData = Buffer.alloc(8 + 4 + length);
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
              isWritable: true,
            },
          ],
        },
      },
      validationData,
    );
    svm.setAccount(getExtraAccountMetaAddress(hookMint, hookProgram), {
      lamports: Number(
        svm.minimumBalanceForRentExemption(BigInt(validationData.length)),
      ),
      data: validationData,
      owner: hookProgram,
      executable: false,
    });

    const explicitX = Keypair.generate().publicKey;
    const owner = market.lpOwner.publicKey;
    variants = [
      { name: "default", accounts: mainAccounts, tickRanges: RANGES },
      {
        name: "explicit accounts",
        accounts: {
          ...mainAccounts,
          userTokenX: market.swapperTokenX,
          userTokenY: market.swapperTokenY,
          tokenXProgram: TOKEN_PROGRAM_ID,
          tokenYProgram: TOKEN_PROGRAM_ID,
          nftAccount: main.nftAccount,
          tickArrayBitmapExtension: null,
        },
        tickRanges: RANGES,
      },
      {
        name: "extension address",
        accounts: { ...mainAccounts, tickArrayBitmapExtension: explicitX },
        tickRanges: [RANGE_B],
      },
      {
        name: "wallet without token accounts",
        accounts: {
          ...mainAccounts,
          owner: newcomer.publicKey,
          signer: newcomer.publicKey,
        },
        tickRanges: RANGES,
      },
      {
        name: "delegate",
        accounts: { ...mainAccounts, owner, signer: delegate.publicKey },
        tickRanges: RANGES,
      },
      {
        name: "delegate with explicit accounts",
        accounts: {
          ...mainAccounts,
          signer: delegate.publicKey,
          userTokenX: market.lpTokenX,
          userTokenY: market.lpTokenY,
        },
        tickRanges: [RANGE_A],
      },
      solVariant,
      {
        name: "native SOL, wallet without token accounts",
        accounts: {
          ...solVariant.accounts,
          owner: newcomer.publicKey,
          signer: newcomer.publicKey,
        },
        tickRanges: RANGES,
      },
      {
        name: "native SOL, delegate",
        accounts: { ...solVariant.accounts, signer: delegate.publicKey },
        tickRanges: RANGES,
      },
      feeVariant,
      {
        name: "transfer hook resolved",
        accounts: {
          ...mainAccounts,
          tokenXMint: hookMint,
          tokenXProgram: TOKEN_2022_PROGRAM_ID,
          userTokenX: undefined,
        },
        tickRanges: RANGES,
      },
      {
        name: "transfer hook given",
        accounts: {
          ...mainAccounts,
          transferHookX: [
            { pubkey: explicitX, isSigner: false, isWritable: true },
          ],
          transferHookY: [],
        },
        tickRanges: RANGES,
      },
    ];
  });

  const invalidRanges: TickRange[][] = [
    [],
    [{ tickLowerId: 5, tickUpperId: 5 }],
    [{ tickLowerId: 10, tickUpperId: -10 }],
    Array.from({ length: POSITION_MAX_RANGE + 1 }, (_, index) => ({
      tickLowerId: index,
      tickUpperId: index + 1,
    })),
  ];
  const farRanges: TickRange[][] = [
    [{ tickLowerId: MIN_TICK_ID, tickUpperId: MAX_TICK_ID }],
    [{ tickLowerId: -90_000, tickUpperId: 90_000 }],
    [{ tickLowerId: MAX_TICK_ID, tickUpperId: MAX_TICK_ID + 1 }],
  ];

  const addParameters: NullableOptions<AddLiquidityParameters>[] = [
    {
      maxAmountX: 1_000n,
      maxAmountY: 2_000n,
      expectedLayoutVersion: null,
      bitmap: 3n,
      liquidities: [1_000_000n, 2_000_000n],
    },
    {
      maxAmountX: 0n,
      maxAmountY: (1n << 64n) - 1n,
      expectedLayoutVersion: 0,
      bitmap: 2n,
      liquidities: [5n],
    },
    {
      maxAmountX: 7_000_000n,
      maxAmountY: 100n,
      expectedLayoutVersion: 65_535,
      bitmap: 1n,
      liquidities: [(1n << 127n) - 1n],
    },
  ];
  const invalidAddParameters: NullableOptions<AddLiquidityParameters>[] = [
    { ...addParameters[0], maxAmountX: 1n << 64n },
    { ...addParameters[0], maxAmountY: 1n << 64n },
    { ...addParameters[0], expectedLayoutVersion: 65_536 },
    { ...addParameters[0], bitmap: 0n },
    { ...addParameters[0], bitmap: 1n << 128n },
    { ...addParameters[0], bitmap: 7n },
    { ...addParameters[0], liquidities: [1n, 0n] },
    { ...addParameters[0], liquidities: [1n << 127n, 1n] },
    { ...addParameters[0], liquidities: [1n << 128n, 1n] },
  ];

  const weightParameters: NullableOptions<AddLiquidityByWeightParameters>[] = [
    {
      maxAmountX: 1_000n,
      maxAmountY: 2_000n,
      expectedLayoutVersion: null,
      bitmap: 3n,
      multiplier: 1_000n,
      liquidities: new Uint8Array([1, 2]),
    },
    {
      maxAmountX: 0n,
      maxAmountY: 0n,
      expectedLayoutVersion: 4,
      bitmap: 1n,
      multiplier: 1n << 100n,
      liquidities: new Uint8Array([255]),
    },
  ];
  const invalidWeightParameters: NullableOptions<AddLiquidityByWeightParameters>[] =
    [
      { ...weightParameters[0], maxAmountX: 1n << 64n },
      { ...weightParameters[0], expectedLayoutVersion: 65_536 },
      { ...weightParameters[0], multiplier: 0n },
      { ...weightParameters[0], multiplier: 1n << 128n },
      { ...weightParameters[0], multiplier: 1n << 127n },
      { ...weightParameters[0], bitmap: 1n },
      { ...weightParameters[0], bitmap: 0n },
      { ...weightParameters[0], liquidities: new Uint8Array([0, 1]) },
      { ...weightParameters[0], liquidities: new Uint8Array([1, 2, 3]) },
    ];

  const slippage = {
    sqrtPriceSlippage: { minSqrtPrice: 1n << 64n, maxSqrtPrice: 1n << 65n },
    minLiquidity: 5n,
  };
  const imbalanceParameters: NullableOptions<AddLiquidityImbalanceParameters>[] =
    [
      {
        maxAmountX: 1_000n,
        maxAmountY: 40_000n,
        slippage: { sqrtPriceSlippage: null, minLiquidity: null },
        expectedLayoutVersion: null,
        index: 0,
      },
      {
        maxAmountX: null,
        maxAmountY: 1n,
        slippage,
        expectedLayoutVersion: 2,
        index: 1,
      },
      {
        maxAmountX: (1n << 64n) - 1n,
        maxAmountY: null,
        slippage: { sqrtPriceSlippage: null, minLiquidity: 1n << 127n },
        expectedLayoutVersion: null,
        index: POSITION_MAX_RANGE - 1,
      },
    ];
  const invalidImbalanceParameters: NullableOptions<AddLiquidityImbalanceParameters>[] =
    [
      { ...imbalanceParameters[0], maxAmountX: null, maxAmountY: null },
      { ...imbalanceParameters[0], maxAmountX: 0n },
      { ...imbalanceParameters[0], maxAmountY: 1n << 64n },
      {
        ...imbalanceParameters[0],
        slippage: {
          sqrtPriceSlippage: { minSqrtPrice: 0n, maxSqrtPrice: 1n << 65n },
          minLiquidity: null,
        },
      },
      {
        ...imbalanceParameters[0],
        slippage: {
          sqrtPriceSlippage: {
            minSqrtPrice: 1n << 65n,
            maxSqrtPrice: 1n << 64n,
          },
          minLiquidity: null,
        },
      },
      {
        ...imbalanceParameters[0],
        slippage: {
          sqrtPriceSlippage: {
            minSqrtPrice: 1n << 64n,
            maxSqrtPrice: 1n << 129n,
          },
          minLiquidity: null,
        },
      },
      {
        ...imbalanceParameters[0],
        slippage: { sqrtPriceSlippage: null, minLiquidity: 1n << 128n },
      },
      { ...imbalanceParameters[0], expectedLayoutVersion: 65_536 },
      { ...imbalanceParameters[0], index: POSITION_MAX_RANGE },
      { ...imbalanceParameters[0], index: -1 },
    ];

  const removeParameters: NullableOptions<RemoveLiquidityParameters>[] = [
    {
      minAmountX: 0n,
      minAmountY: 0n,
      expectedLayoutVersion: null,
      bitmap: 3n,
      liquidities: [10n, 20n],
    },
    {
      minAmountX: 5n,
      minAmountY: (1n << 64n) - 1n,
      expectedLayoutVersion: 1,
      bitmap: 2n,
      liquidities: [10n],
    },
  ];
  const invalidRemoveParameters: NullableOptions<RemoveLiquidityParameters>[] =
    [
      { ...removeParameters[0], minAmountX: 1n << 64n },
      { ...removeParameters[0], minAmountY: 1n << 64n },
      { ...removeParameters[0], expectedLayoutVersion: 65_536 },
      { ...removeParameters[0], bitmap: 0n },
      { ...removeParameters[0], bitmap: 1n },
      { ...removeParameters[0], liquidities: [0n, 1n] },
    ];

  const bpsParameters: NullableOptions<RemoveLiquidityByBpsParameters>[] = [
    {
      minAmountX: 0n,
      minAmountY: 0n,
      expectedLayoutVersion: null,
      bps: 5_000,
      bitmap: null,
    },
    {
      minAmountX: 9n,
      minAmountY: 1n,
      expectedLayoutVersion: 3,
      bps: 10_000,
      bitmap: 1n,
    },
    {
      minAmountX: 0n,
      minAmountY: 0n,
      expectedLayoutVersion: null,
      bps: 0,
      bitmap: 3n,
    },
  ];
  const invalidBpsParameters: NullableOptions<RemoveLiquidityByBpsParameters>[] =
    [
      { ...bpsParameters[0], minAmountX: 1n << 64n },
      { ...bpsParameters[0], expectedLayoutVersion: 65_536 },
      { ...bpsParameters[0], bps: 10_001 },
      { ...bpsParameters[0], bps: -1 },
      { ...bpsParameters[0], bitmap: 0n },
      { ...bpsParameters[0], bitmap: 1n << 128n },
    ];

  it("openPosition", async () => {
    const nftMint = Keypair.generate().publicKey;
    const lpOwner = market.lpOwner.publicKey;
    const payers = [market.payer.publicKey, lpOwner, newcomer.publicKey];
    const owners = [lpOwner, newcomer.publicKey];
    const rangeLists = [RANGES, [RANGE_ABOVE], ...farRanges, ...invalidRanges];
    for (const pool of [main.pool, solVariant.accounts.pool]) {
      for (const payer of payers) {
        for (const owner of owners) {
          for (const tickRanges of rangeLists) {
            for (const nftAccount of [undefined, main.nftAccount]) {
              await expectInstructionParity(
                () =>
                  legacy.position.openPosition({
                    pool,
                    owner,
                    payer,
                    nftMint,
                    tickRanges,
                    nftAccount,
                  }),
                () =>
                  kit.position.openPosition({
                    pool: toAddress(pool),
                    owner: toAddress(owner),
                    payer: toSigner(payer),
                    nftMint: toSigner(nftMint),
                    tickRanges,
                    nftAccount: optional(nftAccount),
                  }),
              );
            }
          }
        }
      }
    }
    await expectInstructionParity(
      () =>
        legacy.position.openPosition({
          pool: nftMint,
          owner: lpOwner,
          payer: lpOwner,
          nftMint,
          tickRanges: RANGES,
        }),
      () =>
        kit.position.openPosition({
          pool: toAddress(nftMint),
          owner: toAddress(lpOwner),
          payer: toSigner(lpOwner),
          nftMint: toSigner(nftMint),
          tickRanges: RANGES,
        }),
    );
    expect(takeResolved()).toBe(96);
  });

  it("addLiquidity", async () => {
    for (const { accounts, tickRanges } of variants) {
      for (const parameters of addParameters) {
        await expectInstructionParity(
          () =>
            legacy.position.addLiquidity({
              ...accounts,
              tickRanges,
              parameters: legacyOf(parameters),
            }),
          () =>
            kit.position.addLiquidity({
              ...kitAccounts(accounts),
              tickRanges,
              parameters,
            }),
        );
      }
    }
    const { accounts } = variants[0];
    for (const parameters of invalidAddParameters) {
      await expectInstructionParity(
        () =>
          legacy.position.addLiquidity({
            ...accounts,
            tickRanges: RANGES,
            parameters: legacyOf(parameters),
          }),
        () =>
          kit.position.addLiquidity({
            ...kitAccounts(accounts),
            tickRanges: RANGES,
            parameters,
          }),
      );
    }
    for (const tickRanges of [...invalidRanges, ...farRanges]) {
      await expectInstructionParity(
        () =>
          legacy.position.addLiquidity({
            ...accounts,
            tickRanges,
            parameters: legacyOf(addParameters[0]),
          }),
        () =>
          kit.position.addLiquidity({
            ...kitAccounts(accounts),
            tickRanges,
            parameters: addParameters[0],
          }),
      );
    }
    expect(takeResolved()).toBe(38);
  });

  it("addLiquidityByWeight", async () => {
    for (const { accounts, tickRanges } of variants) {
      for (const parameters of weightParameters) {
        await expectInstructionParity(
          () =>
            legacy.position.addLiquidityByWeight({
              ...accounts,
              tickRanges,
              parameters: legacyOf(parameters),
            }),
          () =>
            kit.position.addLiquidityByWeight({
              ...kitAccounts(accounts),
              tickRanges,
              parameters,
            }),
        );
      }
    }
    const { accounts } = variants[0];
    for (const parameters of invalidWeightParameters) {
      await expectInstructionParity(
        () =>
          legacy.position.addLiquidityByWeight({
            ...accounts,
            tickRanges: RANGES,
            parameters: legacyOf(parameters),
          }),
        () =>
          kit.position.addLiquidityByWeight({
            ...kitAccounts(accounts),
            tickRanges: RANGES,
            parameters,
          }),
      );
    }
    expect(takeResolved()).toBe(24);
  });

  it("addLiquidityImbalance", async () => {
    for (const { accounts, tickRanges } of variants) {
      for (const parameters of imbalanceParameters) {
        await expectInstructionParity(
          () =>
            legacy.position.addLiquidityImbalance({
              ...accounts,
              tickRanges,
              parameters: legacyOf(parameters),
            }),
          () =>
            kit.position.addLiquidityImbalance({
              ...kitAccounts(accounts),
              tickRanges,
              parameters,
            }),
        );
      }
    }
    const { accounts } = variants[0];
    for (const parameters of invalidImbalanceParameters) {
      await expectInstructionParity(
        () =>
          legacy.position.addLiquidityImbalance({
            ...accounts,
            tickRanges: RANGES,
            parameters: legacyOf(parameters),
          }),
        () =>
          kit.position.addLiquidityImbalance({
            ...kitAccounts(accounts),
            tickRanges: RANGES,
            parameters,
          }),
      );
    }
    expect(takeResolved()).toBe(36);
  });

  it("removeLiquidity", async () => {
    for (const { accounts, tickRanges } of variants) {
      for (const parameters of removeParameters) {
        await expectInstructionParity(
          () =>
            legacy.position.removeLiquidity({
              ...accounts,
              tickRanges,
              parameters: legacyOf(parameters),
            }),
          () =>
            kit.position.removeLiquidity({
              ...kitAccounts(accounts),
              tickRanges,
              parameters,
            }),
        );
      }
    }
    const { accounts } = variants[0];
    for (const parameters of invalidRemoveParameters) {
      await expectInstructionParity(
        () =>
          legacy.position.removeLiquidity({
            ...accounts,
            tickRanges: RANGES,
            parameters: legacyOf(parameters),
          }),
        () =>
          kit.position.removeLiquidity({
            ...kitAccounts(accounts),
            tickRanges: RANGES,
            parameters,
          }),
      );
    }
    expect(takeResolved()).toBe(24);
  });

  it("removeLiquidityByBps", async () => {
    for (const { accounts, tickRanges } of variants) {
      for (const parameters of bpsParameters) {
        await expectInstructionParity(
          () =>
            legacy.position.removeLiquidityByBps({
              ...accounts,
              tickRanges,
              parameters: legacyOf(parameters),
            }),
          () =>
            kit.position.removeLiquidityByBps({
              ...kitAccounts(accounts),
              tickRanges,
              parameters,
            }),
        );
      }
    }
    const { accounts } = variants[0];
    for (const parameters of invalidBpsParameters) {
      await expectInstructionParity(
        () =>
          legacy.position.removeLiquidityByBps({
            ...accounts,
            tickRanges: RANGES,
            parameters: legacyOf(parameters),
          }),
        () =>
          kit.position.removeLiquidityByBps({
            ...kitAccounts(accounts),
            tickRanges: RANGES,
            parameters,
          }),
      );
    }
    expect(takeResolved()).toBe(24);
  });

  it("claimFee", async () => {
    for (const { accounts, tickRanges } of variants) {
      for (const bitmap of [3n, 1n, 2n]) {
        for (const minAmountX of [undefined, 5n]) {
          for (const minAmountY of [undefined, 7n]) {
            await expectInstructionParity(
              () =>
                legacy.position.claimFee({
                  ...accounts,
                  tickRanges,
                  bitmap: toBN(bitmap),
                  minAmountX:
                    minAmountX === undefined ? undefined : toBN(minAmountX),
                  minAmountY:
                    minAmountY === undefined ? undefined : toBN(minAmountY),
                }),
              () =>
                kit.position.claimFee({
                  ...kitAccounts(accounts),
                  tickRanges,
                  bitmap,
                  minAmountX,
                  minAmountY,
                }),
            );
          }
        }
      }
    }
    const { accounts } = variants[0];
    const cases = [
      { bitmap: 0n, tickRanges: RANGES },
      { bitmap: 1n << 128n, tickRanges: RANGES },
      { bitmap: 3n, tickRanges: [] },
      { bitmap: 3n, tickRanges: invalidRanges[2] },
      { bitmap: 3n, tickRanges: invalidRanges[3] },
      { bitmap: 3n, tickRanges: RANGES, minAmountX: 1n << 64n },
      { bitmap: 3n, tickRanges: RANGES, minAmountY: 1n << 64n },
    ];
    for (const { bitmap, tickRanges, ...minimums } of cases) {
      await expectInstructionParity(
        () =>
          legacy.position.claimFee({
            ...accounts,
            tickRanges,
            bitmap: toBN(bitmap),
            ...legacyOf<{ minAmountX?: BN; minAmountY?: BN }>(minimums),
          }),
        () =>
          kit.position.claimFee({
            ...kitAccounts(accounts),
            tickRanges,
            bitmap,
            ...minimums,
          }),
      );
    }
    expect(takeResolved()).toBe(145);
  });

  it("getClaimableFees", async () => {
    const sides = await Promise.all(
      feeStates.map(async ({ accounts }) => {
        const { feeX, feeY } = await legacy.position.getClaimableFees({
          pool: accounts.pool,
          nftMint: accounts.nftMint,
        });
        return [feeX.gtn(0), feeY.gtn(0)];
      }),
    );
    expect(sides).toEqual([
      [false, false],
      [false, true],
      [true, false],
      [true, true],
    ]);
    const bitmaps = [undefined, 1n, 2n, 3n, 4n, 0n, 1n << 128n];
    for (const { accounts } of [
      ...feeStates,
      ...variants.map(({ accounts }) => ({ accounts })),
    ]) {
      for (const bitmap of bitmaps) {
        await expectAsyncParity(
          () =>
            legacy.position.getClaimableFees({
              pool: accounts.pool,
              nftMint: accounts.nftMint,
              bitmap: bitmap === undefined ? undefined : toBN(bitmap),
            }),
          () =>
            kit.position.getClaimableFees({
              pool: toAddress(accounts.pool),
              nftMint: toAddress(accounts.nftMint),
              bitmap,
            }),
        );
      }
    }
    expect(takeResolved()).toBe(64);
  });

  const compoundCases = [
    { index: 0 },
    { index: 1 },
    { index: 2 },
    { index: 0, bitmap: 1n },
    { index: 1, bitmap: 2n },
    { index: 0, maxAmountX: 1_000n, maxAmountY: 2_000n },
    { index: 0, maxAmountX: null, maxAmountY: 2_000n },
    { index: 0, maxAmountX: 1_000n, maxAmountY: null },
    { index: 1, maxAmountX: null },
    { index: 1, maxAmountY: null },
    { index: 0, maxAmountX: 1_000n },
    { index: 0, maxAmountY: 1_000n },
    { index: 0, maxAmountX: null, maxAmountY: null },
    { index: 0, maxAmountX: 0n, maxAmountY: 1n },
    { index: 0, maxAmountX: 1n << 64n, maxAmountY: 1n },
    { index: 0, slippage },
    { index: 1, expectedLayoutVersion: null },
    { index: 1, expectedLayoutVersion: 9 },
    { index: 0, expectedLayoutVersion: 65_536 },
    { index: 0, minAmountX: 5n, minAmountY: 6n },
    { index: 0, minAmountX: 1n << 64n },
    { index: 0, bitmap: 0n },
    { index: 0, bitmap: 1n << 128n },
    { index: -1 },
    { index: POSITION_MAX_RANGE },
  ];

  it("compoundFees", async () => {
    const targets = [
      ...feeStates.map(({ accounts }) => accounts),
      ...variants.map(({ accounts }) => accounts),
    ];
    const built: number[] = [];
    for (const accounts of targets) {
      for (const {
        bitmap,
        minAmountX,
        minAmountY,
        ...compound
      } of compoundCases) {
        await expectInstructionParity(
          () =>
            legacy.position.compoundFees({
              ...accounts,
              ...legacyOf<LegacyCompound>(compound),
              bitmap: bitmap === undefined ? undefined : toBN(bitmap),
              minAmountX:
                minAmountX === undefined ? undefined : toBN(minAmountX),
              minAmountY:
                minAmountY === undefined ? undefined : toBN(minAmountY),
            }),
          () =>
            kit.position.compoundFees({
              ...kitAccounts(accounts),
              ...compound,
              bitmap,
              minAmountX,
              minAmountY,
            }),
        );
      }
      built.push(takeResolved());
    }
    expect(built).toEqual([
      5, 14, 14, 15, 15, 15, 15, 15, 15, 15, 5, 5, 5, 14, 15, 15,
    ]);
    for (const tickArrayBitmapExtension of [
      null,
      Keypair.generate().publicKey,
    ]) {
      const accounts = { ...variants[0].accounts, tickArrayBitmapExtension };
      await expectInstructionParity(
        () => legacy.position.compoundFees({ ...accounts, index: 0 }),
        () => kit.position.compoundFees({ ...kitAccounts(accounts), index: 0 }),
      );
    }
    expect(takeResolved()).toBe(2);
  });

  it("closePosition", async () => {
    const lpOwner = market.lpOwner.publicKey;
    const rangeLists = [RANGES, [RANGE_ABOVE], ...farRanges, ...invalidRanges];
    for (const { accounts } of variants) {
      for (const owner of [lpOwner, delegate.publicKey, newcomer.publicKey]) {
        for (const rentReceiver of [owner, market.payer.publicKey]) {
          for (const tickRanges of rangeLists) {
            for (const nftAccount of [undefined, main.nftAccount]) {
              await expectInstructionParity(
                () =>
                  legacy.position.closePosition({
                    pool: accounts.pool,
                    owner,
                    nftMint: accounts.nftMint,
                    rentReceiver,
                    tickRanges,
                    nftAccount,
                  }),
                () =>
                  kit.position.closePosition({
                    pool: toAddress(accounts.pool),
                    owner: toSigner(owner),
                    nftMint: toAddress(accounts.nftMint),
                    rentReceiver: toAddress(rentReceiver),
                    tickRanges,
                    nftAccount: optional(nftAccount),
                  }),
              );
            }
          }
        }
      }
    }
    expect(takeResolved()).toBe(576);
  });

  it("expandPosition", async () => {
    const lpOwner = market.lpOwner.publicKey;
    const rangeLists = [[RANGE_ABOVE], RANGES, ...farRanges, ...invalidRanges];
    for (const { accounts } of variants) {
      for (const [signer, payer] of [
        [lpOwner, market.payer.publicKey],
        [delegate.publicKey, delegate.publicKey],
        [newcomer.publicKey, lpOwner],
      ]) {
        for (const tickRanges of rangeLists) {
          for (const nftAccount of [undefined, main.nftAccount]) {
            await expectInstructionParity(
              () =>
                legacy.position.expandPosition({
                  pool: accounts.pool,
                  signer,
                  payer,
                  nftMint: accounts.nftMint,
                  owner: accounts.owner,
                  tickRanges,
                  nftAccount,
                }),
              () =>
                kit.position.expandPosition({
                  pool: toAddress(accounts.pool),
                  signer: toSigner(signer),
                  payer: toSigner(payer),
                  nftMint: toAddress(accounts.nftMint),
                  owner: toAddress(accounts.owner),
                  tickRanges,
                  nftAccount: optional(nftAccount),
                }),
            );
          }
        }
      }
    }
    expect(takeResolved()).toBe(288);
  });

  it("removePosition", async () => {
    const lpOwner = market.lpOwner.publicKey;
    const parameterList: NullableOptions<RemovePositionParameters>[] = [
      { bitmap: 2n, expectedLayoutVersion: null },
      { bitmap: 3n, expectedLayoutVersion: 7 },
      { bitmap: 0n, expectedLayoutVersion: null },
      { bitmap: 1n << 128n, expectedLayoutVersion: null },
      { bitmap: 2n, expectedLayoutVersion: 65_536 },
    ];
    const rangeLists = [[RANGE_B], RANGES, ...farRanges, ...invalidRanges];
    for (const { accounts } of variants) {
      for (const [signer, rentReceiver] of [
        [lpOwner, lpOwner],
        [lpOwner, market.payer.publicKey],
        [delegate.publicKey, lpOwner],
        [delegate.publicKey, delegate.publicKey],
      ]) {
        for (const parameters of parameterList) {
          for (const tickRanges of rangeLists) {
            await expectInstructionParity(
              () =>
                legacy.position.removePosition({
                  pool: accounts.pool,
                  signer,
                  nftMint: accounts.nftMint,
                  owner: lpOwner,
                  rentReceiver,
                  tickRanges,
                  parameters: legacyOf(parameters),
                  nftAccount: main.nftAccount,
                }),
              () =>
                kit.position.removePosition({
                  pool: toAddress(accounts.pool),
                  signer: toSigner(signer),
                  nftMint: toAddress(accounts.nftMint),
                  owner: toAddress(lpOwner),
                  rentReceiver: toAddress(rentReceiver),
                  tickRanges,
                  parameters,
                  nftAccount: toAddress(main.nftAccount),
                }),
            );
          }
        }
      }
    }
    await expectInstructionParity(
      () =>
        legacy.position.removePosition({
          pool: main.pool,
          signer: lpOwner,
          nftMint: main.nftMint,
          owner: lpOwner,
          rentReceiver: lpOwner,
          tickRanges: [RANGE_B],
          parameters: { bitmap: new BN(2), expectedLayoutVersion: null },
        }),
      () =>
        kit.position.removePosition({
          pool: toAddress(main.pool),
          signer: toSigner(lpOwner),
          nftMint: toAddress(main.nftMint),
          owner: toAddress(lpOwner),
          rentReceiver: toAddress(lpOwner),
          tickRanges: [RANGE_B],
          parameters: { bitmap: 2n, expectedLayoutVersion: null },
        }),
    );
    expect(takeResolved()).toBe(289);
  });

  it("lockPermanentPosition", async () => {
    for (const { accounts } of variants) {
      for (const owner of [accounts.owner, delegate.publicKey]) {
        for (const bps of [2_500, 0, 10_000, 10_001, -1, 0.5]) {
          for (const expectedLayoutVersion of [undefined, 1, 65_535, 65_536]) {
            for (const nftAccount of [undefined, main.nftAccount]) {
              await expectInstructionParity(
                () =>
                  legacy.position.lockPermanentPosition({
                    pool: accounts.pool,
                    nftMint: accounts.nftMint,
                    owner,
                    bps,
                    expectedLayoutVersion,
                    nftAccount,
                  }),
                () =>
                  kit.position.lockPermanentPosition({
                    pool: toAddress(accounts.pool),
                    nftMint: toAddress(accounts.nftMint),
                    owner: toSigner(owner),
                    bps,
                    expectedLayoutVersion,
                    nftAccount: optional(nftAccount),
                  }),
              );
            }
          }
        }
      }
    }
    expect(takeResolved()).toBe(288);
  });

  it("lockVestingPosition", async () => {
    const valid: NullableOptions<LockVestingPositionParameters> = {
      cliffPoint: null,
      cliffUnlockBps: 5_000,
      bpsPerPeriod: 1_000,
      periodFrequency: 1n,
      numberOfPeriod: 5,
      bps: 2_500,
      expectedLayoutVersion: null,
    };
    const parameterList: NullableOptions<LockVestingPositionParameters>[] = [
      valid,
      { ...valid, cliffPoint: 100n, expectedLayoutVersion: 2 },
      {
        ...valid,
        cliffUnlockBps: 10_000,
        bpsPerPeriod: 0,
        periodFrequency: 0n,
        numberOfPeriod: 0,
      },
      { ...valid, cliffPoint: 1n << 64n },
      { ...valid, cliffUnlockBps: 65_536 },
      { ...valid, bpsPerPeriod: 65_536 },
      { ...valid, periodFrequency: 1n << 64n },
      { ...valid, numberOfPeriod: 65_536 },
      { ...valid, bps: 10_001 },
      { ...valid, expectedLayoutVersion: 65_536 },
      { ...valid, periodFrequency: 0n },
      { ...valid, bpsPerPeriod: 0 },
      { ...valid, numberOfPeriod: 0 },
      { ...valid, cliffUnlockBps: 4_999 },
    ];
    for (const { accounts } of variants) {
      for (const owner of [accounts.owner, delegate.publicKey]) {
        for (const parameters of parameterList) {
          for (const nftAccount of [undefined, main.nftAccount]) {
            await expectInstructionParity(
              () =>
                legacy.position.lockVestingPosition({
                  pool: accounts.pool,
                  nftMint: accounts.nftMint,
                  owner,
                  parameters: legacyOf(parameters),
                  nftAccount,
                }),
              () =>
                kit.position.lockVestingPosition({
                  pool: toAddress(accounts.pool),
                  nftMint: toAddress(accounts.nftMint),
                  owner: toSigner(owner),
                  parameters,
                  nftAccount: optional(nftAccount),
                }),
            );
          }
        }
      }
    }
    expect(takeResolved()).toBe(144);
  });

  it("refreshFeesAndRewards", async () => {
    const rangeLists = [
      RANGES,
      [RANGE_B],
      [],
      ...farRanges,
      ...invalidRanges.slice(1),
    ];
    for (const { accounts } of variants) {
      for (const signer of [accounts.owner, delegate.publicKey]) {
        for (const bitmap of [3n, 1n, 2n, 0n, 1n << 128n]) {
          for (const tickRanges of rangeLists) {
            for (const nftAccount of [undefined, main.nftAccount]) {
              await expectInstructionParity(
                () =>
                  legacy.position.refreshFeesAndRewards({
                    pool: accounts.pool,
                    nftMint: accounts.nftMint,
                    owner: accounts.owner,
                    signer,
                    bitmap: toBN(bitmap),
                    tickRanges,
                    nftAccount,
                  }),
                () =>
                  kit.position.refreshFeesAndRewards({
                    pool: toAddress(accounts.pool),
                    nftMint: toAddress(accounts.nftMint),
                    owner: toAddress(accounts.owner),
                    signer: toSigner(signer),
                    bitmap,
                    tickRanges,
                    nftAccount: optional(nftAccount),
                  }),
              );
            }
          }
        }
      }
    }
    expect(takeResolved()).toBe(720);
  });

  it("updatePositionDelegatePermission", async () => {
    const permissions = [
      0,
      1,
      0b10001,
      MAX_POSITION_DELEGATE_PERMISSION,
      MAX_POSITION_DELEGATE_PERMISSION + 1,
      -1,
      0.5,
    ];
    for (const { accounts } of variants) {
      for (const owner of [accounts.owner, delegate.publicKey]) {
        for (const permission of permissions) {
          for (const nftAccount of [undefined, main.nftAccount]) {
            await expectInstructionParity(
              () =>
                legacy.position.updatePositionDelegatePermission({
                  nftMint: accounts.nftMint,
                  owner,
                  permission,
                  nftAccount,
                }),
              () =>
                kit.position.updatePositionDelegatePermission({
                  nftMint: toAddress(accounts.nftMint),
                  owner: toSigner(owner),
                  permission,
                  nftAccount: optional(nftAccount),
                }),
            );
          }
        }
      }
    }
    expect(takeResolved()).toBe(192);
  });
});
