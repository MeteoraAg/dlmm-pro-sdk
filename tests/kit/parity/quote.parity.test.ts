import { ExtensionType, unpackMint } from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import { address, lamports, type Account } from "@solana/kit";
import { getMintDecoder, type Mint } from "@solana-program/token-2022";
import BN from "bn.js";
import { beforeAll, describe, expect, it } from "vitest";
import {
  AccessRegistryOperatorPermission,
  ActivationType,
  BaseFeeMode,
  DlmmProClient,
  encodePoolExtensions,
  getLiquidityFromAmounts,
  liquidityBitmap,
  marketCapSchedulerBaseFeeParameters,
  openActivationParameters,
  PoolExtension,
  timeBasedActivationParameters,
  timeSchedulerBaseFeeParameters,
} from "../../../src";
import {
  deriveTickArray,
  deriveTickArrayBitmapExtension,
} from "../../../src/helpers/pda";
import * as legacySwapStep from "../../../src/quote/swap_step";
import * as legacyQuote from "../../../src/quote";
import * as kitSwapStep from "../../../src/kit/quote/swap_step";
import * as kitQuote from "../../../src/kit/quote";
import {
  getPoolDecoder,
  getTickArrayBitmapExtensionDecoder,
  getTickArrayDecoder,
} from "../../../src/kit/generated";
import {
  decodePoolExtensionsFromData,
  decodeTicksFromData,
} from "../../../src/kit/helpers/codec";
import {
  createAccessRegistryOperator,
  createAndFundWallet,
  createDynamicConfig,
  createFundedMarket,
  createSvmConnection,
  createToken,
  createToken2022Mint,
  createTokenBadge,
  CROSS_ARRAY_RANGES,
  defaultDynamicPoolParameters,
  defaultStaticConfigArgs,
  DYNAMIC_FEE_PARAMETERS,
  initializeStaticPool,
  initializeSVM,
  mintSplTokenTo,
  nextConfigIndex,
  openPosition,
  pushPrice,
  seedCrossArrayLiquidity,
  sendTransaction,
  SQRT_PRICE_ONE,
  warpToTime,
  type LiteSVM,
  type Market,
} from "../../helpers";
import { createRandom, expectParity, toBN } from "../helpers/parity";

const U64 = (1n << 64n) - 1n;
const Q64 = 1n << 64n;

const toLegacy = (value: unknown): unknown => {
  if (typeof value === "bigint") {
    return toBN(value);
  }
  if (Array.isArray(value)) {
    return value.map(toLegacy);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, field]) => [key, toLegacy(field)]),
    );
  }
  return value;
};

