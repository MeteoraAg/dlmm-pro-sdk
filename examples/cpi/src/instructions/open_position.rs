use anchor_lang::prelude::*;
use anchor_spl::{associated_token::AssociatedToken, token_2022::Token2022};

use crate::{
    dlmm_pro::{self, accounts::Pool, program::DlmmPro, types::OpenPositionParameters},
    TREASURY_SEED,
};

#[derive(Accounts)]
pub struct OpenPosition<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(seeds = [TREASURY_SEED, authority.key().as_ref()], bump)]
    pub treasury: SystemAccount<'info>,

    pub pool: AccountLoader<'info, Pool>,

    /// A new keypair. DLMM Pro creates the mint, and its address identifies the position.
    #[account(mut)]
    pub position_nft_mint: Signer<'info>,

    /// CHECK: DLMM Pro creates it as the treasury's associated token account.
    #[account(mut)]
    pub position_nft_account: UncheckedAccount<'info>,

    /// CHECK: DLMM Pro creates it.
    #[account(mut)]
    pub position: UncheckedAccount<'info>,

    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,

    pub token_2022_program: Program<'info, Token2022>,
    pub system_program: Program<'info, System>,
    pub associated_token_program: Program<'info, AssociatedToken>,

    /// CHECK: DLMM Pro checks the address.
    pub dlmm_pro_event_authority: UncheckedAccount<'info>,
    pub dlmm_pro_program: Program<'info, DlmmPro>,
}

/// The remaining accounts are the tick arrays of the ranges' ticks, in ascending order. The
/// authority pays for the ones that do not exist yet.
pub fn open_position<'info>(
    ctx: Context<'info, OpenPosition<'info>>,
    parameters: OpenPositionParameters,
) -> Result<()> {
    let accounts = ctx.accounts;

    dlmm_pro::cpi::open_position(
        CpiContext::new(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::OpenPosition {
                pool: accounts.pool.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
                nft_mint: accounts.position_nft_mint.to_account_info(),
                nft_account: accounts.position_nft_account.to_account_info(),
                position: accounts.position.to_account_info(),
                owner: accounts.treasury.to_account_info(),
                payer: accounts.authority.to_account_info(),
                token_program: accounts.token_2022_program.to_account_info(),
                system_program: accounts.system_program.to_account_info(),
                associated_token_program: accounts.associated_token_program.to_account_info(),
                event_authority: accounts.dlmm_pro_event_authority.to_account_info(),
                program: accounts.dlmm_pro_program.to_account_info(),
            },
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        parameters,
    )
}
