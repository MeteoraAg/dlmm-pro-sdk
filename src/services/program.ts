import {
  fetchEncodedAccounts,
  type AccountMeta,
  type Address,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import {
  getCreateAssociatedTokenIdempotentInstruction,
  getTokenDecoder,
} from "@solana-program/token-2022";
import type { DlmmProClientContext } from "../dlmm_pro";
import {
  getRefreshFeesAndRewardsInstruction,
  type Pool,
  type RemainingAccountsInfo,
  type TickArrayBitmapExtension,
  type TickRange,
} from "../generated";
import {
  readClock,
  transferFeeMintReader,
  type DlmmProRpc,
  type TransferFeeMintReader,
} from "../helpers/account_reads";
import {
  deriveEventAuthority,
  deriveOracle,
  derivePoolAuthority,
  derivePosition,
  deriveReserve,
  deriveTickArrayBitmapExtension,
} from "../helpers/pda";
import { withRemainingAccounts } from "../helpers/remaining_accounts";
import { tickArrayRemainingAccounts } from "../helpers/tick_array";
import {
  findAssociatedTokenAccount,
  getTokenProgram,
  isNativeSol,
  readTokenAccountMint,
  resolveTokenProgram,
  unwrapSOLInstruction,
  wrapSOLInstruction,
} from "../helpers/token";
import {
  resolveInstructionHooks,
  type TransferHookLeg,
} from "../helpers/transfer_hook";
import { tickArraysForSwap, type QuoteExactInParams } from "../quote";
import type { DecodedPoolExtensions } from "../types";
import type { StateService } from "./state";

type ProgramAccounts = {
  poolAuthority: Address;
  eventAuthority: Address;
  program: Address;
};

type SwapAccounts = ProgramAccounts & {
  pool: Address;
  reserveX: Address;
  reserveY: Address;
  userTokenIn: Address;
  userTokenOut: Address;
  referral?: Address;
  tokenXMint: Address;
  tokenYMint: Address;
  oracle: Address;
  user: TransactionSigner;
  tokenXProgram: Address;
  tokenYProgram: Address;
};

export class DlmmProProgram {
  protected readonly rpc: DlmmProRpc;
  protected readonly programAddress: Address;
  protected readonly state: StateService;
  private derivedProgramAccounts?: Promise<ProgramAccounts>;

  constructor(client: DlmmProClientContext) {
    this.rpc = client.rpc;
    this.programAddress = client.programAddress;
    this.state = client.state;
  }

  /** The accounts every instruction takes that depend only on the program, derived once. */
  protected programAccounts(): Promise<ProgramAccounts> {
    this.derivedProgramAccounts ??= Promise.all([
      derivePoolAuthority(this.programAddress),
      deriveEventAuthority(this.programAddress),
    ]).then(([poolAuthority, eventAuthority]) => ({
      poolAuthority,
      eventAuthority,
      program: this.programAddress,
    }));
    return this.derivedProgramAccounts;
  }

  /** Each token's `account`, or the owner's associated token account. */
  protected resolveTokenAccounts(
    owner: Address,
    tokens: readonly {
      mint: Address;
      tokenProgram: Address;
      account?: Address;
    }[],
  ): Promise<Address[]> {
    return Promise.all(
      tokens.map(
        (token) =>
          token.account ??
          findAssociatedTokenAccount(token.mint, owner, token.tokenProgram),
      ),
    );
  }

  /**
   * The instructions that prepare the accounts `resolveTokenAccounts` returns.
   * Associated token accounts are created when missing. Native SOL in the
   * owner's wrapped SOL account is topped up to `wrapAmount` before and closed
   * after, both of which need the owner to sign.
   */
  protected async prepareTokenAccounts(params: {
    payer: TransactionSigner;
    /** An address when the owner does not sign: a delegate withdrawing to the owner leaves wrapped SOL in place. */
    owner: TransactionSigner | Address;
    tokens: readonly {
      mint: Address;
      tokenProgram: Address;
      account?: Address;
      wrapAmount?: bigint | null;
    }[];
  }): Promise<{
    preInstructions: Instruction[];
    postInstructions: Instruction[];
  }> {
    const [owner, ownerSigner] =
      typeof params.owner === "string"
        ? [params.owner, null]
        : [params.owner.address, params.owner];
    const tokens = await Promise.all(
      params.tokens.map(async (token) => {
        const ata = await findAssociatedTokenAccount(
          token.mint,
          owner,
          token.tokenProgram,
        );
        const account = token.account ?? ata;
        return { ...token, account, isAta: account === ata };
      }),
    );
    const atas = tokens.filter((token) => token.isAta);
    const ataAccounts =
      atas.length === 0
        ? []
        : await fetchEncodedAccounts(
            this.rpc,
            atas.map((token) => token.account),
          );

    const preInstructions: Instruction[] = [];
    const postInstructions: Instruction[] = [];
    for (const [index, token] of atas.entries()) {
      const account = ataAccounts[index];
      // An address that only received lamports is not a token account yet.
      const isCreated =
        account.exists && account.programAddress === token.tokenProgram;
      // A builder earlier in the same transaction may have closed wrapped SOL.
      if (!isCreated || isNativeSol(token.mint)) {
        preInstructions.push(
          getCreateAssociatedTokenIdempotentInstruction({
            payer: params.payer,
            ata: token.account,
            owner,
            mint: token.mint,
            tokenProgram: token.tokenProgram,
          }),
        );
      }
      if (!isNativeSol(token.mint) || !ownerSigner) {
        continue;
      }
      const balance = isCreated
        ? getTokenDecoder().decode(account.data).amount
        : 0n;
      const wanted = token.wrapAmount ?? 0n;
      if (wanted > balance) {
        preInstructions.push(
          ...wrapSOLInstruction(ownerSigner, token.account, wanted - balance),
        );
      }
      postInstructions.push(await unwrapSOLInstruction(ownerSigner));
    }
    return { preInstructions, postInstructions };
  }

  protected async tokenProgramFor(
    mint: Address,
    explicit?: Address,
  ): Promise<Address> {
    return explicit ?? resolveTokenProgram(this.rpc, mint);
  }

  protected async referralHook(
    pool: Address,
    referral: Address | null | undefined,
    metas: AccountMeta[] | undefined,
  ): Promise<{ metas?: AccountMeta[]; leg?: TransferHookLeg }> {
    if (!referral || metas !== undefined) {
      return { metas };
    }
    const mint = await readTokenAccountMint(this.rpc, referral);
    const [source, { poolAuthority }] = await Promise.all([
      deriveReserve(mint, pool, this.programAddress),
      this.programAccounts(),
    ]);
    return {
      leg: { mint, source, destination: referral, authority: poolAuthority },
    };
  }

  /**
   * Token accounts, transfer hooks and accounts of a swap on a pool already
   * read, without the tick arrays and their bitmap extension.
   */
  protected async swapAccounts(
    params: {
      pool: Address;
      tokenXMint: Address;
      tokenYMint: Address;
      user: TransactionSigner;
      /** Pays for a missing associated token account; defaults to the user. */
      payer?: TransactionSigner;
      swapForY: boolean;
      /** Native SOL the input account is topped up to. */
      wrapAmount: bigint;
      userTokenIn?: Address;
      userTokenOut?: Address;
      tokenXProgram?: Address;
      tokenYProgram?: Address;
      referral?: Address | null;
      transferHookX?: AccountMeta[];
      transferHookY?: AccountMeta[];
      /** What `referralHook` resolved for the referral account. */
      referralHook?: { metas?: AccountMeta[]; leg?: TransferHookLeg };
      /** Shares the builder's mint reads with the hooks. */
      readMint?: TransferFeeMintReader;
    },
    pool: Pool,
  ): Promise<{
    preInstructions: Instruction[];
    postInstructions: Instruction[];
    remainingAccountsInfo: RemainingAccountsInfo;
    remainingAccounts: AccountMeta[];
    accounts: SwapAccounts;
  }> {
    const [programAccounts, reserveX, reserveY, oracle] = await Promise.all([
      this.programAccounts(),
      deriveReserve(params.tokenXMint, params.pool, this.programAddress),
      deriveReserve(params.tokenYMint, params.pool, this.programAddress),
      deriveOracle(params.pool, this.programAddress),
    ]);
    const { poolAuthority } = programAccounts;
    const user = params.user.address;
    const xIsInput = params.swapForY;
    const tokenXProgram =
      params.tokenXProgram ?? getTokenProgram(pool.tokenXFlag);
    const tokenYProgram =
      params.tokenYProgram ?? getTokenProgram(pool.tokenYFlag);
    const tokens = [
      {
        mint: xIsInput ? params.tokenXMint : params.tokenYMint,
        tokenProgram: xIsInput ? tokenXProgram : tokenYProgram,
        account: params.userTokenIn,
        wrapAmount: params.wrapAmount,
      },
      {
        mint: xIsInput ? params.tokenYMint : params.tokenXMint,
        tokenProgram: xIsInput ? tokenYProgram : tokenXProgram,
        account: params.userTokenOut,
      },
    ];
    const [userTokenIn, userTokenOut] = await this.resolveTokenAccounts(
      user,
      tokens,
    );
    const [{ preInstructions, postInstructions }, hooks] = await Promise.all([
      this.prepareTokenAccounts({
        payer: params.payer ?? params.user,
        owner: params.user,
        tokens,
      }),
      resolveInstructionHooks(
        this.rpc,
        {
          transferHookX: {
            metas: params.transferHookX,
            leg: {
              mint: params.tokenXMint,
              source: xIsInput ? userTokenIn : reserveX,
              destination: xIsInput ? reserveX : userTokenOut,
              authority: xIsInput ? user : poolAuthority,
              recipient: xIsInput ? undefined : user,
            },
          },
          transferHookY: {
            metas: params.transferHookY,
            leg: {
              mint: params.tokenYMint,
              source: xIsInput ? reserveY : userTokenIn,
              destination: xIsInput ? userTokenOut : reserveY,
              authority: xIsInput ? poolAuthority : user,
              recipient: xIsInput ? user : undefined,
            },
          },
          transferHookReferral: params.referralHook ?? {},
        },
        params.readMint,
      ),
    ]);

    return {
      preInstructions,
      postInstructions,
      remainingAccountsInfo: hooks.remainingAccountsInfo,
      remainingAccounts: hooks.remainingAccounts,
      accounts: {
        ...programAccounts,
        pool: params.pool,
        reserveX,
        reserveY,
        userTokenIn,
        userTokenOut,
        referral: params.referral ?? undefined,
        tokenXMint: params.tokenXMint,
        tokenYMint: params.tokenYMint,
        oracle,
        user: params.user,
        tokenXProgram,
        tokenYProgram,
      },
    };
  }

  /**
   * The inputs of a swap quote on a pool already read, with the tick arrays
   * and bitmap extension to pass to the swap.
   */
  protected async fetchQuoteParams(
    params: {
      pool: Address;
      inputAmount: bigint;
      swapForY: boolean;
      tickIdLimit?: number | null;
      hasReferral?: boolean;
      swapper?: Address | null;
      maxTickArrays?: number;
    },
    poolAccounts: {
      pool: Pool;
      extensions: DecodedPoolExtensions;
      tickArrayBitmapExtension: TickArrayBitmapExtension | null;
    },
  ): Promise<{
    quoteParams: QuoteExactInParams;
    tickArrays: Address[];
    tickArrayBitmapExtension: Address | null;
  }> {
    const { swapForY } = params;
    const {
      pool,
      extensions,
      tickArrayBitmapExtension: extensionState,
    } = poolAccounts;
    const readMint = transferFeeMintReader(this.rpc);
    const selection = await tickArraysForSwap({
      pool: params.pool,
      poolState: pool,
      extensionState,
      swapForY,
      tickIdLimit: params.tickIdLimit,
      maxTickArrays: params.maxTickArrays,
      programAddress: this.programAddress,
    });
    const [tickArrays, inputMint, outputMint, clock, tickArrayBitmapExtension] =
      await Promise.all([
        this.state.fetchTickArraysWithTicks(selection.tickArrays, {
          withReward: extensions.rewards !== undefined,
        }),
        readMint(swapForY ? pool.tokenXMint : pool.tokenYMint),
        readMint(swapForY ? pool.tokenYMint : pool.tokenXMint),
        readClock(this.rpc),
        selection.requiresBitmapExtension
          ? deriveTickArrayBitmapExtension(params.pool, this.programAddress)
          : null,
      ]);

    return {
      quoteParams: {
        poolAddress: params.pool,
        pool,
        poolActivation: extensions.activation ?? null,
        tickArrays: tickArrays.map(({ tickArray, ticks }) => ({
          pool: tickArray.pool,
          tickIndex: tickArray.tickIndex,
          ticks,
        })),
        bitmapExtension: extensionState,
        inputAmount: params.inputAmount,
        swapForY,
        hasReferral: params.hasReferral ?? false,
        swapper: params.swapper ?? null,
        currentSlot: clock.slot,
        currentTimestamp: clock.timestamp,
        epoch: clock.epoch,
        inputMint,
        outputMint,
      },
      tickArrays: selection.tickArrays,
      tickArrayBitmapExtension,
    };
  }

  protected async refreshFeesAndRewardsIx(params: {
    pool: Address;
    nftMint: Address;
    nftAccount: Address;
    signer: TransactionSigner;
    bitmap: bigint;
    tickRanges: TickRange[];
    tickSpacing: number;
  }): Promise<Instruction> {
    const [programAccounts, position, remainingAccounts] = await Promise.all([
      this.programAccounts(),
      derivePosition(params.nftMint, this.programAddress),
      // Slots without liquidity are skipped before their ticks are read.
      params.tickRanges.length === 0
        ? []
        : tickArrayRemainingAccounts(
            params.pool,
            params.tickRanges,
            params.tickSpacing,
            false,
            this.programAddress,
          ),
    ]);
    return withRemainingAccounts(
      getRefreshFeesAndRewardsInstruction(
        {
          ...programAccounts,
          pool: params.pool,
          position,
          nftAccount: params.nftAccount,
          signer: params.signer,
          bitmap: params.bitmap,
        },
        { programAddress: this.programAddress },
      ),
      remainingAccounts,
    );
  }
}
