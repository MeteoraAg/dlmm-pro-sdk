use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::dlmm_pro::{
    self,
    accounts::Pool,
    program::DlmmPro,
    types::{ClaimPartnerFeeParameters, RemainingAccountsInfo},
};

#[derive(Accounts)]
pub struct ClaimPartnerFee<'info> {
    #[account(mut)]
    pub pool: AccountLoader<'info, Pool>,
    #[account(mut)]
    pub reserve_x: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub reserve_y: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_x_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_y_mint: Box<InterfaceAccount<'info, Mint>>,
    /// CHECK: The token program checks the mint when DLMM Pro pays. Any owner. It may be missing if
    /// nothing is paid in this token.
    #[account(mut)]
    pub receiver_token_x: UncheckedAccount<'info>,
    /// CHECK: The token program checks the mint when DLMM Pro pays. Any owner. It may be missing if
    /// nothing is paid in this token.
    #[account(mut)]
    pub receiver_token_y: UncheckedAccount<'info>,
    pub signer: Signer<'info>,
    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,
    pub token_x_program: Interface<'info, TokenInterface>,
    pub token_y_program: Interface<'info, TokenInterface>,
    /// CHECK: DLMM Pro checks the address.
    pub memo_program: UncheckedAccount<'info>,
    /// CHECK: DLMM Pro checks the address.
    pub dlmm_pro_event_authority: UncheckedAccount<'info>,
    pub dlmm_pro_program: Program<'info, DlmmPro>,
}

/// The remaining accounts are the transfer hook accounts that `remaining_accounts_info` describes.
pub fn claim_partner_fee<'info>(
    ctx: Context<'info, ClaimPartnerFee<'info>>,
    parameters: ClaimPartnerFeeParameters,
    remaining_accounts_info: RemainingAccountsInfo,
) -> Result<()> {
    let accounts = ctx.accounts;

    dlmm_pro::cpi::claim_partner_fee(
        CpiContext::new(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::ClaimPartnerFee {
                pool: accounts.pool.to_account_info(),
                reserve_x: accounts.reserve_x.to_account_info(),
                reserve_y: accounts.reserve_y.to_account_info(),
                token_x_mint: accounts.token_x_mint.to_account_info(),
                token_y_mint: accounts.token_y_mint.to_account_info(),
                receiver_token_x: accounts.receiver_token_x.to_account_info(),
                receiver_token_y: accounts.receiver_token_y.to_account_info(),
                signer: accounts.signer.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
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
    )
}
