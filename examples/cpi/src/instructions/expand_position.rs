use anchor_lang::prelude::*;
use anchor_spl::token_interface::TokenAccount;

use crate::dlmm_pro::{
    self,
    accounts::{Pool, PositionArray},
    program::DlmmPro,
    types::OpenPositionParameters,
};

#[derive(Accounts)]
pub struct ExpandPosition<'info> {
    pub pool: AccountLoader<'info, Pool>,
    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub position: AccountLoader<'info, PositionArray>,
    pub nft_account: Box<InterfaceAccount<'info, TokenAccount>>,
    pub signer: Signer<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub system_program: Program<'info, System>,
    /// CHECK: DLMM Pro checks the address.
    pub dlmm_pro_event_authority: UncheckedAccount<'info>,
    pub dlmm_pro_program: Program<'info, DlmmPro>,
}

/// The remaining accounts are the tick arrays of the new ranges' ticks, in ascending order. `payer`
/// creates the missing ones.
pub fn expand_position<'info>(
    ctx: Context<'info, ExpandPosition<'info>>,
    parameters: OpenPositionParameters,
) -> Result<()> {
    let accounts = ctx.accounts;

    dlmm_pro::cpi::expand_position(
        CpiContext::new(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::ExpandPosition {
                pool: accounts.pool.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
                position: accounts.position.to_account_info(),
                nft_account: accounts.nft_account.to_account_info(),
                signer: accounts.signer.to_account_info(),
                payer: accounts.payer.to_account_info(),
                system_program: accounts.system_program.to_account_info(),
                event_authority: accounts.dlmm_pro_event_authority.to_account_info(),
                program: accounts.dlmm_pro_program.to_account_info(),
            },
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        parameters,
    )
}
