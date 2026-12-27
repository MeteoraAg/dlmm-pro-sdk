use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::dlmm_pro::{
    self,
    accounts::{Pool, PositionArray},
    program::DlmmPro,
    types::RemainingAccountsInfo,
};

#[derive(Accounts)]
pub struct ClaimReward<'info> {
    pub pool: AccountLoader<'info, Pool>,
    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub position: AccountLoader<'info, PositionArray>,
    pub nft_account: Box<InterfaceAccount<'info, TokenAccount>>,
    pub signer: Signer<'info>,
    #[account(mut)]
    pub reward_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    pub reward_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub user_token_account: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
    /// CHECK: DLMM Pro checks the address.
    pub memo_program: UncheckedAccount<'info>,
    /// CHECK: DLMM Pro checks the address.
    pub dlmm_pro_event_authority: UncheckedAccount<'info>,
    pub dlmm_pro_program: Program<'info, DlmmPro>,
}

/// The remaining accounts are the transfer hook accounts of the reward mint, as
/// `remaining_account_info` describes them.
pub fn claim_reward<'info>(
    ctx: Context<'info, ClaimReward<'info>>,
    reward_index: u8,
    min_amount: u64,
    remaining_account_info: RemainingAccountsInfo,
) -> Result<()> {
    let accounts = ctx.accounts;

    dlmm_pro::cpi::claim_reward(
        CpiContext::new(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::ClaimReward {
                pool: accounts.pool.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
                position: accounts.position.to_account_info(),
                nft_account: accounts.nft_account.to_account_info(),
                signer: accounts.signer.to_account_info(),
                reward_vault: accounts.reward_vault.to_account_info(),
                reward_mint: accounts.reward_mint.to_account_info(),
                user_token_account: accounts.user_token_account.to_account_info(),
                token_program: accounts.token_program.to_account_info(),
                memo_program: accounts.memo_program.to_account_info(),
                event_authority: accounts.dlmm_pro_event_authority.to_account_info(),
                program: accounts.dlmm_pro_program.to_account_info(),
            },
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        reward_index,
        min_amount,
        remaining_account_info,
    )
}
