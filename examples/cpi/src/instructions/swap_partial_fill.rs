use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::dlmm_pro::{
    self,
    accounts::{Oracle, Pool, TickArrayBitmapExtension},
    program::DlmmPro,
    types::{RemainingAccountsInfo, SwapPartialFillParameters},
};

#[derive(Accounts)]
pub struct SwapPartialFill<'info> {
    #[account(mut)]
    pub pool: AccountLoader<'info, Pool>,
    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub tick_array_bitmap_extension: Option<AccountLoader<'info, TickArrayBitmapExtension>>,
    #[account(mut)]
    pub reserve_x: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub reserve_y: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub user_token_in: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub user_token_out: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, dup)]
    pub referral: Option<Box<InterfaceAccount<'info, TokenAccount>>>,
    pub token_x_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_y_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub oracle: AccountLoader<'info, Oracle>,
    pub user: Signer<'info>,
    pub token_x_program: Interface<'info, TokenInterface>,
    pub token_y_program: Interface<'info, TokenInterface>,
    /// CHECK: DLMM Pro checks the address.
    pub memo_program: UncheckedAccount<'info>,
    /// CHECK: DLMM Pro checks the address.
    pub dlmm_pro_event_authority: UncheckedAccount<'info>,
    pub dlmm_pro_program: Program<'info, DlmmPro>,
}

/// The remaining accounts are the transfer hook accounts that `remaining_accounts_info` describes,
/// then the tick arrays in swap direction.
pub fn swap_partial_fill<'info>(
    ctx: Context<'info, SwapPartialFill<'info>>,
    parameters: SwapPartialFillParameters,
    remaining_accounts_info: RemainingAccountsInfo,
) -> Result<u64> {
    let accounts = ctx.accounts;
    let balance_before = accounts.user_token_out.amount;

    dlmm_pro::cpi::swap_partial_fill(
        CpiContext::new(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::SwapPartialFill {
                pool: accounts.pool.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
                tick_array_bitmap_extension: accounts
                    .tick_array_bitmap_extension
                    .as_ref()
                    .map(|account| account.to_account_info()),
                reserve_x: accounts.reserve_x.to_account_info(),
                reserve_y: accounts.reserve_y.to_account_info(),
                user_token_in: accounts.user_token_in.to_account_info(),
                user_token_out: accounts.user_token_out.to_account_info(),
                referral: accounts
                    .referral
                    .as_ref()
                    .map(|account| account.to_account_info()),
                token_x_mint: accounts.token_x_mint.to_account_info(),
                token_y_mint: accounts.token_y_mint.to_account_info(),
                oracle: accounts.oracle.to_account_info(),
                user: accounts.user.to_account_info(),
                token_x_program: accounts.token_x_program.to_account_info(),
                token_y_program: accounts.token_y_program.to_account_info(),
                memo_program: accounts.memo_program.to_account_info(),
                event_authority: accounts.dlmm_pro_event_authority.to_account_info(),
                program: accounts.dlmm_pro_program.to_account_info(),
            },
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        parameters,
        remaining_accounts_info,
    )?;

    // The account still holds the balance from before the CPI.
    accounts.user_token_out.reload()?;
    Ok(accounts.user_token_out.amount - balance_before)
}