describe("swap_step parity", () => {
  const rng = createRandom(41);
  const N = 500;

  const amount = () =>
    rng.pick([
      0n,
      1n,
      2n,
      100n,
      rng.uint(20),
      rng.uint(40),
      rng.uint(50),
      rng.uint(64),
      U64,
      U64 - 1n,
    ]);

  function feeSetting() {
    return {
      feesOnInput: rng.int(0, 1) === 1,
      feesOnTokenX: rng.int(0, 1) === 1,
      hasReferral: rng.int(0, 1) === 1,
      hasPartner: rng.int(0, 1) === 1,
      mmProtocolFeeBps: rng.pick([0, 2000, 3000, 10_000]),
      limitOrderProtocolFeeBps: rng.pick([0, 2000, 10_000]),
      partnerFeeBps: rng.pick([0, 1, 2500, 10_000]),
    };
  }

  function randomTick(swapForY: boolean, currentSqrtPrice: bigint) {
    const delta = rng.below(
      currentSqrtPrice / rng.pick([2n, 10n, 1000n, 1_000_000n, 1n << 40n]),
    );
    const direction = rng.int(0, 9) === 0 ? !swapForY : swapForY;
    const sqrtPrice = rng.pick([
      direction ? currentSqrtPrice - delta : currentSqrtPrice + delta,
      direction ? currentSqrtPrice - delta : currentSqrtPrice + delta,
      currentSqrtPrice,
      1n,
      Q64,
    ]);
    const orders = () => rng.pick([0n, 0n, rng.uint(20), rng.uint(40), U64]);
    return {
      sqrtPrice,
      liquidityNet: rng.pick([0n, 5n, -5n, rng.uint(60)]),
      liquidityGross: rng.pick([0n, 1n, rng.uint(60)]),
      feeGrowthOutsideX: 0n,
      feeGrowthOutsideY: 0n,
      refCount: 0n,
      tickId: rng.int(-1000, 1000),
      limitOrderAskSide: rng.int(0, 1),
      openOrderAmount: orders(),
      totalProcessingOrderAmount: 0n,
      processedOrderRemainingAmount: orders(),
      orderAge: 0n,
      fulfilledOrderAmountX: 0n,
      fulfilledOrderAmountY: 0n,
      limitOrderFeeAskSide: 0n,
      limitOrderFeeBidSide: 0n,
    };
  }

  const randomSwap = () => {
    const swapForY = rng.int(0, 1) === 1;
    const currentSqrtPrice = rng.pick([
      Q64,
      Q64 + rng.below(Q64 * 4n),
      rng.uint(64) + 1n,
      rng.uint(100) + 1n,
      Q64 * 1000n,
    ]);
    return {
      swapForY,
      currentSqrtPrice,
      tick: randomTick(swapForY, currentSqrtPrice),
      tradingFeeNumerator: rng.pick([
        0n,
        1_000_000n,
        25_000_000n,
        500_000_000n,
        990_000_000n,
        rng.below(1_000_000_000n),
        1_000_000_000n,
        U64,
      ]),
      inputAmount: amount(),
      feeSetting: feeSetting(),
      currentLiquidity: rng.pick([
        0n,
        1n,
        rng.uint(40),
        rng.uint(80),
        rng.uint(100),
        1n << 127n,
        (1n << 128n) - 1n,
      ]),
    };
  };

  it("getSwapResultExactIn", () => {
    let ok = 0;
    for (let i = 0; i < N * 3; i++) {
      const s = randomSwap();
      const kitCall = () =>
        kitSwapStep.getSwapResultExactIn(
          { ...s.tick },
          s.tradingFeeNumerator,
          s.inputAmount,
          s.feeSetting,
          s.swapForY,
          s.currentSqrtPrice,
          s.currentLiquidity,
        );
      expectParity(
        () =>
          legacySwapStep.getSwapResultExactIn(
            toLegacy(s.tick) as never,
            toBN(s.tradingFeeNumerator),
            toBN(s.inputAmount),
            s.feeSetting,
            s.swapForY,
            toBN(s.currentSqrtPrice),
            toBN(s.currentLiquidity),
          ),
        kitCall,
      );
      try {
        kitCall();
        ok++;
      } catch {
        // counted as failing
      }
    }
    expect(ok).toBeGreaterThan(N / 2);
  });

  it("isNonZeroLiquidity and getPendingLimitOrderAmount", () => {
    for (let i = 0; i < N; i++) {
      const tick = randomTick(true, Q64);
      expectParity(
        () => legacySwapStep.isNonZeroLiquidity(toLegacy(tick) as never),
        () => kitSwapStep.isNonZeroLiquidity(tick),
      );
      expectParity(
        () =>
          legacySwapStep.getPendingLimitOrderAmount(toLegacy(tick) as never),
        () => kitSwapStep.getPendingLimitOrderAmount(tick),
      );
    }
  });

  it("applySwapResultToTick", () => {
    for (let i = 0; i < N; i++) {
      const tick = randomTick(true, Q64);
      const result = {
        includedFeeAmountIn: 0n,
        excludedFeeOutAmount: 0n,
        mmFee: 0n,
        protocolFeeOnMmFee: 0n,
        protocolFeeOnLimitOrderFee: 0n,
        limitOrderFee: 0n,
        nextSqrtPrice: 0n,
        processedOrderAmountOut: rng.pick([
          0n,
          1n,
          tick.processedOrderRemainingAmount,
          amount(),
        ]),
        openOrderAmountOut: rng.pick([
          0n,
          0n,
          1n,
          tick.openOrderAmount,
          amount(),
        ]),
      };
      const legacyTick = toLegacy(tick) as Record<string, unknown>;
      const kitTick = { ...tick };
      expectParity(
        () => {
          legacySwapStep.applySwapResultToTick(
            legacyTick as never,
            toLegacy(result) as never,
          );
          return legacyTick;
        },
        () => {
          kitSwapStep.applySwapResultToTick(kitTick, result);
          return kitTick;
        },
      );
    }
  });
});

