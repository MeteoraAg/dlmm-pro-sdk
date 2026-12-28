use anchor_lang::prelude::*;

use crate::dlmm_pro::{self, accounts::Pool, program::DlmmPro};

#[derive(Accounts)]
pub struct InitializeTickArray<'info> {
    pub pool: AccountLoader<'info, Pool>,
    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,
    /// CHECK: DLMM Pro derives the address from the pool and `index`, and creates the account if
    /// needed.
    #[account(mut)]
    pub tick_array: UncheckedAccount<'info>,
    #[account(mut)]
    pub funder: Signer<'info>,
    pub system_program: Program<'info, System>,
    /// CHECK: DLMM Pro checks the address.
    pub dlmm_pro_event_authority: UncheckedAccount<'info>,
    pub dlmm_pro_program: Program<'info, DlmmPro>,
}

pub fn initialize_tick_array(ctx: Context<InitializeTickArray>, index: i32) -> Result<()> {
    let accounts = ctx.accounts;

    dlmm_pro::cpi::initialize_tick_array(
        CpiContext::new(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::InitializeTickArray {
                pool: accounts.pool.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
                tick_array: accounts.tick_array.to_account_info(),
                funder: accounts.funder.to_account_info(),
                system_program: accounts.system_program.to_account_info(),
                event_authority: accounts.dlmm_pro_event_authority.to_account_info(),
                program: accounts.dlmm_pro_program.to_account_info(),
            },
        ),
        index,
    )
}
