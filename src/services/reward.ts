import type {
  AccountMeta,
  Address,
  Instruction,
  TransactionSigner,
} from "@solana/kit";
import { CREATOR_REWARD_INDEX } from "../constants";
import {
  getClaimRewardInstruction,
  getInitializeRewardInstruction,
  getSetRewardEmissionInstruction,
  getUpdateRewardAuthorityInstruction,
  getWithdrawIneligibleRewardsInstruction,
  type SetRewardEmissionParameters,
  type TickRange,
} from "../generated";
import { positionIndexesFromBitmap } from "../helpers/liquidity";
import { derivePosition, deriveRewardVault } from "../helpers/pda";
import { withRemainingAccounts } from "../helpers/remaining_accounts";
import { calculateRewardAmount } from "../helpers/reward";
import { findNftAccount } from "../helpers/token";
import { resolveInstructionHooks } from "../helpers/transfer_hook";
import { assertU64, assertU128 } from "../helpers/validation";
import { Rounding, type NullableOptions } from "../types";
import { DlmmProProgram } from "./program";

export class RewardService extends DlmmProProgram {
  /** Reward slot `CREATOR_REWARD_INDEX`, signed by the pool creator. */
  async initializeReward(params: {
    pool: Address;
    rewardMint: Address;
    rewardAuthority: Address;
    creator: TransactionSigner;
    payer: TransactionSigner;
    tokenBadge?: Address | null;
    tokenProgram?: Address;
  }): Promise<{ instructions: Instruction[]; rewardVault: Address }> {
    const [rewardVault, tokenProgram, programAccounts] = await Promise.all([
      deriveRewardVault(params.pool, CREATOR_REWARD_INDEX, this.programAddress),
      this.tokenProgramFor(params.rewardMint, params.tokenProgram),
      this.programAccounts(),
    ]);

    const instruction = getInitializeRewardInstruction(
      {
        ...programAccounts,
        pool: params.pool,
        rewardVault,
        rewardMint: params.rewardMint,
        tokenBadge: params.tokenBadge ?? undefined,
        signer: params.creator,
        payer: params.payer,
        rewardAuthority: params.rewardAuthority,
        tokenProgram,
        index: CREATOR_REWARD_INDEX,
      },
      { programAddress: this.programAddress },
    );

    return { instructions: [instruction], rewardVault };
  }

  /** Reward slot `CREATOR_REWARD_INDEX`, signed by the pool creator. */
  async updateRewardAuthority(params: {
    pool: Address;
    creator: TransactionSigner;
    newAuthority: Address;
  }): Promise<{ instructions: Instruction[] }> {
    const instruction = getUpdateRewardAuthorityInstruction(
      {
        ...(await this.programAccounts()),
        pool: params.pool,
        signer: params.creator,
        newAuthority: params.newAuthority,
        index: CREATOR_REWARD_INDEX,
      },
      { programAddress: this.programAddress },
    );

    return { instructions: [instruction] };
  }