type Mints = {
  legacyX: ReturnType<typeof unpackMint> | null;
  kitX: Account<Mint> | null;
};

type Snapshot = {
  name: string;
  svm: LiteSVM;
  pool: PublicKey;
  swapper: PublicKey;
  legacyPool: Awaited<
    ReturnType<DlmmProClient["state"]["fetchPoolWithExtensions"]>
  >;
  legacyArrays: legacyQuote.QuoteTickArray[];
  legacyBitmap: legacyQuote.QuoteExactInParams["bitmapExtension"];
  kitPool: ReturnType<ReturnType<typeof getPoolDecoder>["decode"]>;
  kitActivation: ReturnType<typeof decodePoolExtensionsFromData>["activation"];
  kitArrays: kitQuote.QuoteTickArray[];
  kitBitmap: kitQuote.QuoteExactInParams["bitmapExtension"];
  mints: Mints;
  timestampDeltas: number[];
};

async function snapshot(
  name: string,
  svm: LiteSVM,
  client: DlmmProClient,
  market: Market,
  pool: PublicKey,
  options: {
    mints?: Mints;
    timestampDeltas?: number[];
  } = {},
): Promise<Snapshot> {
  const data = (account: PublicKey) => {
    const info = svm.getAccount(account);
    return info ? info.data : null;
  };
  const poolData = data(pool);
  if (!poolData) {
    throw new Error("pool missing");
  }
  const legacyPool = await client.state.fetchPoolWithExtensions(pool);

  const indexes = Array.from({ length: 41 }, (_, i) => i - 20).filter((index) =>
    data(deriveTickArray(pool, index)),
  );
  const addresses = indexes.map((index) => deriveTickArray(pool, index));
  const withReward = legacyPool.extensions.rewards !== undefined;
  const legacyFetched = await client.state.fetchTickArraysWithTicks(addresses, {
    withReward,
  });
  const legacyArrays = legacyFetched.map(({ tickArray, ticks }) => ({
    pool: tickArray.pool,
    tickIndex: tickArray.tickIndex,
    ticks: ticks as never,
  }));
  const kitArrays = addresses.map((account) => {
    const bytes = data(account) as Uint8Array;
    const tickArray = getTickArrayDecoder().decode(bytes);
    return {
      pool: tickArray.pool,
      tickIndex: tickArray.tickIndex,
      ticks: decodeTicksFromData(bytes, withReward) as never,
    };
  });

  let legacyBitmap: Snapshot["legacyBitmap"] = null;
  let kitBitmap: Snapshot["kitBitmap"] = null;
  if (legacyPool.pool.isBitmapExtensionInitialized === 1) {
    const extension = deriveTickArrayBitmapExtension(pool);
    legacyBitmap = await client.state.fetchTickArrayBitmapExtension(extension);
    kitBitmap = getTickArrayBitmapExtensionDecoder().decode(
      data(extension) as Uint8Array,
    );
  }

  return {
    name,
    svm,
    pool,
    swapper: market.swapper.publicKey,
    legacyPool,
    legacyArrays,
    legacyBitmap,
    kitPool: getPoolDecoder().decode(poolData),
    kitActivation: decodePoolExtensionsFromData(poolData).activation,
    kitArrays,
    kitBitmap,
    mints: options.mints ?? { legacyX: null, kitX: null },
    timestampDeltas: options.timestampDeltas ?? [0, 30, 600],
  };
}

function newClient(svm: LiteSVM) {
  return new DlmmProClient(createSvmConnection(svm));
}

