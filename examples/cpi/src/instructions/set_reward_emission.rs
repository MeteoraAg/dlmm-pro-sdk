use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::dlmm_pro::{
    self,
    accounts::Pool,
    program::DlmmPro,
    types::{RemainingAccountsInfo, SetRewardEmissionParameters},
};

#[derive(Accounts)]
pub struct SetRewardEmission<'info> {
    #[account(mut)]
    pub pool: AccountLoader<'info, Pool>,
    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub reward_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    pub reward_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub funder_token_account: Box<InterfaceAccount<'info, TokenAccount>>,
    pub funder: Signer<'info>,
    pub authority: Signer<'info>,
    pub token_program: Interface<'info, TokenInterface>,
    /// CHECK: DLMM Pro checks the address.
    pub dlmm_pro_event_authority: UncheckedAccount<'info>,
    pub dlmm_pro_program: Program<'info, DlmmPro>,
}

/// The remaining accounts are the transfer hook accounts of the reward mint, as
/// `remaining_accounts_info` describes them.
pub fn set_reward_emission<'info>(
    ctx: Context<'info, SetRewardEmission<'info>>,
    parameters: SetRewardEmissionParameters,
    remaining_accounts_info: RemainingAccountsInfo,
) -> Result<()> {
    let accounts = ctx.accounts;

    dlmm_pro::cpi::set_reward_emission(
        CpiContext::new(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::SetRewardEmission {
                pool: accounts.pool.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
                reward_vault: accounts.reward_vault.to_account_info(),
                reward_mint: accounts.reward_mint.to_account_info(),
                funder_token_account: accounts.funder_token_account.to_account_info(),
                funder: accounts.funder.to_account_info(),
                authority: accounts.authority.to_account_info(),
                token_program: accounts.token_program.to_account_info(),
                event_authority: accounts.dlmm_pro_event_authority.to_account_info(),
                program: accounts.dlmm_pro_program.to_account_info(),
            },
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        parameters,
        remaining_accounts_info,
    )
}
