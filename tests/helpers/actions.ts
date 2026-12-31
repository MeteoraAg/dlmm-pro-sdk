import {
  generateKeyPairSigner,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { getTokenDecoder } from "@solana-program/token-2022";
import type { LiteSVM, TransactionMetadata } from "litesvm";
import {
  derivePosition,
  deriveTickArrayBitmapExtension,
  DlmmProClient,
  getLiquidityFromAmounts,
  liquidityBitmap,
  OperatorPermission,
  positionTotalLiquidity,
  tickArraysForSwap,
  type NullableOptions,
  type StaticConfigParameters,
  type TickRange,
} from "../../src";
import { DEFAULT_TICK_RANGES, SQRT_PRICE_ONE } from "./constants";
import { createStaticConfig, createWhitelistOperator } from "./operator";
import { nextConfigIndex } from "./setup";
import { createAndFundWallet, sendTransaction } from "./svm";
import { createToken, mintSplTokenTo } from "./token";

/** Wallets and token accounts for one pair of SPL mints. */
export type Market = {
  admin: KeyPairSigner;
  operator: KeyPairSigner;
  payer: KeyPairSigner;
  creator: KeyPairSigner;
  lpOwner: KeyPairSigner;
  swapper: KeyPairSigner;
  tokenXMint: Address;
  tokenYMint: Address;
  lpTokenX: Address;
  lpTokenY: Address;
  swapperTokenX: Address;
  swapperTokenY: Address;
  operatorPda: Address;
};

const SEED_AMOUNT = 1_000_000_000n;
const FUNDED_AMOUNT = 5_000_000n;
const FEE_ACCRUAL_SWAP = 200_000n;

export type Deposit = {
  positionIndex: number;
  maxTokenX: bigint;
  maxTokenY: bigint;
};

export async function openPosition(
  svm: LiteSVM,
  client: DlmmProClient,
  args: {
    pool: Address;
    owner: Address;
    payer: KeyPairSigner;
    tickRanges: TickRange[];
  },
): Promise<{
  nftMint: Address;
  nftMintSigner: KeyPairSigner;
  position: Address;
  nftAccount: Address;
}> {
  const nftMintSigner = await generateKeyPairSigner();
  const { instructions, position, nftAccount } =
    await client.position.openPosition({
      pool: args.pool,
      owner: args.owner,
      payer: args.payer,
      nftMint: nftMintSigner,
      tickRanges: args.tickRanges,
    });
  await sendTransaction(svm, instructions, args.payer);
  return {
    nftMint: nftMintSigner.address,
    nftMintSigner,
    position,
    nftAccount,
  };
}

export async function addLiquidity(
  svm: LiteSVM,
  client: DlmmProClient,
  args: {
    pool: Address;
    nftMint: Address;
    signer: KeyPairSigner;
    tokenXMint: Address;
    tokenYMint: Address;
    userTokenX: Address;
    userTokenY: Address;
    tickRanges: TickRange[];
    deposits: Deposit[];
  },
): Promise<Instruction[]> {
  const poolState = await client.state.fetchPool(args.pool);
  let maxAmountX = 0n;
  let maxAmountY = 0n;
  const liquidities: bigint[] = [];
  const indexes: number[] = [];

  const sorted = [...args.deposits].sort(
    (a, b) => a.positionIndex - b.positionIndex,
  );
  for (const deposit of sorted) {
    const range = args.tickRanges[deposit.positionIndex];
    liquidities.push(
      getLiquidityFromAmounts({
        maxTokenX: deposit.maxTokenX,
        maxTokenY: deposit.maxTokenY,
        tickLowerId: range.tickLowerId,
        tickUpperId: range.tickUpperId,
        tickCurrentId: poolState.tickCurrentId,
        currentSqrtPrice: poolState.sqrtPrice,
      }),
    );
    indexes.push(deposit.positionIndex);
    maxAmountX += deposit.maxTokenX;
    maxAmountY += deposit.maxTokenY;
  }

  const { instructions } = await client.position.addLiquidity({
    pool: args.pool,
    nftMint: args.nftMint,
    owner: args.signer.address,
    signer: args.signer,
    tokenXMint: args.tokenXMint,
    tokenYMint: args.tokenYMint,
    userTokenX: args.userTokenX,
    userTokenY: args.userTokenY,
    tickRanges: args.tickRanges,
    parameters: {
      maxAmountX,
      maxAmountY,
      expectedLayoutVersion: null,
      bitmap: liquidityBitmap(indexes),
      liquidities,
    },
  });
  await sendTransaction(svm, instructions, args.signer);
  return instructions;
}

export async function removeLiquidity(
  svm: LiteSVM,
  client: DlmmProClient,
  args: {
    pool: Address;
    nftMint: Address;
    signer: KeyPairSigner;
    tokenXMint: Address;
    tokenYMint: Address;
    userTokenX: Address;
    userTokenY: Address;
    tickRanges: TickRange[];
    withdrawals: { positionIndex: number; liquidity: bigint }[];
  },
): Promise<void> {
  const sorted = [...args.withdrawals].sort(
    (a, b) => a.positionIndex - b.positionIndex,
  );
  const { instructions } = await client.position.removeLiquidity({
    pool: args.pool,
    nftMint: args.nftMint,
    owner: args.signer.address,
    signer: args.signer,
    tokenXMint: args.tokenXMint,
    tokenYMint: args.tokenYMint,
    userTokenX: args.userTokenX,
    userTokenY: args.userTokenY,
    tickRanges: args.tickRanges,
    parameters: {
      minAmountX: 0n,
      minAmountY: 0n,
      expectedLayoutVersion: null,
      bitmap: liquidityBitmap(sorted.map((item) => item.positionIndex)),
      liquidities: sorted.map((item) => item.liquidity),
    },
  });
  await sendTransaction(svm, instructions, args.signer);
}

export async function swap(
  svm: LiteSVM,
  client: DlmmProClient,
  args: {
    pool: Address;
    user: KeyPairSigner;
    tokenXMint: Address;
    tokenYMint: Address;
    userTokenIn: Address;
    userTokenOut: Address;
    inputAmount: bigint;
    minimumOutputAmount?: bigint;
  },
): Promise<TransactionMetadata> {
  const poolState = await client.state.fetchPool(args.pool);
  const extensionState =
    poolState.isBitmapExtensionInitialized === 1
      ? await client.state.fetchTickArrayBitmapExtension(
          await deriveTickArrayBitmapExtension(args.pool),
        )
      : null;
  const outAccount = svm.getAccount(args.userTokenOut);
  if (!outAccount.exists) {
    throw new Error(`token account not found: ${args.userTokenOut}`);
  }
  const swapForY =
    getTokenDecoder().decode(outAccount.data).mint === args.tokenYMint;
  const { tickArrays } = await tickArraysForSwap({
    pool: args.pool,
    poolState,
    extensionState,
    swapForY,
  });

  const { instructions } = await client.pool.swap({
    pool: args.pool,
    tokenXMint: args.tokenXMint,
    tokenYMint: args.tokenYMint,
    userTokenIn: args.userTokenIn,
    userTokenOut: args.userTokenOut,
    user: args.user,
    swapForY,
    parameters: {
      inputAmount: args.inputAmount,
      minimumOutputAmount: args.minimumOutputAmount ?? 0n,
    },
    tickArrays,
  });
  return sendTransaction(svm, instructions, args.user);
}

export async function claimFee(
  svm: LiteSVM,
  client: DlmmProClient,
  args: {
    pool: Address;
    nftMint: Address;
    signer: KeyPairSigner;
    tokenXMint: Address;
    tokenYMint: Address;
    userTokenX: Address;
    userTokenY: Address;
    /** All ranges of the position array; `positionIndexes` selects which to refresh. */
    tickRanges: TickRange[];
    positionIndexes?: number[];
  },
): Promise<void> {
  const indexes =
    args.positionIndexes ?? args.tickRanges.map((_, index) => index);
  const { instructions } = await client.position.claimFee({
    pool: args.pool,
    nftMint: args.nftMint,
    owner: args.signer.address,
    signer: args.signer,
    tokenXMint: args.tokenXMint,
    tokenYMint: args.tokenYMint,
    userTokenX: args.userTokenX,
    userTokenY: args.userTokenY,
    bitmap: liquidityBitmap(indexes),
    tickRanges: indexes.map((index) => args.tickRanges[index]),
  });
  await sendTransaction(svm, instructions, args.signer);
}

export async function closePosition(
  svm: LiteSVM,
  client: DlmmProClient,
  args: {
    pool: Address;
    nftMint: Address;
    owner: KeyPairSigner;
    rentReceiver: Address;
    tickRanges: TickRange[];
  },
): Promise<void> {
  const { instructions } = await client.position.closePosition({
    pool: args.pool,
    nftMint: args.nftMint,
    owner: args.owner,
    rentReceiver: args.rentReceiver,
    tickRanges: args.tickRanges,
  });
  await sendTransaction(svm, instructions, args.owner);
}

export async function getPositionTotalLiquidity(
  client: DlmmProClient,
  nftMint: Address,
): Promise<bigint> {
  const positions = await client.state.decodePositions(
    await derivePosition(nftMint),
  );
  return positions.reduce(
    (sum, position) => sum + positionTotalLiquidity(position),
    0n,
  );
}

/** A pool for the market's mints on a fresh static config. */
export async function initializeStaticPool(
  svm: LiteSVM,
  client: DlmmProClient,
  market: Market,
  options: {
    initialSqrtPrice?: bigint;
    configArgs?: NullableOptions<StaticConfigParameters>;
    tokenBadgeX?: Address;
    tokenBadgeY?: Address;
  } = {},
): Promise<Address> {
  const config = await createStaticConfig(
    svm,
    market.operator,
    market.payer,
    nextConfigIndex(),
    options.configArgs,
  );
  const { instructions, pool } =
    await client.pool.initializePoolWithStaticConfig({
      config,
      tokenXMint: market.tokenXMint,
      tokenYMint: market.tokenYMint,
      creator: market.creator.address,
      payer: market.payer,
      initialSqrtPrice: options.initialSqrtPrice ?? SQRT_PRICE_ONE,
      tokenBadgeX: options.tokenBadgeX,
      tokenBadgeY: options.tokenBadgeY,
    });
  await sendTransaction(svm, instructions, market.payer);
  return pool;
}

/** Opens a position for the market's LP and deposits into the funded ranges. */
export async function openFundedPosition(
  svm: LiteSVM,
  client: DlmmProClient,
  market: Market,
  pool: Address,
  tickRanges: TickRange[],
  {
    maxAmount = FUNDED_AMOUNT,
    fundedIndexes = tickRanges.map((_, index) => index),
  }: { maxAmount?: bigint; fundedIndexes?: number[] } = {},
): Promise<Awaited<ReturnType<typeof openPosition>>> {
  const opened = await openPosition(svm, client, {
    pool,
    owner: market.lpOwner.address,
    payer: market.payer,
    tickRanges,
  });
  await addLiquidity(svm, client, {
    pool,
    nftMint: opened.nftMint,
    signer: market.lpOwner,
    tokenXMint: market.tokenXMint,
    tokenYMint: market.tokenYMint,
    userTokenX: market.lpTokenX,
    userTokenY: market.lpTokenY,
    tickRanges,
    deposits: fundedIndexes.map((positionIndex) => ({
      positionIndex,
      maxTokenX: maxAmount,
      maxTokenY: maxAmount,
    })),
  });
  return opened;
}

/**
 * Two-sided liquidity around tick 0 and Y-only liquidity below it, so selling
 * X walks the price across tick-array boundaries at tick spacing 1.
 */
export const CROSS_ARRAY_RANGES: TickRange[] = [
  { tickLowerId: -120, tickUpperId: 120 },
  { tickLowerId: -256, tickUpperId: -128 },
];

export async function seedCrossArrayLiquidity(
  svm: LiteSVM,
  client: DlmmProClient,
  market: Market,
  pool: Address,
): Promise<void> {
  const opened = await openPosition(svm, client, {
    pool,
    owner: market.lpOwner.address,
    payer: market.payer,
    tickRanges: CROSS_ARRAY_RANGES,
  });
  await addLiquidity(svm, client, {
    pool,
    nftMint: opened.nftMint,
    signer: market.lpOwner,
    tokenXMint: market.tokenXMint,
    tokenYMint: market.tokenYMint,
    userTokenX: market.lpTokenX,
    userTokenY: market.lpTokenY,
    tickRanges: CROSS_ARRAY_RANGES,
    deposits: [
      {
        positionIndex: 0,
        maxTokenX: 10_000n,
        maxTokenY: 10_000n,
      },
      { positionIndex: 1, maxTokenX: 0n, maxTokenY: 200_000n },
    ],
  });
}

/** Deep liquidity, so test swaps stay inside `tickRanges`. */
export function seedPoolLiquidity(
  svm: LiteSVM,
  client: DlmmProClient,
  market: Market,
  pool: Address,
  tickRanges: TickRange[] = DEFAULT_TICK_RANGES,
): ReturnType<typeof openFundedPosition> {
  return openFundedPosition(svm, client, market, pool, tickRanges, {
    maxAmount: SEED_AMOUNT,
  });
}

/** Swaps as the market's swapper: "up" buys X with Y, "down" sells X for Y. */
export function pushPrice(
  svm: LiteSVM,
  client: DlmmProClient,
  market: Market,
  pool: Address,
  direction: "up" | "down",
  inputAmount: bigint,
): Promise<TransactionMetadata> {
  const up = direction === "up";
  return swap(svm, client, {
    pool,
    user: market.swapper,
    tokenXMint: market.tokenXMint,
    tokenYMint: market.tokenYMint,
    userTokenIn: up ? market.swapperTokenY : market.swapperTokenX,
    userTokenOut: up ? market.swapperTokenX : market.swapperTokenY,
    inputAmount,
  });
}

/** Swaps down and back up, so in-range positions earn fees in both tokens. */
export async function accrueFees(
  svm: LiteSVM,
  client: DlmmProClient,
  market: Market,
  pool: Address,
): Promise<void> {
  await pushPrice(svm, client, market, pool, "down", FEE_ACCRUAL_SWAP);
  await pushPrice(svm, client, market, pool, "up", FEE_ACCRUAL_SWAP);
}

/** The accounts position builders take when the market's LP acts on its own NFT. */
export function lpAccounts(market: Market, pool: Address, nftMint: Address) {
  return {
    pool,
    nftMint,
    owner: market.lpOwner.address,
    signer: market.lpOwner,
    tokenXMint: market.tokenXMint,
    tokenYMint: market.tokenYMint,
    userTokenX: market.lpTokenX,
    userTokenY: market.lpTokenY,
  };
}

export async function createFundedMarket(args: {
  svm: LiteSVM;
  permissions?: OperatorPermission[];
}): Promise<Market> {
  const { svm } = args;
  const admin = await createAndFundWallet(svm);
  const operator = await createAndFundWallet(svm);
  const payer = await createAndFundWallet(svm);
  const creator = await createAndFundWallet(svm);
  const lpOwner = await createAndFundWallet(svm);
  const swapper = await createAndFundWallet(svm);

  const operatorPda = await createWhitelistOperator(
    svm,
    admin,
    operator.address,
    args.permissions ?? [OperatorPermission.CreateConfigKey],
  );

  const tokenXMint = await createToken(svm, payer);
  const tokenYMint = await createToken(svm, payer);
  const lpTokenX = await mintSplTokenTo(
    svm,
    payer,
    tokenXMint,
    lpOwner.address,
  );
  const lpTokenY = await mintSplTokenTo(
    svm,
    payer,
    tokenYMint,
    lpOwner.address,
  );
  const swapperTokenX = await mintSplTokenTo(
    svm,
    payer,
    tokenXMint,
    swapper.address,
  );
  const swapperTokenY = await mintSplTokenTo(
    svm,
    payer,
    tokenYMint,
    swapper.address,
  );

  return {
    admin,
    operator,
    payer,
    creator,
    lpOwner,
    swapper,
    tokenXMint,
    tokenYMint,
    lpTokenX,
    lpTokenY,
    swapperTokenX,
    swapperTokenY,
    operatorPda,
  };
}