async function staticScenario(
  name: string,
  configure?: (configArgs: ReturnType<typeof defaultStaticConfigArgs>) => void,
  prepare?: (svm: LiteSVM) => void,
  afterSeed?: (
    svm: LiteSVM,
    client: DlmmProClient,
    market: Market,
    pool: PublicKey,
  ) => Promise<void>,
  options: { timestampDeltas?: number[] } = {},
): Promise<Snapshot> {
  const svm = initializeSVM();
  prepare?.(svm);
  const client = newClient(svm);
  const market = await createFundedMarket({ svm, client });
  const configArgs = defaultStaticConfigArgs();
  configure?.(configArgs);
  const pool = await initializeStaticPool(svm, client, market, { configArgs });
  await seedCrossArrayLiquidity(svm, client, market, pool);
  await afterSeed?.(svm, client, market, pool);
  return snapshot(name, svm, client, market, pool, options);
}

async function dynamicScenario(
  name: string,
  svm: LiteSVM,
  client: DlmmProClient,
  market: Market,
  parameters: ReturnType<typeof defaultDynamicPoolParameters>,
  partnerFeeBps = 0,
): Promise<Snapshot> {
  const config = await createDynamicConfig(
    svm,
    client.connection,
    market.operator,
    market.payer,
    nextConfigIndex(),
    market.creator.publicKey,
    { permission: new BN(0), partnerFeeBps },
  );
  const { tx, pool } = await client.pool.initializePoolWithDynamicConfig({
    config,
    poolCreatorAuthority: market.creator.publicKey,
    tokenXMint: market.tokenXMint,
    tokenYMint: market.tokenYMint,
    creator: market.creator.publicKey,
    payer: market.payer.publicKey,
    parameters,
  });
  sendTransaction(svm, tx, [market.payer, market.creator]);
  await seedCrossArrayLiquidity(svm, client, market, pool);
  return snapshot(name, svm, client, market, pool, {
    timestampDeltas: [0, 30, 600, 70_000],
  });
}

async function onlyYScenario(): Promise<Snapshot> {
  const svm = initializeSVM();
  const client = newClient(svm);
  const market = await createFundedMarket({ svm, client });
  const registryOperator = createAndFundWallet(svm);
  await createAccessRegistryOperator(
    svm,
    client.connection,
    market.admin,
    registryOperator.publicKey,
    [AccessRegistryOperatorPermission.CreateTokenBadge],
  );
  const tokenBadgeY = await createTokenBadge(svm, client.connection, {
    tokenMint: market.tokenYMint,
    signer: registryOperator,
    payer: market.payer,
  });
  const configArgs = defaultStaticConfigArgs();
  configArgs.collectFeeMode = 1;
  const pool = await initializeStaticPool(svm, client, market, {
    configArgs,
    tokenBadgeY,
  });
  await seedCrossArrayLiquidity(svm, client, market, pool);
  return snapshot("only Y", svm, client, market, pool);
}

