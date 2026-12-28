use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::dlmm_pro::{
    self,
    accounts::{Pool, PositionArray},
    program::DlmmPro,
    types::RemainingAccountsInfo,
};

#[derive(Accounts)]
pub struct ClaimFee<'info> {
    pub pool: AccountLoader<'info, Pool>,
    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub position: AccountLoader<'info, PositionArray>,
    pub nft_account: Box<InterfaceAccount<'info, TokenAccount>>,
    pub signer: Signer<'info>,
    #[account(mut)]
    pub reserve_x: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub reserve_y: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: DLMM Pro pays to it through the token program. A delegate has to pass the owner's
    /// associated token account. It does not have to exist if nothing is paid in this token.
    #[account(mut)]
    pub user_token_x: UncheckedAccount<'info>,
    /// CHECK: DLMM Pro pays to it through the token program. A delegate has to pass the owner's
    /// associated token account. It does not have to exist if nothing is paid in this token.
    #[account(mut)]
    pub user_token_y: UncheckedAccount<'info>,
    pub token_x_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_y_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_x_program: Interface<'info, TokenInterface>,
    pub token_y_program: Interface<'info, TokenInterface>,
    /// CHECK: DLMM Pro checks the address.
    pub memo_program: UncheckedAccount<'info>,
    /// CHECK: DLMM Pro checks the address.
    pub dlmm_pro_event_authority: UncheckedAccount<'info>,
    pub dlmm_pro_program: Program<'info, DlmmPro>,
}

/// The remaining accounts are the transfer hook accounts that `remaining_account_info` describes.
pub fn claim_fee<'info>(
    ctx: Context<'info, ClaimFee<'info>>,
    min_amount_x: u64,
    min_amount_y: u64,
    remaining_account_info: RemainingAccountsInfo,
) -> Result<()> {
    let accounts = ctx.accounts;

    dlmm_pro::cpi::claim_fee(
        CpiContext::new(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::ClaimFee {
                pool: accounts.pool.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
                position: accounts.position.to_account_info(),
                nft_account: accounts.nft_account.to_account_info(),
                signer: accounts.signer.to_account_info(),
                reserve_x: accounts.reserve_x.to_account_info(),
                reserve_y: accounts.reserve_y.to_account_info(),
                user_token_x: accounts.user_token_x.to_account_info(),
                user_token_y: accounts.user_token_y.to_account_info(),
                token_x_mint: accounts.token_x_mint.to_account_info(),
                token_y_mint: accounts.token_y_mint.to_account_info(),
                token_x_program: accounts.token_x_program.to_account_info(),
                token_y_program: accounts.token_y_program.to_account_info(),
                memo_program: accounts.memo_program.to_account_info(),
                event_authority: accounts.dlmm_pro_event_authority.to_account_info(),
                program: accounts.dlmm_pro_program.to_account_info(),
            },
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        min_amount_x,
        min_amount_y,
        remaining_account_info,
    )
}
