use anchor_lang::prelude::*;
use anchor_spl::token_interface::TokenAccount;

use crate::dlmm_pro::{
    self,
    accounts::{Pool, PositionArray},
    program::DlmmPro,
    types::RemovePositionParameters,
};

#[derive(Accounts)]
pub struct RemovePosition<'info> {
    pub pool: AccountLoader<'info, Pool>,
    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub position: AccountLoader<'info, PositionArray>,
    pub nft_account: Box<InterfaceAccount<'info, TokenAccount>>,
    pub signer: Signer<'info>,
    /// CHECK: Receives the rent. DLMM Pro requires the position's owner here when a delegate signs.
    #[account(mut)]
    pub rent_receiver: UncheckedAccount<'info>,
    /// CHECK: DLMM Pro checks the address.
    pub dlmm_pro_event_authority: UncheckedAccount<'info>,
    pub dlmm_pro_program: Program<'info, DlmmPro>,
}

/// The remaining accounts are the tick arrays of the removed ranges' ticks, in ascending order.
pub fn remove_position<'info>(
    ctx: Context<'info, RemovePosition<'info>>,
    parameters: RemovePositionParameters,
) -> Result<()> {
    let accounts = ctx.accounts;

    dlmm_pro::cpi::remove_position(
        CpiContext::new(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::RemovePosition {
                pool: accounts.pool.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
                position: accounts.position.to_account_info(),
                nft_account: accounts.nft_account.to_account_info(),
                signer: accounts.signer.to_account_info(),
                rent_receiver: accounts.rent_receiver.to_account_info(),
                event_authority: accounts.dlmm_pro_event_authority.to_account_info(),
                program: accounts.dlmm_pro_program.to_account_info(),
            },
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        parameters,
    )
}
