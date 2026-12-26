use anchor_lang::prelude::*;

pub mod instructions;

use instructions::*;

declare_id!("CpiExampLe111111111111111111111111111111111");

declare_program!(dlmm_pro);

use dlmm_pro::types::{
    AddLiquidityParameters, OpenPositionParameters, RemainingAccountsInfo,
    RemoveLiquidityParameters,
};

/// The treasury is a PDA of this seed and its authority's address. It owns the position and the
/// tokens in its token accounts, and only its authority can use it.
#[constant]
pub const TREASURY_SEED: &[u8] = b"treasury";

#[program]
pub mod cpi_example {
    use super::*;

    /// Swaps an exact amount from the user's wallet and returns what the user received.
    pub fn swap<'info>(
        ctx: Context<'info, Swap<'info>>,
        amount_in: u64,
        minimum_amount_out: u64,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<u64> {
        instructions::swap(ctx, amount_in, minimum_amount_out, remaining_accounts_info)
    }

    /// Creates an empty position for the treasury.
    pub fn open_position<'info>(
        ctx: Context<'info, OpenPosition<'info>>,
        parameters: OpenPositionParameters,
    ) -> Result<()> {
        instructions::open_position(ctx, parameters)
    }

    /// Adds liquidity to the position with the treasury's tokens.
    pub fn add_liquidity<'info>(
        ctx: Context<'info, ManageLiquidity<'info>>,
        parameters: AddLiquidityParameters,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::add_liquidity(ctx, parameters, remaining_accounts_info)
    }

    /// Accrues the fees of the slots in `bitmap` and claims the position's fees into the treasury.
    pub fn claim_fee<'info>(
        ctx: Context<'info, ManageLiquidity<'info>>,
        bitmap: u64,
        minimum_amount_x: u64,
        minimum_amount_y: u64,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::claim_fee(
            ctx,
            bitmap,
            minimum_amount_x,
            minimum_amount_y,
            remaining_accounts_info,
        )
    }

    /// Removes liquidity from the position into the treasury.
    pub fn remove_liquidity<'info>(
        ctx: Context<'info, ManageLiquidity<'info>>,
        parameters: RemoveLiquidityParameters,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::remove_liquidity(ctx, parameters, remaining_accounts_info)
    }

    /// Closes the empty position and returns its rent to the authority.
    pub fn close_position<'info>(ctx: Context<'info, ClosePosition<'info>>) -> Result<()> {
        instructions::close_position(ctx)
    }

    /// Sends the treasury's tokens to the authority.
    pub fn withdraw<'info>(ctx: Context<'info, Withdraw<'info>>, amount: u64) -> Result<()> {
        instructions::withdraw(ctx, amount)
    }
}
