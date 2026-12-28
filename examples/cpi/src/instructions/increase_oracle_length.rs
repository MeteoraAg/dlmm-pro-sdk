use anchor_lang::prelude::*;

use crate::dlmm_pro::{self, accounts::Oracle, program::DlmmPro};

#[derive(Accounts)]
pub struct IncreaseOracleLength<'info> {
    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub oracle: AccountLoader<'info, Oracle>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub system_program: Program<'info, System>,
    /// CHECK: DLMM Pro checks the address.
    pub dlmm_pro_event_authority: UncheckedAccount<'info>,
    pub dlmm_pro_program: Program<'info, DlmmPro>,
}

pub fn increase_oracle_length(
    ctx: Context<IncreaseOracleLength>,
    length_to_add: u16,
) -> Result<()> {
    let accounts = ctx.accounts;

    dlmm_pro::cpi::increase_oracle_length(
        CpiContext::new(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::IncreaseOracleLength {
                pool_authority: accounts.pool_authority.to_account_info(),
                oracle: accounts.oracle.to_account_info(),
                payer: accounts.payer.to_account_info(),
                system_program: accounts.system_program.to_account_info(),
                event_authority: accounts.dlmm_pro_event_authority.to_account_info(),
                program: accounts.dlmm_pro_program.to_account_info(),
            },
        ),
        length_to_add,
    )
}
