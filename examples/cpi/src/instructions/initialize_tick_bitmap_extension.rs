use anchor_lang::prelude::*;

use crate::dlmm_pro::{self, accounts::Pool, program::DlmmPro};

#[derive(Accounts)]
pub struct InitializeTickBitmapExtension<'info> {
    #[account(mut)]
    pub pool: AccountLoader<'info, Pool>,
    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,
    /// CHECK: DLMM Pro derives the address from the pool and creates the account if needed.
    #[account(mut)]
    pub tick_array_bitmap_extension: UncheckedAccount<'info>,
    #[account(mut)]
    pub funder: Signer<'info>,
    pub system_program: Program<'info, System>,
    pub dlmm_pro_program: Program<'info, DlmmPro>,
}

pub fn initialize_tick_bitmap_extension(ctx: Context<InitializeTickBitmapExtension>) -> Result<()> {
    let accounts = ctx.accounts;

    dlmm_pro::cpi::initialize_tick_bitmap_extension(CpiContext::new(
        accounts.dlmm_pro_program.key(),
        dlmm_pro::cpi::accounts::InitializeTickBitmapExtension {
            pool: accounts.pool.to_account_info(),
            pool_authority: accounts.pool_authority.to_account_info(),
            tick_array_bitmap_extension: accounts.tick_array_bitmap_extension.to_account_info(),
            funder: accounts.funder.to_account_info(),
            system_program: accounts.system_program.to_account_info(),
        },
    ))
}
