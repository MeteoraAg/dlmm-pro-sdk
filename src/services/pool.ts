import {
  addSignersToInstruction,
  upgradeRoleToSigner,
  type AccountMeta,
  type Address,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import { DEFAULT_ADDRESS, MAX_BASIS_POINT } from "../constants";
import { PoolError } from "../errors";
import {
  getClaimPartnerFeeInstruction,
  getIncreaseOracleLengthInstruction,
  getInitializeLaunchPoolInstruction,
  getInitializePoolWithDynamicConfigInstruction,
  getInitializePoolWithStaticConfigInstruction,
  getInitializeTickArrayInstruction,
  getInitializeTickBitmapExtensionInstruction,
  getSwapInstruction,
  getSwapPartialFillInstruction,
  type InitializePoolWithDynamicParameters,
  type SwapExactInParameters,
  type SwapPartialFillParameters,
} from "../generated";
import { readClock, transferFeeMintReader } from "../helpers/account_reads";
import {
  validateInitializePoolWithDynamicParameters,
  validatePoolInitializationWithCollectFeeMode,
} from "../helpers/initialize_pool";
import {
  deriveLaunchPool,
  deriveOracle,
  derivePool,
  deriveReserve,
  deriveTickArray,
  deriveTickArrayBitmapExtension,
} from "../helpers/pda";
import { withRemainingAccounts } from "../helpers/remaining_accounts";
import {
  overflowsDefaultTickArrayBitmap,
  tickArrayMetas,
  tickIndexFromId,
} from "../helpers/tick_array";
import {
  reserveTransferLegs,
  resolveInstructionHooks,
} from "../helpers/transfer_hook";
import {
  assertFeeLimit,
  assertNonZeroU16,
  assertTickIdLimit,
  assertU64,
} from "../helpers/validation";
import { getSqrtPriceFromTickId, tickIdFromSqrtPrice } from "../math/tick_math";
import {
  calculateTransferFeeIncludedAmount,
  quoteExactIn,
  quotePartialFill,
  tickArraysForSwap,
  type QuoteExactInResult,
  type QuotePartialFillResult,
} from "../quote";
import type { NullableOptions } from "../types";
import { DlmmProProgram } from "./program";

export type InitializePoolAccounts = {
  pool: Address;
  oracle: Address;
  reserveX: Address;
  reserveY: Address;
  tickArrayBitmapExtension: Address | null;
  tokenXProgram: Address;
  tokenYProgram: Address;
  tokenBadgeX: Address | null;
  tokenBadgeY: Address | null;
};

export type InitializePoolResult = InitializePoolAccounts & {
  instructions: Instruction[];
};

export type QuoteExactInRequest = {
  pool: Address;
  /** Input amount before the input mint's transfer fee. */
  inputAmount: bigint;
  swapForY: boolean;
  hasReferral?: boolean;
  /** The swapping wallet, for the whitelisted-swap bypass pre-activation. */
  swapper?: Address | null;
  maxTickArrays?: number;
};

export type QuotePartialFillRequest = QuoteExactInRequest & {
  /**
   * Tick id the price must not move past, in `MIN_TICK_ID..=MAX_TICK_ID`.
   * `null` fills as far as the tick arrays reach.
   */
  tickIdLimit: number | null;
};

type QuotedSwapAccounts = {
  /** Tick arrays to pass to the swap instruction, already in traversal order. */
  tickArrays: Address[];
  /** Bitmap extension account to pass to the swap instruction, when needed. */
  tickArrayBitmapExtension: Address | null;
};

export type QuoteExactInResponse = QuotedSwapAccounts & {
  quote: QuoteExactInResult;
};

export type QuotePartialFillResponse = QuotedSwapAccounts & {
  quote: QuotePartialFillResult;
};

export type SwapParams = {
  pool: Address;
  tokenXMint: Address;
  tokenYMint: Address;
  /** Defaults to the user's associated token account, created when missing. */
  userTokenIn?: Address;
  /** Defaults to the user's associated token account, created when missing. */
  userTokenOut?: Address;
  user: TransactionSigner;
  swapForY: boolean;
  /** In the program's traversal order — take these from the quote. */
  tickArrays: Address[];
  parameters: SwapExactInParameters;
  tokenXProgram?: Address;
  tokenYProgram?: Address;
  /** Defaults to the extension when the pool has one. */
  tickArrayBitmapExtension?: Address | null;
  referral?: Address | null;
  transferHookX?: AccountMeta[];
  transferHookY?: AccountMeta[];
  transferHookReferral?: AccountMeta[];
};

export type SwapPartialFillParams = Omit<SwapParams, "parameters"> & {
  parameters: NullableOptions<SwapPartialFillParameters>;
};

type InitializePoolAccountParams = {
  tokenXMint: Address;
  tokenYMint: Address;
  tokenXProgram?: Address;
  tokenYProgram?: Address;
  tokenBadgeX?: Address | null;
  tokenBadgeY?: Address | null;
  tickArrayBitmapExtension?: Address | null;
};

export type InitializePoolWithStaticConfigParams = {
  config: Address;
  tokenXMint: Address;
  tokenYMint: Address;
  creator: Address;
  payer: TransactionSigner;
  /** The authority the config names, when it names one. */
  poolCreatorAuthority?: TransactionSigner;
  initialSqrtPrice: bigint;
  tokenXProgram?: Address;
  tokenYProgram?: Address;
  tokenBadgeX?: Address | null;
  tokenBadgeY?: Address | null;
  tickArrayBitmapExtension?: Address | null;
};

export type InitializePoolWithDynamicConfigParams = {
  config: Address;
  poolCreatorAuthority: TransactionSigner;
  tokenXMint: Address;
  tokenYMint: Address;
  creator: Address;
  payer: TransactionSigner;
  parameters: NullableOptions<InitializePoolWithDynamicParameters>;
  tokenXProgram?: Address;
  tokenYProgram?: Address;
  tokenBadgeX?: Address | null;
  tokenBadgeY?: Address | null;
  tickArrayBitmapExtension?: Address | null;
};

export type InitializeLaunchPoolParams = {
  tokenXMint: Address;
  tokenYMint: Address;
  creator: Address;
  payer: TransactionSigner;
  parameters: NullableOptions<InitializePoolWithDynamicParameters>;
  /** Payer's token X account. Defaults to its associated token account. */
  userTokenX?: Address;
  /** Payer's token Y account. Defaults to its associated token account. */
  userTokenY?: Address;
  tokenXProgram?: Address;
  tokenYProgram?: Address;
  tokenBadgeX?: Address | null;
  tokenBadgeY?: Address | null;
  tickArrayBitmapExtension?: Address | null;
};

/** Marks `address` as a signer of `instruction` and attaches `signer` when it is that address's. */
function withSigner(
  instruction: Instruction,
  address: Address,
  signer?: TransactionSigner,
): Instruction {
  const marked = {
    ...instruction,
    accounts: instruction.accounts?.map((account) =>
      account.address === address
        ? { ...account, role: upgradeRoleToSigner(account.role) }
        : account,
    ),
  };
  return signer ? addSignersToInstruction([signer], marked) : marked;
}

export class PoolService extends DlmmProProgram {
  /**
   * `swap` reverts when the quote's `amountLeft` is greater than zero;
   * `swapPartialFill` fills what it can. Pass accounts you already have to
   * `quoteExactIn`.
   */
  async quoteExactIn(
    params: QuoteExactInRequest,
  ): Promise<QuoteExactInResponse> {
    const poolAccounts = await this.state.fetchPoolAndTickArrayBitmapExtension(
      params.pool,
    );
    const { quoteParams, ...accounts } = await this.fetchQuoteParams(
      params,
      poolAccounts,
    );
    return { quote: quoteExactIn(quoteParams), ...accounts };
  }

  /** Pass accounts you already have to `quotePartialFill`. */
  async quotePartialFill(
    params: QuotePartialFillRequest,
  ): Promise<QuotePartialFillResponse> {
    const { tickIdLimit } = params;
    const poolAccounts = await this.state.fetchPoolAndTickArrayBitmapExtension(
      params.pool,
    );
    const { quoteParams, ...accounts } = await this.fetchQuoteParams(
      params,
      poolAccounts,
    );
    return {
      quote: quotePartialFill({ ...quoteParams, tickIdLimit }),
      ...accounts,
    };
  }

  /**
   * A non-default authority stored in the config must co-sign the
   * transaction: pass its signer as `poolCreatorAuthority`. Without it the
   * account is still marked as a signer, for a signature added later.
   */
  async initializePoolWithStaticConfig(
    params: InitializePoolWithStaticConfigParams,
  ): Promise<InitializePoolResult> {
    this.assertDistinctMints(params.tokenXMint, params.tokenYMint);
    const [staticConfig, tokenPrograms, programAccounts, pool] =
      await Promise.all([
        this.state.fetchStaticConfig(params.config),
        this.tokenPrograms(params),
        this.programAccounts(),
        derivePool(
          params.config,
          params.tokenXMint,
          params.tokenYMint,
          this.programAddress,
        ),
      ]);
    validatePoolInitializationWithCollectFeeMode(
      staticConfig.collectFeeMode,
      params.tokenYMint,
      params.tokenBadgeY,
    );

    const accounts = await this.initializePoolAccounts(
      pool,
      params,
      tokenPrograms,
      params.initialSqrtPrice,
      staticConfig.tickSpacing,
    );
    const { poolCreatorAuthority } = staticConfig;

    const instruction = getInitializePoolWithStaticConfigInstruction(
      {
        ...programAccounts,
        ...accounts,
        tickArrayBitmapExtension:
          accounts.tickArrayBitmapExtension ?? undefined,
        tokenBadgeX: accounts.tokenBadgeX ?? undefined,
        tokenBadgeY: accounts.tokenBadgeY ?? undefined,
        tokenXMint: params.tokenXMint,
        tokenYMint: params.tokenYMint,
        creator: params.creator,
        payer: params.payer,
        config: params.config,
        poolCreatorAuthority,
        initialSqrtPrice: params.initialSqrtPrice,
      },
      { programAddress: this.programAddress },
    );

    return {
      instructions: [
        poolCreatorAuthority === DEFAULT_ADDRESS
          ? instruction
          : withSigner(
              instruction,
              poolCreatorAuthority,
              params.poolCreatorAuthority,
            ),
      ],
      ...accounts,
    };
  }

  async initializePoolWithDynamicConfig(
    params: InitializePoolWithDynamicConfigParams,
  ): Promise<InitializePoolResult> {
    this.assertDistinctMints(params.tokenXMint, params.tokenYMint);
    const [tokenPrograms, programAccounts, pool] = await Promise.all([
      this.tokenPrograms(params),
      this.programAccounts(),
      derivePool(
        params.config,
        params.tokenXMint,
        params.tokenYMint,
        this.programAddress,
      ),
      validateInitializePoolWithDynamicParameters(this.rpc, params.parameters),
    ]);
    validatePoolInitializationWithCollectFeeMode(
      params.parameters.collectFeeMode,
      params.tokenYMint,
      params.tokenBadgeY,
    );

    const accounts = await this.initializePoolAccounts(
      pool,
      params,
      tokenPrograms,
      params.parameters.initialSqrtPrice,
      params.parameters.tickSpacing,
    );

    const instruction = getInitializePoolWithDynamicConfigInstruction(
      {
        ...programAccounts,
        ...accounts,
        tickArrayBitmapExtension:
          accounts.tickArrayBitmapExtension ?? undefined,
        tokenBadgeX: accounts.tokenBadgeX ?? undefined,
        tokenBadgeY: accounts.tokenBadgeY ?? undefined,
        tokenXMint: params.tokenXMint,
        tokenYMint: params.tokenYMint,
        creator: params.creator,
        payer: params.payer,
        config: params.config,
        poolCreatorAuthority: params.poolCreatorAuthority,
        parameters: params.parameters,
      },
      { programAddress: this.programAddress },
    );

    return { instructions: [instruction], ...accounts };
  }

  async initializeLaunchPool(
    params: InitializeLaunchPoolParams,
  ): Promise<InitializePoolResult> {
    this.assertDistinctMints(params.tokenXMint, params.tokenYMint);
    const [tokenPrograms, programAccounts, pool] = await Promise.all([
      this.tokenPrograms(params),
      this.programAccounts(),
      deriveLaunchPool(
        params.tokenXMint,
        params.tokenYMint,
        this.programAddress,
      ),
      validateInitializePoolWithDynamicParameters(this.rpc, params.parameters),
    ]);
    validatePoolInitializationWithCollectFeeMode(
      params.parameters.collectFeeMode,
      params.tokenYMint,
      params.tokenBadgeY,
    );

    const accounts = await this.initializePoolAccounts(
      pool,
      params,
      tokenPrograms,
      params.parameters.initialSqrtPrice,
      params.parameters.tickSpacing,
    );
    // The program requires a non-zero balance in both accounts.
    const tokens = [
      {
        mint: params.tokenXMint,
        tokenProgram: accounts.tokenXProgram,
        account: params.userTokenX,
        wrapAmount: 1n,
      },
      {
        mint: params.tokenYMint,
        tokenProgram: accounts.tokenYProgram,
        account: params.userTokenY,
        wrapAmount: 1n,
      },
    ];
    const [[userTokenX, userTokenY], { preInstructions, postInstructions }] =
      await Promise.all([
        this.resolveTokenAccounts(params.payer.address, tokens),
        this.prepareTokenAccounts({
          payer: params.payer,
          owner: params.payer,
          tokens,
        }),
      ]);

    const instruction = getInitializeLaunchPoolInstruction(
      {
        ...programAccounts,
        ...accounts,
        tickArrayBitmapExtension:
          accounts.tickArrayBitmapExtension ?? undefined,
        tokenBadgeX: accounts.tokenBadgeX ?? undefined,
        tokenBadgeY: accounts.tokenBadgeY ?? undefined,
        tokenXMint: params.tokenXMint,
        tokenYMint: params.tokenYMint,
        creator: params.creator,
        payer: params.payer,
        userTokenX,
        userTokenY,
        parameters: params.parameters,
      },
      { programAddress: this.programAddress },
    );

    return {
      instructions: [...preInstructions, instruction, ...postInstructions],
      ...accounts,
    };
  }

  async initializeTickArray(params: {
    pool: Address;
    index: number;
    funder: TransactionSigner;
  }): Promise<{ instructions: Instruction[]; tickArray: Address }> {
    const [programAccounts, tickArray] = await Promise.all([
      this.programAccounts(),
      deriveTickArray(params.pool, params.index, this.programAddress),
    ]);
    const instruction = getInitializeTickArrayInstruction(
      {
        ...programAccounts,
        pool: params.pool,
        tickArray,
        funder: params.funder,
        index: params.index,
      },
      { programAddress: this.programAddress },
    );

    return { instructions: [instruction], tickArray };
  }

  async initializeTickBitmapExtension(params: {
    pool: Address;
    funder: TransactionSigner;
  }): Promise<{
    instructions: Instruction[];
    tickArrayBitmapExtension: Address;
  }> {
    const [{ poolAuthority }, tickArrayBitmapExtension] = await Promise.all([
      this.programAccounts(),
      deriveTickArrayBitmapExtension(params.pool, this.programAddress),
    ]);
    const instruction = getInitializeTickBitmapExtensionInstruction(
      {
        pool: params.pool,
        poolAuthority,
        tickArrayBitmapExtension,
        funder: params.funder,
      },
      { programAddress: this.programAddress },
    );

    return { instructions: [instruction], tickArrayBitmapExtension };
  }

  /**
   * Exact-in swap. The pool must consume all of `parameters.inputAmount` across
   * the supplied `tickArrays` or the program fails with
   * `NotConsumingFullAmountIn`, so pass the tick arrays from a quote whose
   * `amountLeft` is zero.
   */
  async swap(params: SwapParams): Promise<{ instructions: Instruction[] }> {
    this.assertSwapAmounts(params.parameters);
    const resolved = await this.resolveSwapAccounts(params);
    const instruction = getSwapInstruction(
      {
        ...resolved.accounts,
        parameters: params.parameters,
        remainingAccountsInfo: resolved.remainingAccountsInfo,
      },
      { programAddress: this.programAddress },
    );

    return {
      instructions: [
        ...resolved.preInstructions,
        withRemainingAccounts(instruction, resolved.remainingAccounts),
        ...resolved.postInstructions,
      ],
    };
  }

  /**
   * Swaps as much of `parameters.inputAmount` as the supplied `tickArrays`
   * fill without moving the price past `parameters.tickIdLimit`, and takes
   * only that from the user. The price ends on the limit's tick only when
   * every tick array with liquidity up to it is supplied, so read
   * `tickCurrentId` before placing a limit order there. `parameters.feeLimit`
   * applies only when some input is filled.
   */
  async swapPartialFill(
    params: SwapPartialFillParams,
  ): Promise<{ instructions: Instruction[] }> {
    const { parameters } = params;
    const { feeLimit } = parameters;
    this.assertSwapAmounts(parameters);
    assertTickIdLimit(parameters.tickIdLimit);
    assertFeeLimit(feeLimit);
    const resolved = await this.resolveSwapAccounts(params);
    const instruction = getSwapPartialFillInstruction(
      {
        ...resolved.accounts,
        parameters,
        remainingAccountsInfo: resolved.remainingAccountsInfo,
      },
      { programAddress: this.programAddress },
    );

    return {
      instructions: [
        ...resolved.preInstructions,
        withRemainingAccounts(instruction, resolved.remainingAccounts),
        ...resolved.postInstructions,
      ],
    };
  }

  /**
   * Moves the price to the sqrt price of `tickId` with a `swapPartialFill` of
   * the least input the program takes. A range without liquidity is crossed
   * for free and no token moves. Liquidity or a limit order on the way takes
   * that input and the price stops there, so quote the same limit with
   * `quotePartialFill` to see where it ends.
   */
  async syncPoolPrice(params: {
    pool: Address;
    user: TransactionSigner;
    /** In `MIN_TICK_ID..=MAX_TICK_ID`; need not be a multiple of the tick spacing. */
    tickId: number;
  }): Promise<{ instructions: Instruction[] }> {
    const sqrtPrice = getSqrtPriceFromTickId(params.tickId);
    const { pool, tickArrayBitmapExtension: extensionState } =
      await this.state.fetchPoolAndTickArrayBitmapExtension(params.pool);
    // On that price already, `tickCurrentId` is `tickId - 1` after a move down
    // and `tickId` after a move up. Swapping the same way again leaves the
    // pool as is.
    const swapForY =
      pool.sqrtPrice === sqrtPrice
        ? pool.tickCurrentId < params.tickId
        : pool.sqrtPrice > sqrtPrice;
    const readMint = transferFeeMintReader(this.rpc);
    const [
      inputMint,
      { epoch },
      resolved,
      { tickArrays },
      tickArrayBitmapExtension,
    ] = await Promise.all([
      readMint(swapForY ? pool.tokenXMint : pool.tokenYMint),
      readClock(this.rpc),
      this.swapAccounts(
        {
          pool: params.pool,
          tokenXMint: pool.tokenXMint,
          tokenYMint: pool.tokenYMint,
          user: params.user,
          swapForY,
          // Wrapped SOL has no transfer fee, so a SOL input is the one unit.
          wrapAmount: 1n,
          readMint,
        },
        pool,
      ),
      tickArraysForSwap({
        pool: params.pool,
        poolState: pool,
        extensionState,
        swapForY,
        tickIdLimit: params.tickId,
        programAddress: this.programAddress,
      }),
      extensionState
        ? deriveTickArrayBitmapExtension(params.pool, this.programAddress)
        : undefined,
    ]);
    const instruction = getSwapPartialFillInstruction(
      {
        ...resolved.accounts,
        tickArrayBitmapExtension,
        parameters: {
          // One unit has to reach the pool after the input mint's transfer fee.
          inputAmount: calculateTransferFeeIncludedAmount(inputMint, epoch, 1n)
            .amount,
          minimumOutputAmount: 0n,
          tickIdLimit: params.tickId,
          feeLimit: {
            // At 100% the fee on that unit is the mint's maximum fee.
            maxTransferFeeInputMintBps: MAX_BASIS_POINT - 1,
            maxTransferFeeOutputMintBps: null,
            maxTradingFeeNumerator: null,
          },
        },
        remainingAccountsInfo: resolved.remainingAccountsInfo,
      },
      { programAddress: this.programAddress },
    );

    return {
      instructions: [
        ...resolved.preInstructions,
        withRemainingAccounts(instruction, [
          ...resolved.remainingAccounts,
          ...tickArrayMetas(tickArrays),
        ]),
        ...resolved.postInstructions,
      ],
    };
  }

  private assertSwapAmounts(parameters: SwapExactInParameters): void {
    assertU64(parameters.inputAmount, "inputAmount");
    assertU64(parameters.minimumOutputAmount, "minimumOutputAmount");
    if (parameters.inputAmount === 0n) {
      throw PoolError.amountIsZero();
    }
  }

  private async resolveSwapAccounts(
    params: SwapParams | SwapPartialFillParams,
  ) {
    const [pool, referralHook] = await Promise.all([
      this.state.fetchPool(params.pool),
      this.referralHook(
        params.pool,
        params.referral,
        params.transferHookReferral,
      ),
    ]);
    const [resolved, tickArrayBitmapExtension] = await Promise.all([
      this.swapAccounts(
        { ...params, wrapAmount: params.parameters.inputAmount, referralHook },
        pool,
      ),
      params.tickArrayBitmapExtension !== undefined
        ? params.tickArrayBitmapExtension
        : pool.isBitmapExtensionInitialized === 1
          ? deriveTickArrayBitmapExtension(params.pool, this.programAddress)
          : null,
    ]);
    return {
      ...resolved,
      remainingAccounts: [
        ...resolved.remainingAccounts,
        ...tickArrayMetas(params.tickArrays),
      ],
      accounts: {
        ...resolved.accounts,
        tickArrayBitmapExtension: tickArrayBitmapExtension ?? undefined,
      },
    };
  }

  async increaseOracleLength(params: {
    pool: Address;
    payer: TransactionSigner;
    lengthToAdd: number;
  }): Promise<{ instructions: Instruction[]; oracle: Address }> {
    assertNonZeroU16(params.lengthToAdd, "lengthToAdd");

    const [programAccounts, oracle] = await Promise.all([
      this.programAccounts(),
      deriveOracle(params.pool, this.programAddress),
    ]);
    const instruction = getIncreaseOracleLengthInstruction(
      {
        ...programAccounts,
        oracle,
        payer: params.payer,
        lengthToAdd: params.lengthToAdd,
      },
      { programAddress: this.programAddress },
    );

    return { instructions: [instruction], oracle };
  }

  async claimPartnerFee(params: {
    pool: Address;
    tokenXMint: Address;
    tokenYMint: Address;
    /** Defaults to the signer's associated token account, created when missing. */
    receiverTokenX?: Address;
    /** Defaults to the signer's associated token account, created when missing. */
    receiverTokenY?: Address;
    signer: TransactionSigner;
    maxAmountX: bigint;
    maxAmountY: bigint;
    /** Minimum token X to receive after transfer fees; defaults to no minimum. */
    minAmountX?: bigint;
    /** Minimum token Y to receive after transfer fees; defaults to no minimum. */
    minAmountY?: bigint;
    tokenXProgram?: Address;
    tokenYProgram?: Address;
    transferHookX?: AccountMeta[];
    transferHookY?: AccountMeta[];
  }): Promise<{ instructions: Instruction[] }> {
    assertU64(params.maxAmountX, "maxAmountX");
    assertU64(params.maxAmountY, "maxAmountY");
    const minAmountX = params.minAmountX ?? 0n;
    const minAmountY = params.minAmountY ?? 0n;
    assertU64(minAmountX, "minAmountX");
    assertU64(minAmountY, "minAmountY");
    const [[tokenXProgram, tokenYProgram], programAccounts] = await Promise.all(
      [this.tokenPrograms(params), this.programAccounts()],
    );
    const tokens = [
      {
        mint: params.tokenXMint,
        tokenProgram: tokenXProgram,
        account: params.receiverTokenX,
      },
      {
        mint: params.tokenYMint,
        tokenProgram: tokenYProgram,
        account: params.receiverTokenY,
      },
    ];
    const [receiverTokenX, receiverTokenY] = await this.resolveTokenAccounts(
      params.signer.address,
      tokens,
    );
    const { reserveX, reserveY, transferHookX, transferHookY } =
      await reserveTransferLegs({
        pool: params.pool,
        tokenXMint: params.tokenXMint,
        tokenYMint: params.tokenYMint,
        userTokenX: receiverTokenX,
        userTokenY: receiverTokenY,
        authority: programAccounts.poolAuthority,
        user: params.signer.address,
        deposit: false,
        programAddress: this.programAddress,
      });
    const [{ preInstructions, postInstructions }, hooks] = await Promise.all([
      this.prepareTokenAccounts({
        payer: params.signer,
        owner: params.signer,
        tokens,
      }),
      resolveInstructionHooks(this.rpc, {
        transferHookX: { metas: params.transferHookX, leg: transferHookX },
        transferHookY: { metas: params.transferHookY, leg: transferHookY },
      }),
    ]);

    const instruction = getClaimPartnerFeeInstruction(
      {
        ...programAccounts,
        pool: params.pool,
        reserveX,
        reserveY,
        tokenXMint: params.tokenXMint,
        tokenYMint: params.tokenYMint,
        receiverTokenX,
        receiverTokenY,
        signer: params.signer,
        tokenXProgram,
        tokenYProgram,
        parameters: {
          maxAmountX: params.maxAmountX,
          maxAmountY: params.maxAmountY,
          minAmountX,
          minAmountY,
        },
        remainingAccountsInfo: hooks.remainingAccountsInfo,
      },
      { programAddress: this.programAddress },
    );

    return {
      instructions: [
        ...preInstructions,
        withRemainingAccounts(instruction, hooks.remainingAccounts),
        ...postInstructions,
      ],
    };
  }

  private assertDistinctMints(tokenXMint: Address, tokenYMint: Address) {
    if (tokenXMint === tokenYMint) {
      throw PoolError.invalidParameters(
        "tokenXMint and tokenYMint must differ",
      );
    }
  }

  private async initializePoolAccounts(
    pool: Address,
    params: InitializePoolAccountParams,
    [tokenXProgram, tokenYProgram]: [Address, Address],
    initialSqrtPrice: bigint,
    tickSpacing: number,
  ): Promise<InitializePoolAccounts> {
    // Required when the initial tick sits outside the pool's inline bitmap.
    const initialTickIndex = tickIndexFromId(
      tickIdFromSqrtPrice(initialSqrtPrice),
      tickSpacing,
    );
    const [oracle, reserveX, reserveY, tickArrayBitmapExtension] =
      await Promise.all([
        deriveOracle(pool, this.programAddress),
        deriveReserve(params.tokenXMint, pool, this.programAddress),
        deriveReserve(params.tokenYMint, pool, this.programAddress),
        params.tickArrayBitmapExtension ??
          (overflowsDefaultTickArrayBitmap(initialTickIndex)
            ? deriveTickArrayBitmapExtension(pool, this.programAddress)
            : null),
      ]);

    return {
      pool,
      oracle,
      reserveX,
      reserveY,
      tickArrayBitmapExtension,
      tokenXProgram,
      tokenYProgram,
      tokenBadgeX: params.tokenBadgeX ?? null,
      tokenBadgeY: params.tokenBadgeY ?? null,
    };
  }

  private tokenPrograms(params: {
    tokenXMint: Address;
    tokenYMint: Address;
    tokenXProgram?: Address;
    tokenYProgram?: Address;
  }): Promise<[Address, Address]> {
    return Promise.all([
      this.tokenProgramFor(params.tokenXMint, params.tokenXProgram),
      this.tokenProgramFor(params.tokenYMint, params.tokenYProgram),
    ]);
  }
}
