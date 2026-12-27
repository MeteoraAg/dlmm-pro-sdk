use anchor_lang::prelude::*;
use anchor_spl::token_interface::TokenAccount;

use crate::dlmm_pro::{self, accounts::PositionArray, program::DlmmPro};

#[derive(Accounts)]
pub struct UpdatePositionDelegatePermission<'info> {
    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub position: AccountLoader<'info, PositionArray>,
    pub nft_account: Box<InterfaceAccount<'info, TokenAccount>>,
    pub owner: Signer<'info>,
    /// CHECK: DLMM Pro checks the address.
    pub dlmm_pro_event_authority: UncheckedAccount<'info>,
    pub dlmm_pro_program: Program<'info, DlmmPro>,
}

pub fn update_position_delegate_permission(
    ctx: Context<UpdatePositionDelegatePermission>,
    permission: u32,
) -> Result<()> {
    let accounts = ctx.accounts;

    dlmm_pro::cpi::update_position_delegate_permission(
        CpiContext::new(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::UpdatePositionDelegatePermission {
                pool_authority: accounts.pool_authority.to_account_info(),
                position: accounts.position.to_account_info(),
                nft_account: accounts.nft_account.to_account_info(),
                owner: accounts.owner.to_account_info(),
                event_authority: accounts.dlmm_pro_event_authority.to_account_info(),
                program: accounts.dlmm_pro_program.to_account_info(),
            },
        ),
        permission,
    )
}
