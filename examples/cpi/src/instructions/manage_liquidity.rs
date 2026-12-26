use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::{
    dlmm_pro::{
        self,
        accounts::{Pool, PositionArray},
        program::DlmmPro,
        types::{AddLiquidityParameters, RemainingAccountsInfo, RemoveLiquidityParameters},
    },
    TREASURY_SEED,
};

/// The accounts of `add_liquidity`, `claim_fee` and `remove_liquidity`.
#[derive(Accounts)]
pub struct ManageLiquidity<'info> {
    pub authority: Signer<'info>,

    #[account(seeds = [TREASURY_SEED, authority.key().as_ref()], bump)]
    pub treasury: SystemAccount<'info>,

    // DLMM Pro pays fees and liquidity to any account when the owner signs, so the owner is
    // checked here.
    #[account(mut, token::authority = treasury)]
    pub treasury_token_x: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mut, token::authority = treasury)]
    pub treasury_token_y: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(mut)]
    pub pool: AccountLoader<'info, Pool>,

    #[account(mut)]
    pub position: AccountLoader<'info, PositionArray>,

    // DLMM Pro also accepts a delegate of the NFT, so the owner is checked here. The treasury's
    // tokens would otherwise go into someone else's position.
    #[account(token::authority = treasury)]
    pub position_nft_account: Box<InterfaceAccount<'info, TokenAccount>>,

    /// CHECK: DLMM Pro checks the address.
    pub pool_authority: UncheckedAccount<'info>,

    /// CHECK: DLMM Pro checks that it belongs to the pool. `claim_fee` does not use it.
    #[account(mut)]
    pub tick_array_bitmap_extension: Option<UncheckedAccount<'info>>,

    /// CHECK: DLMM Pro checks that it belongs to the pool.
    #[account(mut)]
    pub reserve_x: UncheckedAccount<'info>,

    /// CHECK: DLMM Pro checks that it belongs to the pool.
    #[account(mut)]
    pub reserve_y: UncheckedAccount<'info>,

    pub token_x_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_y_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_x_program: Interface<'info, TokenInterface>,
    pub token_y_program: Interface<'info, TokenInterface>,

    /// CHECK: DLMM Pro checks the address. `add_liquidity` does not use it.
    pub memo_program: UncheckedAccount<'info>,
    /// CHECK: DLMM Pro checks the address.
    pub dlmm_pro_event_authority: UncheckedAccount<'info>,
    pub dlmm_pro_program: Program<'info, DlmmPro>,
}