  async setRewardEmission(params: {
    pool: Address;
    rewardMint: Address;
    /** Defaults to the funder's associated token account. */
    funderTokenAccount?: Address;
    funder: TransactionSigner;
    authority: TransactionSigner;
    parameters: NullableOptions<SetRewardEmissionParameters>;
    tokenProgram?: Address;
    transferHookReward?: AccountMeta[];
  }): Promise<{ instructions: Instruction[]; rewardVault: Address }> {
    if (params.parameters.openTime !== null) {
      assertU64(params.parameters.openTime, "openTime");
    }
    assertU64(params.parameters.endTime, "endTime");
    assertU128(params.parameters.emissionPerSecond, "emissionPerSecond");
    assertU64(params.parameters.maxAmount, "maxAmount");
    const [rewardVault, tokenProgram, programAccounts] = await Promise.all([
      deriveRewardVault(
        params.pool,
        params.parameters.index,
        this.programAddress,
      ),
      this.tokenProgramFor(params.rewardMint, params.tokenProgram),
      this.programAccounts(),
    ]);
    const { openTime, endTime, emissionPerSecond, maxAmount } =
      params.parameters;
    const tokens = [
      {
        mint: params.rewardMint,
        tokenProgram,
        account: params.funderTokenAccount,
        // Without an open time the emission starts when the transaction lands, so its amount is not known yet.
        wrapAmount:
          openTime === null
            ? maxAmount
            : calculateRewardAmount(
                endTime - openTime,
                emissionPerSecond,
                Rounding.Up,
              ),
      },
    ];
    const [funderTokenAccount] = await this.resolveTokenAccounts(
      params.funder.address,
      tokens,
    );
    const [{ preInstructions, postInstructions }, hooks] = await Promise.all([
      this.prepareTokenAccounts({
        payer: params.funder,
        owner: params.funder,
        tokens,
      }),
      resolveInstructionHooks(this.rpc, {
        transferHookReward: {
          metas: params.transferHookReward,
          leg: {
            mint: params.rewardMint,
            source: funderTokenAccount,
            destination: rewardVault,
            authority: params.funder.address,
            user: params.funder.address,
            poolAuthority: programAccounts.poolAuthority,
          },
        },
      }),
    ]);

    const instruction = getSetRewardEmissionInstruction(
      {
        ...programAccounts,
        pool: params.pool,
        rewardVault,
        rewardMint: params.rewardMint,
        funderTokenAccount,
        funder: params.funder,
        authority: params.authority,
        tokenProgram,
        parameters: params.parameters,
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
      rewardVault,
    };
  }

  async claimReward(params: {
    pool: Address;
    nftMint: Address;
    owner: Address;
    /**
     * Owner or an approved delegate. A delegate withdraws only to the owner's
     * associated token account.
     */
    signer: TransactionSigner;
    rewardMint: Address;
    /** Defaults to the owner's associated token account, created when missing. */
    userTokenAccount?: Address;
    rewardIndex: number;
    /** Minimum reward amount to receive after transfer fees; defaults to no minimum. */
    minAmount?: bigint;
    /**
     * Position slots to refresh before claiming. `tickRanges` must cover every
     * selected slot that holds liquidity. Build the bitmap with `liquidityBitmap`.
     */
    bitmap: bigint;
    tickRanges: TickRange[];
    tokenProgram?: Address;
    nftAccount?: Address;
    transferHookReward?: AccountMeta[];
  }): Promise<{ instructions: Instruction[] }> {
    positionIndexesFromBitmap(params.bitmap);
    const minAmount = params.minAmount ?? 0n;
    assertU64(minAmount, "minAmount");
    const [rewardVault, { tickSpacing }, tokenProgram, programAccounts] =
      await Promise.all([
        deriveRewardVault(params.pool, params.rewardIndex, this.programAddress),
        this.state.fetchPool(params.pool),
        this.tokenProgramFor(params.rewardMint, params.tokenProgram),
        this.programAccounts(),
      ]);
    const tokens = [
      {
        mint: params.rewardMint,
        tokenProgram,
        account: params.userTokenAccount,
      },
    ];
    const [userTokenAccount] = await this.resolveTokenAccounts(
      params.owner,
      tokens,
    );
    const [{ preInstructions, postInstructions }, hooks, nftAccount, position] =
      await Promise.all([
        this.prepareTokenAccounts({
          payer: params.signer,
          owner:
            params.owner === params.signer.address
              ? params.signer
              : params.owner,
          tokens,
        }),
        resolveInstructionHooks(this.rpc, {
          transferHookReward: {
            metas: params.transferHookReward,
            leg: {
              mint: params.rewardMint,
              source: rewardVault,
              destination: userTokenAccount,
              authority: programAccounts.poolAuthority,
              user: params.owner,
            },
          },
        }),
        params.nftAccount ?? findNftAccount(params.nftMint, params.owner),
        derivePosition(params.nftMint, this.programAddress),
      ]);

    const refresh = await this.refreshFeesAndRewardsIx({
      pool: params.pool,
      nftMint: params.nftMint,
      nftAccount,
      signer: params.signer,
      bitmap: params.bitmap,
      tickRanges: params.tickRanges,
      tickSpacing,
    });
    const claim = getClaimRewardInstruction(
      {
        ...programAccounts,
        pool: params.pool,
        position,
        nftAccount,
        signer: params.signer,
        rewardVault,
        rewardMint: params.rewardMint,
        userTokenAccount,
        tokenProgram,
        rewardIndex: params.rewardIndex,
        minAmount,
        remainingAccountInfo: hooks.remainingAccountsInfo,
      },
      { programAddress: this.programAddress },
    );

    return {
      instructions: [
        ...preInstructions,
        refresh,
        withRemainingAccounts(claim, hooks.remainingAccounts),
        ...postInstructions,
      ],
    };
  }

  async withdrawIneligibleRewards(params: {
    pool: Address;
    rewardMint: Address;
    /**
     * Chosen by the reward authority; need not be the wallet that funded the
     * reward. Defaults to the authority's associated token account, created
     * when missing.
     */
    receiverTokenAccount?: Address;
    authority: TransactionSigner;
    rewardIndex: number;
    minAmount?: bigint;
    tokenProgram?: Address;
    transferHookReward?: AccountMeta[];
  }): Promise<{ instructions: Instruction[] }> {
    const minAmount = params.minAmount ?? 0n;
    assertU64(minAmount, "minAmount");
    const [rewardVault, tokenProgram, programAccounts] = await Promise.all([
      deriveRewardVault(params.pool, params.rewardIndex, this.programAddress),
      this.tokenProgramFor(params.rewardMint, params.tokenProgram),
      this.programAccounts(),
    ]);
    const tokens = [
      {
        mint: params.rewardMint,
        tokenProgram,
        account: params.receiverTokenAccount,
      },
    ];
    const [receiverTokenAccount] = await this.resolveTokenAccounts(
      params.authority.address,
      tokens,
    );
    const [{ preInstructions, postInstructions }, hooks] = await Promise.all([
      this.prepareTokenAccounts({
        payer: params.authority,
        owner: params.authority,
        tokens,
      }),
      resolveInstructionHooks(this.rpc, {
        transferHookReward: {
          metas: params.transferHookReward,
          leg: {
            mint: params.rewardMint,
            source: rewardVault,
            destination: receiverTokenAccount,
            authority: programAccounts.poolAuthority,
            user: params.authority.address,
          },
        },
      }),
    ]);

    const instruction = getWithdrawIneligibleRewardsInstruction(
      {
        ...programAccounts,
        pool: params.pool,
        rewardVault,
        rewardMint: params.rewardMint,
        receiverTokenAccount,
        authority: params.authority,
        tokenProgram,
        index: params.rewardIndex,
        minAmount,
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
}
