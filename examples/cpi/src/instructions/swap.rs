use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::dlmm_pro::{
    self,
    accounts::Pool,
    program::DlmmPro,
    types::{RemainingAccountsInfo, SwapExactInParameters},
};

#[derive(Accounts)]
pub struct Swap<'info> {
    pub user: Signer<'info>,

    #[account(mut, token::authority = user)]
    pub input_token_account: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mut, token::authority = user)]
    pub output_token_account: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mut)]
    pub pool: AccountLoader<'info, Pool>,

    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,

    /// CHECK: DLMM Pro checks that it belongs to the pool.
    #[account(mut)]
    pub tick_array_bitmap_extension: Option<UncheckedAccount<'info>>,

    /// CHECK: DLMM Pro checks that it belongs to the pool.
    #[account(mut)]
    pub reserve_x: UncheckedAccount<'info>,

    /// CHECK: DLMM Pro checks that it belongs to the pool.
    #[account(mut)]
    pub reserve_y: UncheckedAccount<'info>,

    pub token_x_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_y_mint: Box<InterfaceAccount<'info, Mint>>,

    /// CHECK: DLMM Pro checks that it belongs to the pool.
    #[account(mut)]
    pub oracle: UncheckedAccount<'info>,

    pub token_x_program: Interface<'info, TokenInterface>,
    pub token_y_program: Interface<'info, TokenInterface>,

    /// CHECK: DLMM Pro checks the address.
    pub memo_program: UncheckedAccount<'info>,
    /// CHECK: DLMM Pro checks the address.
    pub dlmm_pro_event_authority: UncheckedAccount<'info>,
    pub dlmm_pro_program: Program<'info, DlmmPro>,
}

/// The remaining accounts are the transfer hook accounts that `remaining_accounts_info`
/// describes, then the tick arrays in swap direction.
pub fn swap<'info>(
    ctx: Context<'info, Swap<'info>>,
    amount_in: u64,
    minimum_amount_out: u64,
    remaining_accounts_info: RemainingAccountsInfo,
) -> Result<u64> {
    let accounts = ctx.accounts;
    let balance_before = accounts.output_token_account.amount;

    dlmm_pro::cpi::swap(
        CpiContext::new(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::Swap {
                pool: accounts.pool.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
                tick_array_bitmap_extension: accounts
                    .tick_array_bitmap_extension
                    .as_ref()
                    .map(|account| account.to_account_info()),
                reserve_x: accounts.reserve_x.to_account_info(),
                reserve_y: accounts.reserve_y.to_account_info(),
                user_token_in: accounts.input_token_account.to_account_info(),
                user_token_out: accounts.output_token_account.to_account_info(),
                referral: None,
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
        SwapExactInParameters {
            input_amount: amount_in,
            minimum_output_amount: minimum_amount_out,
        },
        remaining_accounts_info,
    )?;

    // The account still holds the balance from before the CPI.
    accounts.output_token_account.reload()?;
    Ok(accounts.output_token_account.amount - balance_before)
}