/// The remaining accounts are the transfer hook accounts that `remaining_accounts_info`
/// describes, then the tick arrays of the selected slots.
pub fn add_liquidity<'info>(
    ctx: Context<'info, ManageLiquidity<'info>>,
    parameters: AddLiquidityParameters,
    remaining_accounts_info: RemainingAccountsInfo,
) -> Result<()> {
    let accounts = ctx.accounts;
    let authority = accounts.authority.key();
    let treasury_seeds: &[&[u8]] = &[TREASURY_SEED, authority.as_ref(), &[ctx.bumps.treasury]];

    dlmm_pro::cpi::add_liquidity(
        CpiContext::new_with_signer(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::AddLiquidity {
                pool: accounts.pool.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
                position: accounts.position.to_account_info(),
                nft_account: accounts.position_nft_account.to_account_info(),
                tick_array_bitmap_extension: accounts
                    .tick_array_bitmap_extension
                    .as_ref()
                    .map(|account| account.to_account_info()),
                user_token_x: accounts.treasury_token_x.to_account_info(),
                user_token_y: accounts.treasury_token_y.to_account_info(),
                reserve_x: accounts.reserve_x.to_account_info(),
                reserve_y: accounts.reserve_y.to_account_info(),
                token_x_mint: accounts.token_x_mint.to_account_info(),
                token_y_mint: accounts.token_y_mint.to_account_info(),
                signer: accounts.treasury.to_account_info(),
                token_x_program: accounts.token_x_program.to_account_info(),
                token_y_program: accounts.token_y_program.to_account_info(),
                event_authority: accounts.dlmm_pro_event_authority.to_account_info(),
                program: accounts.dlmm_pro_program.to_account_info(),
            },
            &[treasury_seeds],
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        parameters,
        remaining_accounts_info,
    )
}

/// The remaining accounts are the transfer hook accounts that `remaining_accounts_info`
/// describes, then the tick arrays of the slots in `bitmap`.
pub fn claim_fee<'info>(
    ctx: Context<'info, ManageLiquidity<'info>>,
    bitmap: u64,
    minimum_amount_x: u64,
    minimum_amount_y: u64,
    remaining_accounts_info: RemainingAccountsInfo,
) -> Result<()> {
    let accounts = ctx.accounts;
    let authority = accounts.authority.key();
    let treasury_seeds: &[&[u8]] = &[TREASURY_SEED, authority.as_ref(), &[ctx.bumps.treasury]];

    let hook_accounts_len = remaining_accounts_info
        .slices
        .iter()
        .map(|slice| usize::from(slice.length))
        .sum();
    let (hook_accounts, tick_arrays) = ctx
        .remaining_accounts
        .split_at_checked(hook_accounts_len)
        .ok_or(ProgramError::NotEnoughAccountKeys)?;

    // `claim_fee` pays only the fees already credited to the position, and only the treasury can
    // sign the instruction that credits them.
    dlmm_pro::cpi::refresh_fees_and_rewards(
        CpiContext::new_with_signer(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::RefreshFeesAndRewards {
                pool: accounts.pool.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
                position: accounts.position.to_account_info(),
                nft_account: accounts.position_nft_account.to_account_info(),
                signer: accounts.treasury.to_account_info(),
                event_authority: accounts.dlmm_pro_event_authority.to_account_info(),
                program: accounts.dlmm_pro_program.to_account_info(),
            },
            &[treasury_seeds],
        )
        .with_remaining_accounts(tick_arrays.to_vec()),
        bitmap,
    )?;

    dlmm_pro::cpi::claim_fee(
        CpiContext::new_with_signer(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::ClaimFee {
                pool: accounts.pool.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
                position: accounts.position.to_account_info(),
                nft_account: accounts.position_nft_account.to_account_info(),
                signer: accounts.treasury.to_account_info(),
                reserve_x: accounts.reserve_x.to_account_info(),
                reserve_y: accounts.reserve_y.to_account_info(),
                user_token_x: accounts.treasury_token_x.to_account_info(),
                user_token_y: accounts.treasury_token_y.to_account_info(),
                token_x_mint: accounts.token_x_mint.to_account_info(),
                token_y_mint: accounts.token_y_mint.to_account_info(),
                token_x_program: accounts.token_x_program.to_account_info(),
                token_y_program: accounts.token_y_program.to_account_info(),
                memo_program: accounts.memo_program.to_account_info(),
                event_authority: accounts.dlmm_pro_event_authority.to_account_info(),
                program: accounts.dlmm_pro_program.to_account_info(),
            },
            &[treasury_seeds],
        )
        .with_remaining_accounts(hook_accounts.to_vec()),
        minimum_amount_x,
        minimum_amount_y,
        remaining_accounts_info,
    )
}

/// The remaining accounts are the same as for `add_liquidity`.
pub fn remove_liquidity<'info>(
    ctx: Context<'info, ManageLiquidity<'info>>,
    parameters: RemoveLiquidityParameters,
    remaining_accounts_info: RemainingAccountsInfo,
) -> Result<()> {
    let accounts = ctx.accounts;
    let authority = accounts.authority.key();
    let treasury_seeds: &[&[u8]] = &[TREASURY_SEED, authority.as_ref(), &[ctx.bumps.treasury]];

    dlmm_pro::cpi::remove_liquidity(
        CpiContext::new_with_signer(
            accounts.dlmm_pro_program.key(),
            dlmm_pro::cpi::accounts::RemoveLiquidity {
                pool: accounts.pool.to_account_info(),
                pool_authority: accounts.pool_authority.to_account_info(),
                position: accounts.position.to_account_info(),
                nft_account: accounts.position_nft_account.to_account_info(),
                tick_array_bitmap_extension: accounts
                    .tick_array_bitmap_extension
                    .as_ref()
                    .map(|account| account.to_account_info()),
                user_token_x: accounts.treasury_token_x.to_account_info(),
                user_token_y: accounts.treasury_token_y.to_account_info(),
                reserve_x: accounts.reserve_x.to_account_info(),
                reserve_y: accounts.reserve_y.to_account_info(),
                token_x_mint: accounts.token_x_mint.to_account_info(),
                token_y_mint: accounts.token_y_mint.to_account_info(),
                signer: accounts.treasury.to_account_info(),
                token_x_program: accounts.token_x_program.to_account_info(),
                token_y_program: accounts.token_y_program.to_account_info(),
                memo_program: accounts.memo_program.to_account_info(),
                event_authority: accounts.dlmm_pro_event_authority.to_account_info(),
                program: accounts.dlmm_pro_program.to_account_info(),
            },
            &[treasury_seeds],
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        parameters,
        remaining_accounts_info,
    )
}
