use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token_2022::Token2022,
    token_interface::{Mint, TokenAccount, TokenInterface},
};

use crate::dlmm_pro::{
    self,
    accounts::{Pool, TickArrayBitmapExtension},
    program::DlmmPro,
    types::{OpenLimitOrderParameters, RemainingAccountsInfo},
};

#[derive(Accounts)]
pub struct OpenLimitOrder<'info> {
    #[account(mut)]
    pub pool: AccountLoader<'info, Pool>,
    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,
    /// A new keypair. Its address identifies the order.
    #[account(mut)]
    pub nft_mint: Signer<'info>,
    /// CHECK: DLMM Pro creates it as `owner`'s associated token account.
    #[account(mut)]
    pub nft_account: UncheckedAccount<'info>,
    #[account(mut)]
    pub tick_array_bitmap_extension: Option<AccountLoader<'info, TickArrayBitmapExtension>>,
    #[account(mut)]
    pub reserve: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    /// CHECK: DLMM Pro creates it, at an address derived from the NFT mint.
    #[account(mut)]
    pub limit_order: UncheckedAccount<'info>,
    #[account(mut)]
    pub user_token: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: Any address. DLMM Pro records it as the referral of the order.
    pub referral: Option<UncheckedAccount<'info>>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub owner: Signer<'info>,
    pub token_program: Interface<'info, TokenInterface>,
    pub token2022_program: Program<'info, Token2022>,
    pub system_program: Program<'info, System>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    /// CHECK: DLMM Pro checks the address.
    pub dlmm_pro_event_authority: UncheckedAccount<'info>,
    pub dlmm_pro_program: Program<'info, DlmmPro>,
}

/// The remaining accounts are the transfer hook accounts that `remaining_account_info` describes,
/// then the tick arrays of the order's ticks, in ascending order. `payer` creates the missing ones.
pub fn open_limit_order<'info>(
    ctx: Context<'info, OpenLimitOrder<'info>>,
    parameters: OpenLimitOrderParameters,
    remaining_account_info: RemainingAccountsInfo,
) -> Result<()> {
    let accounts = ctx.accounts;

    dlmm_pro::cpi::open_limit_order(
        CpiContext::new(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::OpenLimitOrder {
                pool: accounts.pool.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
                nft_mint: accounts.nft_mint.to_account_info(),
                nft_account: accounts.nft_account.to_account_info(),
                tick_array_bitmap_extension: accounts
                    .tick_array_bitmap_extension
                    .as_ref()
                    .map(|account| account.to_account_info()),
                reserve: accounts.reserve.to_account_info(),
                token_mint: accounts.token_mint.to_account_info(),
                limit_order: accounts.limit_order.to_account_info(),
                user_token: accounts.user_token.to_account_info(),
                referral: accounts
                    .referral
                    .as_ref()
                    .map(|account| account.to_account_info()),
                payer: accounts.payer.to_account_info(),
                owner: accounts.owner.to_account_info(),
                token_program: accounts.token_program.to_account_info(),
                token2022_program: accounts.token2022_program.to_account_info(),
                system_program: accounts.system_program.to_account_info(),
                associated_token_program: accounts.associated_token_program.to_account_info(),
                event_authority: accounts.dlmm_pro_event_authority.to_account_info(),
                program: accounts.dlmm_pro_program.to_account_info(),
            },
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        parameters,
        remaining_account_info,
    )
}
