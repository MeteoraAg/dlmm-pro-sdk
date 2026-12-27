use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenInterface};

use crate::dlmm_pro::{
    self,
    accounts::{Operator, Pool},
    program::DlmmPro,
};

#[derive(Accounts)]
pub struct InitializeReward<'info> {
    #[account(mut)]
    pub pool: AccountLoader<'info, Pool>,
    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,
    /// CHECK: DLMM Pro creates it, at an address derived from the pool and `index`.
    #[account(mut)]
    pub reward_vault: UncheckedAccount<'info>,
    pub reward_mint: Box<InterfaceAccount<'info, Mint>>,
    /// CHECK: DLMM Pro checks that it is the mint's token badge.
    pub token_badge: Option<UncheckedAccount<'info>>,
    pub operator: Option<AccountLoader<'info, Operator>>,
    pub signer: Signer<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: Any address. DLMM Pro records it as the authority of the reward.
    pub reward_authority: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
    /// CHECK: DLMM Pro checks the address.
    pub dlmm_pro_event_authority: UncheckedAccount<'info>,
    pub dlmm_pro_program: Program<'info, DlmmPro>,
}

pub fn initialize_reward(ctx: Context<InitializeReward>, index: u8) -> Result<()> {
    let accounts = ctx.accounts;

    dlmm_pro::cpi::initialize_reward(
        CpiContext::new(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::InitializeReward {
                pool: accounts.pool.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
                reward_vault: accounts.reward_vault.to_account_info(),
                reward_mint: accounts.reward_mint.to_account_info(),
                token_badge: accounts
                    .token_badge
                    .as_ref()
                    .map(|account| account.to_account_info()),
                operator: accounts
                    .operator
                    .as_ref()
                    .map(|account| account.to_account_info()),
                signer: accounts.signer.to_account_info(),
                payer: accounts.payer.to_account_info(),
                reward_authority: accounts.reward_authority.to_account_info(),
                token_program: accounts.token_program.to_account_info(),
                system_program: accounts.system_program.to_account_info(),
                event_authority: accounts.dlmm_pro_event_authority.to_account_info(),
                program: accounts.dlmm_pro_program.to_account_info(),
            },
        ),
        index,
    )
}
