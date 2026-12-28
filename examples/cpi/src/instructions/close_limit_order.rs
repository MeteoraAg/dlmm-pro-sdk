use anchor_lang::prelude::*;
use anchor_spl::{
    token_2022::Token2022,
    token_interface::{Mint, TokenAccount},
};

use crate::dlmm_pro::{
    self,
    accounts::{LimitOrder, Pool},
    program::DlmmPro,
};

#[derive(Accounts)]
pub struct CloseLimitOrder<'info> {
    pub pool: AccountLoader<'info, Pool>,
    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub limit_order: AccountLoader<'info, LimitOrder>,
    #[account(mut)]
    pub nft_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub nft_account: Box<InterfaceAccount<'info, TokenAccount>>,
    pub owner: Signer<'info>,
    /// CHECK: Any account. It receives the rent.
    #[account(mut)]
    pub rent_receiver: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token2022>,
    /// CHECK: DLMM Pro checks the address.
    pub dlmm_pro_event_authority: UncheckedAccount<'info>,
    pub dlmm_pro_program: Program<'info, DlmmPro>,
}

/// The remaining accounts are the tick arrays of the order's ticks, in ascending order.
pub fn close_limit_order<'info>(ctx: Context<'info, CloseLimitOrder<'info>>) -> Result<()> {
    let accounts = ctx.accounts;

    dlmm_pro::cpi::close_limit_order(
        CpiContext::new(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::CloseLimitOrder {
                pool: accounts.pool.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
                limit_order: accounts.limit_order.to_account_info(),
                nft_mint: accounts.nft_mint.to_account_info(),
                nft_account: accounts.nft_account.to_account_info(),
                owner: accounts.owner.to_account_info(),
                rent_receiver: accounts.rent_receiver.to_account_info(),
                token_program: accounts.token_program.to_account_info(),
                event_authority: accounts.dlmm_pro_event_authority.to_account_info(),
                program: accounts.dlmm_pro_program.to_account_info(),
            },
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
    )
}
