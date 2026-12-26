use anchor_lang::prelude::*;
use anchor_spl::token_2022::Token2022;

use crate::{
    dlmm_pro::{
        self,
        accounts::{Pool, PositionArray},
        program::DlmmPro,
    },
    TREASURY_SEED,
};

#[derive(Accounts)]
pub struct ClosePosition<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(seeds = [TREASURY_SEED, authority.key().as_ref()], bump)]
    pub treasury: SystemAccount<'info>,

    pub pool: AccountLoader<'info, Pool>,

    #[account(mut)]
    pub position: AccountLoader<'info, PositionArray>,

    /// CHECK: DLMM Pro checks that it is the position's NFT mint.
    #[account(mut)]
    pub position_nft_mint: UncheckedAccount<'info>,

    /// CHECK: DLMM Pro checks that it holds the position's NFT and that the treasury owns it.
    #[account(mut)]
    pub position_nft_account: UncheckedAccount<'info>,

    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,

    pub token_2022_program: Program<'info, Token2022>,

    /// CHECK: DLMM Pro checks the address.
    pub dlmm_pro_event_authority: UncheckedAccount<'info>,
    pub dlmm_pro_program: Program<'info, DlmmPro>,
}

/// The remaining accounts are the tick arrays of the position's ticks, in ascending order.
pub fn close_position<'info>(ctx: Context<'info, ClosePosition<'info>>) -> Result<()> {
    let accounts = ctx.accounts;
    let authority = accounts.authority.key();
    let treasury_seeds: &[&[u8]] = &[TREASURY_SEED, authority.as_ref(), &[ctx.bumps.treasury]];

    dlmm_pro::cpi::close_position(
        CpiContext::new_with_signer(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::ClosePosition {
                nft_mint: accounts.position_nft_mint.to_account_info(),
                nft_account: accounts.position_nft_account.to_account_info(),
                pool: accounts.pool.to_account_info(),
                position: accounts.position.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
                rent_receiver: accounts.authority.to_account_info(),
                owner: accounts.treasury.to_account_info(),
                token_program: accounts.token_2022_program.to_account_info(),
                event_authority: accounts.dlmm_pro_event_authority.to_account_info(),
                program: accounts.dlmm_pro_program.to_account_info(),
            },
            &[treasury_seeds],
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
    )
}
