use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenInterface};

use crate::dlmm_pro::{self, accounts::StaticConfig, program::DlmmPro};

#[derive(Accounts)]
pub struct InitializePoolWithStaticConfig<'info> {
    /// CHECK: DLMM Pro creates it, at the address it derives for the pool.
    #[account(mut)]
    pub pool: UncheckedAccount<'info>,
    pub token_x_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_y_mint: Box<InterfaceAccount<'info, Mint>>,
    pub config: AccountLoader<'info, StaticConfig>,
    /// CHECK: DLMM Pro creates it, at an address derived from the pool.
    #[account(mut)]
    pub tick_array_bitmap_extension: Option<UncheckedAccount<'info>>,
    /// CHECK: DLMM Pro creates it, at an address derived from the pool.
    #[account(mut)]
    pub oracle: UncheckedAccount<'info>,
    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,
    /// CHECK: DLMM Pro creates it, at an address derived from the mint and the pool.
    #[account(mut)]
    pub reserve_x: UncheckedAccount<'info>,
    /// CHECK: DLMM Pro creates it, at an address derived from the mint and the pool.
    #[account(mut)]
    pub reserve_y: UncheckedAccount<'info>,
    /// CHECK: DLMM Pro checks that it is the mint's token badge.
    pub token_badge_x: Option<UncheckedAccount<'info>>,
    /// CHECK: DLMM Pro checks that it is the mint's token badge.
    pub token_badge_y: Option<UncheckedAccount<'info>>,
    /// CHECK: Any address. DLMM Pro records it as the pool's creator.
    pub creator: UncheckedAccount<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: DLMM Pro checks that it is the one the config names, and that it signed if the config
    /// names one.
    pub pool_creator_authority: UncheckedAccount<'info>,
    pub token_x_program: Interface<'info, TokenInterface>,
    pub token_y_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
    /// CHECK: DLMM Pro checks the address.
    pub dlmm_pro_event_authority: UncheckedAccount<'info>,
    pub dlmm_pro_program: Program<'info, DlmmPro>,
}

pub fn initialize_pool_with_static_config(
    ctx: Context<InitializePoolWithStaticConfig>,
    initial_sqrt_price: u128,
) -> Result<()> {
    let accounts = ctx.accounts;

    // A config can name a `pool_creator_authority` that has to sign. The IDL does not mark the
    // account as a signer, so it is repeated in the remaining accounts to pass the signature on.
    let authority_signature = accounts
        .pool_creator_authority
        .is_signer
        .then(|| accounts.pool_creator_authority.to_account_info());

    dlmm_pro::cpi::initialize_pool_with_static_config(
        CpiContext::new(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::InitializePoolWithStaticConfig {
                pool: accounts.pool.to_account_info(),
                token_x_mint: accounts.token_x_mint.to_account_info(),
                token_y_mint: accounts.token_y_mint.to_account_info(),
                config: accounts.config.to_account_info(),
                tick_array_bitmap_extension: accounts
                    .tick_array_bitmap_extension
                    .as_ref()
                    .map(|account| account.to_account_info()),
                oracle: accounts.oracle.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
                reserve_x: accounts.reserve_x.to_account_info(),
                reserve_y: accounts.reserve_y.to_account_info(),
                token_badge_x: accounts
                    .token_badge_x
                    .as_ref()
                    .map(|account| account.to_account_info()),
                token_badge_y: accounts
                    .token_badge_y
                    .as_ref()
                    .map(|account| account.to_account_info()),
                creator: accounts.creator.to_account_info(),
                payer: accounts.payer.to_account_info(),
                pool_creator_authority: accounts.pool_creator_authority.to_account_info(),
                token_x_program: accounts.token_x_program.to_account_info(),
                token_y_program: accounts.token_y_program.to_account_info(),
                system_program: accounts.system_program.to_account_info(),
                event_authority: accounts.dlmm_pro_event_authority.to_account_info(),
                program: accounts.dlmm_pro_program.to_account_info(),
            },
        )
        .with_remaining_accounts(authority_signature.into_iter().collect()),
        initial_sqrt_price,
    )
}