async function transferFeeScenario(): Promise<Snapshot> {
  const svm = initializeSVM();
  const client = newClient(svm);
  const market = await createFundedMarket({ svm, client });
  const tokenXMint = createToken2022Mint(svm, market.payer, [
    {
      type: ExtensionType.TransferFeeConfig,
      transferFeeBasisPoints: 100,
      maximumFee: 1_000_000_000n,
    },
  ]);
  const token2022 = new PublicKey(
    "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  );
  const lpTokenX = mintSplTokenTo(
    svm,
    market.payer,
    tokenXMint,
    market.lpOwner.publicKey,
    token2022,
  );
  const swapperTokenX = mintSplTokenTo(
    svm,
    market.payer,
    tokenXMint,
    market.swapper.publicKey,
    token2022,
  );
  const feeMarket = { ...market, tokenXMint, lpTokenX, swapperTokenX };
  const pool = await initializeStaticPool(svm, client, feeMarket);
  const opened = await openPosition(svm, client, {
    pool,
    owner: market.lpOwner.publicKey,
    payer: market.payer,
    tickRanges: CROSS_ARRAY_RANGES,
  });
  const poolState = await client.state.fetchPool(pool);
  const liquidities = [
    getLiquidityFromAmounts({
      maxTokenX: new BN(10_000),
      maxTokenY: new BN(10_000),
      tickLowerId: CROSS_ARRAY_RANGES[0].tickLowerId,
      tickUpperId: CROSS_ARRAY_RANGES[0].tickUpperId,
      tickCurrentId: poolState.tickCurrentId,
      currentSqrtPrice: poolState.sqrtPrice,
    }),
    getLiquidityFromAmounts({
      maxTokenX: new BN(0),
      maxTokenY: new BN(200_000),
      tickLowerId: CROSS_ARRAY_RANGES[1].tickLowerId,
      tickUpperId: CROSS_ARRAY_RANGES[1].tickUpperId,
      tickCurrentId: poolState.tickCurrentId,
      currentSqrtPrice: poolState.sqrtPrice,
    }),
  ];
  const { tx } = await client.position.addLiquidity({
    pool,
    nftMint: opened.nftMint,
    owner: market.lpOwner.publicKey,
    signer: market.lpOwner.publicKey,
    tokenXMint,
    tokenYMint: market.tokenYMint,
    userTokenX: lpTokenX,
    userTokenY: market.lpTokenY,
    tickRanges: CROSS_ARRAY_RANGES,
    tickArrayBitmapExtension: null,
    parameters: {
      maxAmountX: new BN(11_000),
      maxAmountY: new BN(210_000),
      expectedLayoutVersion: null,
      bitmap: liquidityBitmap([0, 1]),
      liquidities,
    },
  });
  sendTransaction(svm, tx, [market.lpOwner]);

  const info = svm.getAccount(tokenXMint);
  if (!info) {
    throw new Error("mint missing");
  }
  const bytes = Buffer.from(info.data);
  const legacyX = unpackMint(
    tokenXMint,
    { ...info, data: bytes, rentEpoch: 0 },
    token2022,
  );
  const kitX: Account<Mint> = {
    address: address(tokenXMint.toBase58()),
    data: getMintDecoder().decode(bytes),
    executable: false,
    lamports: lamports(BigInt(info.lamports)),
    programAddress: address(token2022.toBase58()),
    space: BigInt(bytes.length),
  };
  return snapshot("transfer fee mint", svm, client, market, pool, {
    mints: { legacyX, kitX },
  });
}

async function activationScenario(): Promise<Snapshot> {
  const svm = initializeSVM();
  warpToTime(svm, 1_700_000_000n);
  const current = Number(svm.getClock().unixTimestamp);
  const swapPoint = current + 60;
  const client = newClient(svm);
  const market = await createFundedMarket({ svm, client });
  const parameters = defaultDynamicPoolParameters(SQRT_PRICE_ONE);
  parameters.extensions = encodePoolExtensions([
    PoolExtension.ActivationAccess,
  ]);
  parameters.activationType = ActivationType.Timestamp;
  parameters.activationPoint = new BN(swapPoint);
  parameters.poolActivation = {
    whitelistedSwap: market.swapper.publicKey,
    whitelistedAddLiquidity: PublicKey.default,
    whitelistedRemoveLiquidity: PublicKey.default,
    activations: [
      openActivationParameters(),
      timeBasedActivationParameters({
        swapPoint: new BN(swapPoint),
        addLiquidityPoint: new BN(current),
        removeLiquidityPoint: new BN(swapPoint),
      }),
    ],
  };
  const snap = await dynamicScenario(
    "activation",
    svm,
    client,
    market,
    parameters,
  );
  snap.timestampDeltas = [0, 30, 59, 60, 61, 600];
  return snap;
}

async function limitOrderScenario(): Promise<Snapshot> {
  const svm = initializeSVM();
  const client = newClient(svm);
  const market = await createFundedMarket({ svm, client });
  const pool = await initializeStaticPool(svm, client, market);
  await seedCrossArrayLiquidity(svm, client, market, pool);

  for (const isAskSide of [true, false]) {
    const nftMint = Keypair.generate();
    const ticks = (isAskSide ? [2, 6, 40] : [-40, -6, -2]).map((id) => ({
      id,
      amount: new BN(1_000),
    }));
    const opened = await client.limitOrder.openLimitOrder({
      pool,
      nftMint: nftMint.publicKey,
      owner: market.lpOwner.publicKey,
      payer: market.payer.publicKey,
      tokenMint: isAskSide ? market.tokenXMint : market.tokenYMint,
      userToken: isAskSide ? market.lpTokenX : market.lpTokenY,
      parameters: {
        isAskSide,
        maxAmount: new BN(3_000),
        relativeTick: null,
        ticks,
      },
    });
    sendTransaction(svm, opened.tx, [market.payer, market.lpOwner, nftMint]);
  }
  await pushPrice(svm, client, market, pool, "up", new BN(2_000));
  await pushPrice(svm, client, market, pool, "down", new BN(4_000));
  return snapshot("limit orders", svm, client, market, pool);
}

async function rewardScenario(): Promise<Snapshot> {
  const svm = initializeSVM();
  warpToTime(svm, 1n);
  const client = newClient(svm);
  const market = await createFundedMarket({ svm, client });
  const rewardMint = createToken(svm, market.payer);
  const configArgs = defaultStaticConfigArgs();
  configArgs.extensions = encodePoolExtensions([PoolExtension.LiquidityMining]);
  const pool = await initializeStaticPool(svm, client, market, { configArgs });
  await seedCrossArrayLiquidity(svm, client, market, pool);
  const { tx } = await client.reward.initializeReward({
    pool,
    rewardMint,
    rewardAuthority: market.creator.publicKey,
    creator: market.creator.publicKey,
    payer: market.payer.publicKey,
  });
  sendTransaction(svm, tx, [market.payer, market.creator]);
  return snapshot("rewards", svm, client, market, pool);
}

async function partnerScenario(): Promise<Snapshot> {
  const svm = initializeSVM();
  const client = newClient(svm);
  const market = await createFundedMarket({ svm, client });
  return dynamicScenario(
    "partner",
    svm,
    client,
    market,
    defaultDynamicPoolParameters(SQRT_PRICE_ONE),
    2_500,
  );
}

const scenarios: Record<string, () => Promise<Snapshot>> = {
  "fixed fee": () => staticScenario("fixed fee"),
  "dynamic fee": () =>
    staticScenario(
      "dynamic fee",
      (configArgs) => {
        configArgs.poolFees.dynamicFeeParameter = DYNAMIC_FEE_PARAMETERS;
      },
      (svm) => warpToTime(svm, 1_755_000_000n),
      async (svm, client, market, pool) => {
        await pushPrice(svm, client, market, pool, "down", new BN(50_000));
        await pushPrice(svm, client, market, pool, "down", new BN(20_000));
      },
      { timestampDeltas: [0, 5, 31, 100, 700, 5_000] },
    ),
  "time scheduler": () =>
    staticScenario(
      "time scheduler",
      (configArgs) => {
        configArgs.poolFees.baseFeeParameter = timeSchedulerBaseFeeParameters({
          baseFeeMode: BaseFeeMode.TimeSchedulerLinear,
          startingBaseFeeBps: 500,
          endingBaseFeeBps: 100,
          numberOfPeriod: 10,
          totalDuration: 3_600,
        });
      },
      (svm) => warpToTime(svm, 1_755_000_000n),
      undefined,
      { timestampDeltas: [0, 1, 360, 1_800, 3_600, 10_000] },
    ),
  "market cap scheduler": () =>
    staticScenario(
      "market cap scheduler",
      (configArgs) => {
        configArgs.poolFees.baseFeeParameter =
          marketCapSchedulerBaseFeeParameters({
            baseFeeMode: BaseFeeMode.MarketCapSchedulerExponential,
            startingBaseFeeBps: 500,
            endingBaseFeeBps: 100,
            numberOfPeriod: 10,
            priceMultiple: 2,
            schedulerExpirationDuration: 3_600,
          });
      },
      (svm) => warpToTime(svm, 1_755_000_000n),
      async (svm, client, market, pool) => {
        await pushPrice(svm, client, market, pool, "up", new BN(5_000));
      },
      { timestampDeltas: [0, 1, 360, 3_600, 3_601, 10_000] },
    ),
  "only Y": onlyYScenario,
  "transfer fee mint": transferFeeScenario,
  partner: partnerScenario,
  activation: activationScenario,
  "limit orders": limitOrderScenario,
  rewards: rewardScenario,
};

describe("quote parity on pool states", () => {
  const rng = createRandom(43);
  const N = 300;
  const snapshots = new Map<string, Snapshot>();

  beforeAll(async () => {
    for (const [name, build] of Object.entries(scenarios)) {
      snapshots.set(name, await build());
    }
  });

  it("builds pools with limit orders on both sides", () => {
    const ticks = snapshots
      .get("limit orders")!
      .kitArrays.flatMap((array) => array.ticks);
    const pending = (askSide: number) =>
      ticks.some(
        (tick) =>
          tick.limitOrderAskSide === askSide &&
          tick.openOrderAmount + tick.processedOrderRemainingAmount > 0n,
      );
    expect(pending(1)).toBe(true);
    expect(pending(0)).toBe(true);
  });

  let exactOk = 0;
  let partialOk = 0;
  let total = 0;

  for (const name of Object.keys(scenarios)) {
    it(`quoteExactIn and quotePartialFill: ${name}`, () => {
      const snap = snapshots.get(name)!;
      const clock = snap.svm.getClock();
      const current = snap.kitPool.tickCurrentId;
      let exact = 0;
      let partial = 0;

      for (let i = 0; i < N; i++) {
        const swapForY = rng.int(0, 1) === 1;
        const inputAmount = rng.pick([
          0n,
          1n,
          2n,
          10n,
          1_000n,
          5_000n,
          50_000n,
          250_000n,
          rng.uint(14),
          rng.uint(18),
          rng.uint(24),
          rng.uint(40),
          rng.uint(64),
          U64,
          U64 + 1n,
        ]);
        const tickIdLimit = rng.pick<number | null>([
          null,
          null,
          current + rng.pick([0, 1, 5, 50, 200, 1000]),
          current - rng.pick([0, 1, 5, 50, 200, 1000]),
          current + rng.int(-300, 300),
          -300,
          300,
          -443636,
          443636,
          -443637,
          443637,
          1.5,
        ]);
        const hasReferral = rng.int(0, 1) === 1;
        const currentSlot = clock.slot + BigInt(rng.pick([0, 1, 100, 5000]));
        const currentTimestamp =
          clock.unixTimestamp + BigInt(rng.pick(snap.timestampDeltas));
        const epoch = rng.pick([clock.epoch, clock.epoch, 0n, 5n, U64 + 1n]);
        const swapper = rng.pick<PublicKey | null | undefined>([
          undefined,
          null,
          snap.swapper,
          snap.swapper,
          Keypair.generate().publicKey,
        ]);

        const indexes = snap.kitArrays.map((_, index) => index);
        if (swapForY) {
          indexes.reverse();
        }
        const arrayVariant = rng.int(0, 9);
        let order = indexes;
        if (arrayVariant === 0) {
          order = indexes.slice(0, rng.int(0, indexes.length));
        } else if (arrayVariant === 1) {
          order = [...indexes].reverse();
        } else if (arrayVariant === 2) {
          order = [...indexes].sort(() => rng.int(-1, 1));
        }
        const foreign =
          arrayVariant === 3 && order.length > 0
            ? rng.int(0, order.length - 1)
            : -1;
        const foreignKey = Keypair.generate().publicKey;

        const mintVariant = rng.pick([
          "right",
          "right",
          "right",
          "omit",
          "wrong",
        ]);
        const mint = (side: "input" | "output") => {
          const isX = (side === "input") === swapForY;
          if (mintVariant === "omit") {
            return { legacy: undefined, kit: undefined };
          }
          if (mintVariant === "wrong" || isX) {
            return { legacy: snap.mints.legacyX, kit: snap.mints.kitX };
          }
          return { legacy: null, kit: null };
        };
        const input = mint("input");
        const output = mint("output");

        const legacyParams = {
          poolAddress: snap.pool,
          pool: snap.legacyPool.pool,
          poolActivation: snap.legacyPool.extensions.activation,
          tickArrays: order.map((index, position) => ({
            ...snap.legacyArrays[index],
            pool:
              position === foreign ? foreignKey : snap.legacyArrays[index].pool,
          })),
          bitmapExtension: snap.legacyBitmap,
          inputAmount: toBN(inputAmount),
          swapForY,
          hasReferral,
          swapper,
          currentSlot: toBN(currentSlot),
          currentTimestamp: toBN(currentTimestamp),
          epoch,
          inputMint: input.legacy,
          outputMint: output.legacy,
        };
        const kitParams = {
          poolAddress: address(snap.pool.toBase58()),
          pool: snap.kitPool,
          poolActivation: snap.kitActivation,
          tickArrays: order.map((index, position) => ({
            ...snap.kitArrays[index],
            pool:
              position === foreign
                ? address(foreignKey.toBase58())
                : snap.kitArrays[index].pool,
          })),
          bitmapExtension: snap.kitBitmap,
          inputAmount,
          swapForY,
          hasReferral,
          swapper: swapper ? address(swapper.toBase58()) : swapper,
          currentSlot,
          currentTimestamp,
          epoch,
          inputMint: input.kit,
          outputMint: output.kit,
        };

        expectParity(
          () => legacyQuote.quoteExactIn(legacyParams),
          () => kitQuote.quoteExactIn(kitParams),
        );
        expectParity(
          () => legacyQuote.quotePartialFill({ ...legacyParams, tickIdLimit }),
          () => kitQuote.quotePartialFill({ ...kitParams, tickIdLimit }),
        );
        try {
          kitQuote.quoteExactIn(kitParams);
          exact++;
        } catch {
          // counted as failing
        }
        try {
          kitQuote.quotePartialFill({ ...kitParams, tickIdLimit });
          partial++;
        } catch {
          // counted as failing
        }
      }
      exactOk += exact;
      partialOk += partial;
      total += N;
      expect(exact).toBeGreaterThan(N / 10);
      expect(partial).toBeGreaterThan(N / 10);
    });
  }

  it("a meaningful share of the cases produced a quote", () => {
    expect(exactOk / total).toBeGreaterThan(0.2);
    expect(partialOk / total).toBeGreaterThan(0.2);
  });

  it("getProtocolFeeSharingResult", () => {
    for (let i = 0; i < N * 2; i++) {
      const fees = () => rng.pick([0n, 1n, 100n, rng.uint(30), rng.uint(64)]);
      const finalResult = {
        userPayAmount: 0n,
        userReceiveAmount: 0n,
        amountLeft: 0n,
        mmFee: fees(),
        limitOrderFee: fees(),
        protocolFeeOnMmFee: fees(),
        protocolFeeOnLimitOrderFee: fees(),
      };
      const feeSetting = {
        feesOnInput: false,
        feesOnTokenX: false,
        hasReferral: rng.int(0, 1) === 1,
        hasPartner: rng.int(0, 1) === 1,
        mmProtocolFeeBps: rng.pick([0, 2000, 3000]),
        limitOrderProtocolFeeBps: 2000,
        partnerFeeBps: rng.pick([0, 1, 2500, 10_000]),
      };
      expectParity(
        () =>
          legacyQuote.getProtocolFeeSharingResult(
            toLegacy(finalResult) as never,
            feeSetting,
          ),
        () => kitQuote.getProtocolFeeSharingResult(finalResult, feeSetting),
      );
    }
  });

  it("re-exports", () => {
    expect(Object.keys(kitQuote).sort()).toEqual(
      Object.keys(legacyQuote).sort(),
    );
  });
});
