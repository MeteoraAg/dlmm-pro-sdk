use anchor_lang::prelude::*;
use anchor_spl::{associated_token::AssociatedToken, token_2022::Token2022};

use crate::dlmm_pro::{self, accounts::Pool, program::DlmmPro, types::OpenPositionParameters};

#[derive(Accounts)]
pub struct OpenPosition<'info> {
    pub pool: AccountLoader<'info, Pool>,
    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,
    /// A new keypair. Its address identifies the position.
    #[account(mut)]
    pub nft_mint: Signer<'info>,
    /// CHECK: DLMM Pro creates it as `owner`'s associated token account.
    #[account(mut)]
    pub nft_account: UncheckedAccount<'info>,
    /// CHECK: DLMM Pro creates it, at an address derived from the NFT mint.
    #[account(mut)]
    pub position: UncheckedAccount<'info>,
    /// CHECK: Any address. DLMM Pro mints the position NFT to it.
    pub owner: UncheckedAccount<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub token_program: Program<'info, Token2022>,
    pub system_program: Program<'info, System>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    /// CHECK: DLMM Pro checks the address.
    pub dlmm_pro_event_authority: UncheckedAccount<'info>,
    pub dlmm_pro_program: Program<'info, DlmmPro>,
}

/// The remaining accounts are the tick arrays of the ranges' ticks, in ascending order. `payer`
/// creates the missing ones.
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
                nft_mint: accounts.nft_mint.to_account_info(),
                nft_account: accounts.nft_account.to_account_info(),
                position: accounts.position.to_account_info(),
                owner: accounts.owner.to_account_info(),
                payer: accounts.payer.to_account_info(),
                token_program: accounts.token_program.to_account_info(),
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
