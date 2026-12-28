use anchor_lang::prelude::*;

use crate::dlmm_pro::{
    self,
    accounts::{Operator, Pool},
    program::DlmmPro,
};

#[derive(Accounts)]
pub struct UpdateRewardAuthority<'info> {
    #[account(mut)]
    pub pool: AccountLoader<'info, Pool>,
    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,
    pub signer: Signer<'info>,
    /// CHECK: Any address. DLMM Pro records it as the authority of the reward.
    pub new_authority: UncheckedAccount<'info>,
    pub operator: Option<AccountLoader<'info, Operator>>,
    /// CHECK: DLMM Pro checks the address.
    pub dlmm_pro_event_authority: UncheckedAccount<'info>,
    pub dlmm_pro_program: Program<'info, DlmmPro>,
}

pub fn update_reward_authority(ctx: Context<UpdateRewardAuthority>, index: u8) -> Result<()> {
    let accounts = ctx.accounts;

    dlmm_pro::cpi::update_reward_authority(
        CpiContext::new(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::UpdateRewardAuthority {
                pool: accounts.pool.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
                signer: accounts.signer.to_account_info(),
                new_authority: accounts.new_authority.to_account_info(),
                operator: accounts
                    .operator
                    .as_ref()
                    .map(|account| account.to_account_info()),
                event_authority: accounts.dlmm_pro_event_authority.to_account_info(),
                program: accounts.dlmm_pro_program.to_account_info(),
            },
        ),
        index,
    )
}
