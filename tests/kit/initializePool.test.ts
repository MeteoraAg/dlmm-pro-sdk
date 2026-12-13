import {
  generateKeyPairSigner,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import { TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { beforeAll, describe, expect, it } from "vitest";
import {
  AccessRegistryOperatorPermission,
  ActivationMode,
  ActivationType,
  baseFeeParameters,
  BaseFeeMode,
  bondingCurveActivationParameters,
  CollectFeeMode,
  DEFAULT_ADDRESS,
  deriveLaunchPool,
  deriveOracle,
  derivePool,
  deriveReserve,
  deriveTickArrayBitmapExtension,
  DlmmProClient,
  encodePoolExtensions,
  getLiquidityFromAmounts,
  getSqrtPriceFromTickId,
  MAX_SQRT_PRICE,
  MIN_SQRT_PRICE,
  openActivationParameters,
  OperatorPermission,
  PoolErrorCode,
  PoolExtension,
  PoolType,
  tickArraysForSwap,
  timeBasedActivationParameters,
  TokenProgramFlags,
  type BaseFeeBpsParams,
  type NullableOptions,
  type StaticConfigParameters,
} from "../../src/kit";
import {
  accountExists,
  addLiquidity,
  createAccessRegistryOperator,
  createAndFundWallet,
  createDynamicConfig,
  createStaticConfig,
  createSvmRpc,
  createToken,
  createToken2022WithFreeze,
  createTokenBadge,
  createWhitelistOperator,
  defaultDynamicPoolParameters,
  defaultStaticConfigArgs,
  getTokenAmount,
  initializeSVM,
  mintSplTokenTo,
  nextConfigIndex,
  openPosition,
  sendTransaction,
  sendTransactionExpectingError,
  SQRT_PRICE_ONE,
  swap,
  warpToTime,
} from "./helpers";

describe("initialize pool", () => {
  const svm = initializeSVM();
  const client = new DlmmProClient(createSvmRpc(svm));

  let admin: KeyPairSigner;
  let operator: KeyPairSigner;
  // Token badges live in the external access registry with its own operators
  let registryOperator: KeyPairSigner;
  let payer: KeyPairSigner;
  let creator: KeyPairSigner;

  let tokenXMint: Address;
  let tokenYMint: Address;
  let userTokenX: Address;
  let userTokenY: Address;

  beforeAll(async () => {
    admin = await createAndFundWallet(svm);
    operator = await createAndFundWallet(svm);
    registryOperator = await createAndFundWallet(svm);
    payer = await createAndFundWallet(svm);
    creator = await createAndFundWallet(svm);

    tokenXMint = await createToken(svm, payer);
    tokenYMint = await createToken(svm, payer);
    userTokenX = await mintSplTokenTo(svm, payer, tokenXMint, payer.address);
    userTokenY = await mintSplTokenTo(svm, payer, tokenYMint, payer.address);

    await createWhitelistOperator(svm, admin, operator.address, [
      OperatorPermission.CreateConfigKey,
    ]);
    await createAccessRegistryOperator(svm, admin, registryOperator.address, [
      AccessRegistryOperatorPermission.CreateTokenBadge,
    ]);
  });

  function staticConfig(
    args?: NullableOptions<StaticConfigParameters>,
  ): Promise<Address> {
    return createStaticConfig(svm, operator, payer, nextConfigIndex(), args);
  }

  function dynamicConfig(): Promise<Address> {
    return createDynamicConfig(
      svm,
      operator,
      payer,
      nextConfigIndex(),
      creator.address,
    );
  }

  describe("static config", () => {
    it("initializes a pool from a static config", async () => {
      const config = await staticConfig();
      const { instructions, pool, oracle, reserveX, reserveY } =
        await client.pool.initializePoolWithStaticConfig({
          config,
          tokenXMint,
          tokenYMint,
          creator: creator.address,
          payer,
          initialSqrtPrice: SQRT_PRICE_ONE,
        });

      await sendTransaction(svm, instructions, payer);

      expect(pool).toBe(await derivePool(config, tokenXMint, tokenYMint));
      expect(oracle).toBe(await deriveOracle(pool));
      expect(reserveX).toBe(await deriveReserve(tokenXMint, pool));
      expect(reserveY).toBe(await deriveReserve(tokenYMint, pool));
      expect(accountExists(svm, oracle)).toBe(true);

      const poolState = await client.state.fetchPool(pool);
      expect(poolState.poolType).toBe(PoolType.Static);
      expect(poolState.tokenXMint).toBe(tokenXMint);
      expect(poolState.tokenYMint).toBe(tokenYMint);
      expect(poolState.isBitmapExtensionInitialized).toBe(0);
    });

    it("creates the bitmap extension when the initial tick overflows the inline bitmap", async () => {
      const { instructions, pool, tickArrayBitmapExtension } =
        await client.pool.initializePoolWithStaticConfig({
          config: await staticConfig(),
          tokenXMint,
          tokenYMint,
          creator: creator.address,
          payer,
          initialSqrtPrice: getSqrtPriceFromTickId(65536),
        });

      expect(tickArrayBitmapExtension).toBe(
        await deriveTickArrayBitmapExtension(pool),
      );
      await sendTransaction(svm, instructions, payer);

      const poolState = await client.state.fetchPool(pool);
      expect(poolState.isBitmapExtensionInitialized).toBe(1);
    });

    it.each([
      { name: "below the minimum", initialSqrtPrice: MIN_SQRT_PRICE - 1n },
      { name: "above the maximum", initialSqrtPrice: MAX_SQRT_PRICE + 1n },
    ])("rejects an initial sqrt price $name", async ({ initialSqrtPrice }) => {
      await expect(
        client.pool.initializePoolWithStaticConfig({
          config: await staticConfig(),
          tokenXMint,
          tokenYMint,
          creator: creator.address,
          payer,
          initialSqrtPrice,
        }),
      ).rejects.toMatchObject({ code: PoolErrorCode.InvalidParameters });
    });

    it("initializes a pool when the private config authority co-signs", async () => {
      const { instructions, pool } =
        await client.pool.initializePoolWithStaticConfig({
          config: await staticConfig(defaultStaticConfigArgs(creator.address)),
          tokenXMint,
          tokenYMint,
          creator: creator.address,
          payer,
          poolCreatorAuthority: creator,
          initialSqrtPrice: SQRT_PRICE_ONE,
        });
      await sendTransaction(svm, instructions, payer);

      const poolState = await client.state.fetchPool(pool);
      expect(poolState.poolType).toBe(PoolType.Static);
    });

    it("initializes a pool when token x has a token badge", async () => {
      const badgeMint = await createToken2022WithFreeze(svm, payer);
      const tokenBadgeX = await createTokenBadge(svm, {
        tokenMint: badgeMint,
        signer: registryOperator,
        payer,
      });
      expect((await client.state.fetchTokenBadge(tokenBadgeX)).tokenMint).toBe(
        badgeMint,
      );
      const { instructions, pool } =
        await client.pool.initializePoolWithStaticConfig({
          config: await staticConfig(),
          tokenXMint: badgeMint,
          tokenYMint: await createToken(svm, payer),
          creator: creator.address,
          payer,
          initialSqrtPrice: SQRT_PRICE_ONE,
          tokenXProgram: TOKEN_2022_PROGRAM_ADDRESS,
          tokenBadgeX,
        });
      await sendTransaction(svm, instructions, payer);

      const poolState = await client.state.fetchPool(pool);
      expect(poolState.poolType).toBe(PoolType.Static);
      expect(poolState.tokenXMint).toBe(badgeMint);
      expect(poolState.tokenXFlag).toBe(TokenProgramFlags.TokenProgram2022);
    });
  });

  describe("dynamic config", () => {
    it("initializes a pool from a dynamic config", async () => {
      const config = await dynamicConfig();
      const { instructions, pool, oracle, reserveX, reserveY } =
        await client.pool.initializePoolWithDynamicConfig({
          config,
          poolCreatorAuthority: creator,
          tokenXMint,
          tokenYMint,
          creator: creator.address,
          payer,
          parameters: defaultDynamicPoolParameters(SQRT_PRICE_ONE),
        });

      await sendTransaction(svm, instructions, payer);

      expect(pool).toBe(await derivePool(config, tokenXMint, tokenYMint));
      expect(oracle).toBe(await deriveOracle(pool));
      expect(reserveX).toBe(await deriveReserve(tokenXMint, pool));
      expect(reserveY).toBe(await deriveReserve(tokenYMint, pool));
      expect(accountExists(svm, oracle)).toBe(true);

      const poolState = await client.state.fetchPool(pool);
      expect(poolState.poolType).toBe(PoolType.Dynamic);
      expect(poolState.tokenXMint).toBe(tokenXMint);
      expect(poolState.tokenYMint).toBe(tokenYMint);
      expect(poolState.tickSpacing).toBe(1);
    });

    it("initializes pools from the bps base fee builders", async () => {
      const marketCap = {
        startingBaseFeeBps: 1000,
        endingBaseFeeBps: 25,
        numberOfPeriod: 50,
        priceMultiple: 100,
        schedulerExpirationDuration: 86_400,
      };
      const cases: [string, BaseFeeBpsParams][] = [
        ["fixed", { baseFeeMode: BaseFeeMode.Fixed, feeBps: 25 }],
        [
          "time linear",
          {
            baseFeeMode: BaseFeeMode.TimeSchedulerLinear,
            startingBaseFeeBps: 5000,
            endingBaseFeeBps: 100,
            numberOfPeriod: 10,
            totalDuration: 3600,
          },
        ],
        [
          "time exponential ending at 1 bps",
          {
            baseFeeMode: BaseFeeMode.TimeSchedulerExponential,
            startingBaseFeeBps: 100,
            endingBaseFeeBps: 1,
            numberOfPeriod: 50,
            totalDuration: 3600,
          },
        ],
        [
          "market cap linear",
          { baseFeeMode: BaseFeeMode.MarketCapSchedulerLinear, ...marketCap },
        ],
        [
          "market cap exponential between both fee bounds",
          {
            baseFeeMode: BaseFeeMode.MarketCapSchedulerExponential,
            startingBaseFeeBps: 9900,
            endingBaseFeeBps: 1,
            numberOfPeriod: 100,
            priceMultiple: 1000,
            schedulerExpirationDuration: 86_400,
          },
        ],
      ];

      for (const [label, params] of cases) {
        const baseFeeParameter = baseFeeParameters(params);
        const { instructions, pool } =
          await client.pool.initializePoolWithDynamicConfig({
            config: await dynamicConfig(),
            poolCreatorAuthority: creator,
            tokenXMint,
            tokenYMint,
            creator: creator.address,
            payer,
            parameters: {
              ...defaultDynamicPoolParameters(SQRT_PRICE_ONE),
              poolFees: { baseFeeParameter, dynamicFeeParameter: null },
            },
          });
        await sendTransaction(svm, instructions, payer);

        const { baseFee } = (await client.state.fetchPool(pool)).feeConfig;
        expect(baseFee.baseFeeMode, label).toBe(baseFeeParameter.baseFeeMode);
        expect(Array.from(baseFee.data), label).toEqual(
          Array.from(baseFeeParameter.data),
        );
      }
    });

    it("initializes a pool when token x has a token badge", async () => {
      const badgeMint = await createToken2022WithFreeze(svm, payer);
      const tokenBadgeX = await createTokenBadge(svm, {
        tokenMint: badgeMint,
        signer: registryOperator,
        payer,
      });
      const { instructions, pool } =
        await client.pool.initializePoolWithDynamicConfig({
          config: await dynamicConfig(),
          poolCreatorAuthority: creator,
          tokenXMint: badgeMint,
          tokenYMint: await createToken(svm, payer),
          creator: creator.address,
          payer,
          parameters: defaultDynamicPoolParameters(SQRT_PRICE_ONE),
          tokenXProgram: TOKEN_2022_PROGRAM_ADDRESS,
          tokenBadgeX,
        });
      await sendTransaction(svm, instructions, payer);

      const poolState = await client.state.fetchPool(pool);
      expect(poolState.poolType).toBe(PoolType.Dynamic);
      expect(poolState.tokenXMint).toBe(badgeMint);
      expect(poolState.tokenXFlag).toBe(TokenProgramFlags.TokenProgram2022);
    });

    it("rejects an unknown activation type and a fractional tick spacing", async () => {
      const config = await dynamicConfig();
      for (const [overrides, code] of [
        [{ activationType: 255 }, PoolErrorCode.InvalidActivationType],
        [{ tickSpacing: 1.5 }, PoolErrorCode.InvalidParameters],
      ] as const) {
        await expect(
          client.pool.initializePoolWithDynamicConfig({
            config,
            poolCreatorAuthority: creator,
            tokenXMint,
            tokenYMint,
            creator: creator.address,
            payer,
            parameters: {
              ...defaultDynamicPoolParameters(SQRT_PRICE_ONE),
              ...overrides,
            },
          }),
        ).rejects.toMatchObject({ code });
      }
    });

    it("requires a token badge for OnlyY when token y is not wrapped SOL or USDC", async () => {
      const config = await dynamicConfig();
      const params = {
        config,
        poolCreatorAuthority: creator,
        tokenXMint,
        tokenYMint,
        creator: creator.address,
        payer,
        parameters: {
          ...defaultDynamicPoolParameters(SQRT_PRICE_ONE),
          collectFeeMode: CollectFeeMode.OnlyY,
        },
      };

      await expect(
        client.pool.initializePoolWithDynamicConfig(params),
      ).rejects.toMatchObject({ code: PoolErrorCode.InvalidTokenBadge });

      const { instructions } =
        await client.pool.initializePoolWithDynamicConfig({
          ...params,
          tokenBadgeY: (await generateKeyPairSigner()).address,
        });
      expect(instructions).toHaveLength(1);
    });
  });

  describe("activation access", () => {
    it("gates open, add, and swap until the time-based points", async () => {
      warpToTime(svm, 1_700_000_000n);
      const current = Number(svm.getClock().unixTimestamp);
      const addLiquidityPoint = current + 30;
      const swapPoint = current + 60;
      const removeLiquidityPoint = current + 90;

      const parameters = defaultDynamicPoolParameters(SQRT_PRICE_ONE);
      parameters.extensions = encodePoolExtensions([
        PoolExtension.ActivationAccess,
      ]);
      parameters.activationType = ActivationType.Timestamp;
      parameters.activationPoint = BigInt(swapPoint);
      parameters.poolActivation = {
        whitelistedSwap: DEFAULT_ADDRESS,
        whitelistedAddLiquidity: DEFAULT_ADDRESS,
        whitelistedRemoveLiquidity: DEFAULT_ADDRESS,
        activations: [
          openActivationParameters(),
          timeBasedActivationParameters({
            swapPoint: BigInt(swapPoint),
            addLiquidityPoint: BigInt(addLiquidityPoint),
            removeLiquidityPoint: BigInt(removeLiquidityPoint),
          }),
        ],
      };

      const { instructions, pool } =
        await client.pool.initializePoolWithDynamicConfig({
          config: await dynamicConfig(),
          poolCreatorAuthority: creator,
          tokenXMint,
          tokenYMint,
          creator: creator.address,
          payer,
          parameters,
        });
      await sendTransaction(svm, instructions, payer);

      const { extensions } = await client.state.fetchPoolWithExtensions(pool);
      expect(extensions.activation).toBeDefined();
      expect(extensions.activation?.activations[1].activationMode).toBe(
        ActivationMode.TimeBased,
      );

      const gatedNft = await generateKeyPairSigner();
      const gated = await client.position.openPosition({
        pool,
        owner: creator.address,
        payer,
        nftMint: gatedNft,
        tickRanges: [{ tickLowerId: -128, tickUpperId: 128 }],
      });
      await sendTransactionExpectingError(
        svm,
        gated.instructions,
        payer,
        "InvalidActivationAccess",
      );

      warpToTime(svm, BigInt(addLiquidityPoint));
      const opened = await openPosition(svm, client, {
        pool,
        owner: creator.address,
        payer,
        tickRanges: [{ tickLowerId: -128, tickUpperId: 128 }],
      });
      await addLiquidity(svm, client, {
        pool,
        nftMint: opened.nftMint,
        signer: creator,
        tokenXMint,
        tokenYMint,
        userTokenX: await mintSplTokenTo(
          svm,
          payer,
          tokenXMint,
          creator.address,
        ),
        userTokenY: await mintSplTokenTo(
          svm,
          payer,
          tokenYMint,
          creator.address,
        ),
        tickRanges: [{ tickLowerId: -128, tickUpperId: 128 }],
        deposits: [
          {
            positionIndex: 0,
            maxTokenX: 50_000n,
            maxTokenY: 50_000n,
          },
        ],
      });

      const swapperTokenX = await mintSplTokenTo(
        svm,
        payer,
        tokenXMint,
        payer.address,
      );
      const swapperTokenY = await mintSplTokenTo(
        svm,
        payer,
        tokenYMint,
        payer.address,
      );
      const inputAmount = 1_000n;
      const { instructions: swapInstructions } = await client.pool.swap({
        pool,
        tokenXMint,
        tokenYMint,
        userTokenIn: swapperTokenY,
        userTokenOut: swapperTokenX,
        user: payer,
        swapForY: false,
        parameters: {
          inputAmount,
          minimumOutputAmount: 0n,
        },
        tickArrays: (
          await tickArraysForSwap({
            pool,
            poolState: await client.state.fetchPool(pool),
            swapForY: false,
          })
        ).tickArrays,
      });
      await sendTransactionExpectingError(
        svm,
        swapInstructions,
        payer,
        "InvalidActivationAccess",
      );

      warpToTime(svm, BigInt(swapPoint));
      const reserveY = await deriveReserve(tokenYMint, pool);
      const reserveYBefore = getTokenAmount(svm, reserveY);
      await swap(svm, client, {
        pool,
        user: payer,
        tokenXMint,
        tokenYMint,
        userTokenIn: swapperTokenY,
        userTokenOut: swapperTokenX,
        inputAmount,
      });
      expect(getTokenAmount(svm, reserveY) - reserveYBefore).toBe(inputAmount);
    });

    it("initializes a bonding-curve activation pool and rejects a position from a non-whitelisted owner", async () => {
      const parameters = defaultDynamicPoolParameters(SQRT_PRICE_ONE);
      parameters.extensions = encodePoolExtensions([
        PoolExtension.ActivationAccess,
      ]);
      // A bonding curve needs a whitelisted depositor to seed the pool, or it
      // could never reach the target price that opens up public deposits.
      parameters.poolActivation = {
        whitelistedSwap: DEFAULT_ADDRESS,
        whitelistedAddLiquidity: creator.address,
        whitelistedRemoveLiquidity: DEFAULT_ADDRESS,
        activations: [
          openActivationParameters(),
          bondingCurveActivationParameters({ targetIncreaseBps: 10_005 }),
        ],
      };

      const { instructions, pool } =
        await client.pool.initializePoolWithDynamicConfig({
          config: await dynamicConfig(),
          poolCreatorAuthority: creator,
          tokenXMint,
          tokenYMint,
          creator: creator.address,
          payer,
          parameters,
        });
      await sendTransaction(svm, instructions, payer);

      const { extensions } = await client.state.fetchPoolWithExtensions(pool);
      expect(extensions.activation).toBeDefined();
      expect(extensions.activation?.activations[1].activationMode).toBe(
        ActivationMode.BondingCurve,
      );

      // `payer` is not the whitelisted depositor, so it stays gated until the
      // pool reaches the bonding-curve target.
      const gatedNft = await generateKeyPairSigner();
      const gated = await client.position.openPosition({
        pool,
        owner: payer.address,
        payer,
        nftMint: gatedNft,
        tickRanges: [{ tickLowerId: -20, tickUpperId: 20 }],
      });
      await sendTransactionExpectingError(
        svm,
        gated.instructions,
        payer,
        "InvalidActivationAccess",
      );
    });
  });

  it("initializes a dynamic pool with tick spacing 10 and collectFeeMode OnlyY", async () => {
    const parameters = defaultDynamicPoolParameters(SQRT_PRICE_ONE);
    parameters.tickSpacing = 10;
    parameters.collectFeeMode = CollectFeeMode.OnlyY;

    const tokenBadgeY = await createTokenBadge(svm, {
      tokenMint: tokenYMint,
      signer: registryOperator,
      payer,
    });

    const { instructions, pool } =
      await client.pool.initializePoolWithDynamicConfig({
        config: await dynamicConfig(),
        poolCreatorAuthority: creator,
        tokenXMint,
        tokenYMint,
        creator: creator.address,
        payer,
        parameters,
        tokenBadgeY,
      });
    await sendTransaction(svm, instructions, payer);

    const poolState = await client.state.fetchPool(pool);
    expect(poolState.tickSpacing).toBe(10);
    expect(poolState.collectFeeMode).toBe(CollectFeeMode.OnlyY);

    const tickRanges = [{ tickLowerId: -100, tickUpperId: 100 }];
    const opened = await openPosition(svm, client, {
      pool,
      owner: creator.address,
      payer,
      tickRanges,
    });
    await addLiquidity(svm, client, {
      pool,
      nftMint: opened.nftMint,
      signer: creator,
      tokenXMint,
      tokenYMint,
      userTokenX: await mintSplTokenTo(svm, payer, tokenXMint, creator.address),
      userTokenY: await mintSplTokenTo(svm, payer, tokenYMint, creator.address),
      tickRanges,
      deposits: [
        {
          positionIndex: 0,
          maxTokenX: 50_000n,
          maxTokenY: 50_000n,
        },
      ],
    });
    const [position] = await client.state.decodePositions(opened.position);
    expect(position.unlockedLiquidity).toBe(
      getLiquidityFromAmounts({
        maxTokenX: 50_000n,
        maxTokenY: 50_000n,
        ...tickRanges[0],
        tickCurrentId: poolState.tickCurrentId,
        currentSqrtPrice: poolState.sqrtPrice,
      }),
    );
  });

  describe("launch pool", () => {
    it("initializes a launch pool when the payer owns both tokens", async () => {
      const { instructions, pool, oracle, reserveX, reserveY } =
        await client.pool.initializeLaunchPool({
          tokenXMint,
          tokenYMint,
          creator: creator.address,
          payer,
          parameters: defaultDynamicPoolParameters(SQRT_PRICE_ONE),
          userTokenX,
          userTokenY,
        });

      await sendTransaction(svm, instructions, payer);

      expect(pool).toBe(await deriveLaunchPool(tokenXMint, tokenYMint));
      expect(oracle).toBe(await deriveOracle(pool));
      expect(reserveX).toBe(await deriveReserve(tokenXMint, pool));
      expect(reserveY).toBe(await deriveReserve(tokenYMint, pool));
      expect(accountExists(svm, oracle)).toBe(true);

      const poolState = await client.state.fetchPool(pool);
      expect(poolState.poolType).toBe(PoolType.LaunchPool);
      expect(poolState.tokenXMint).toBe(tokenXMint);
      expect(poolState.tokenYMint).toBe(tokenYMint);
    });
  });
});
