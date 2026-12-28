use anchor_lang::prelude::*;

pub mod instructions;

use instructions::*;

declare_id!("CpiExampLe111111111111111111111111111111111");

declare_program!(dlmm_pro);

use dlmm_pro::types::{
    AddLiquidityByWeightParameters, AddLiquidityImbalanceParameters, AddLiquidityParameters,
    CancelLimitOrderParameters, ClaimPartnerFeeParameters, InitializePoolWithDynamicParameters,
    LockPermanentPositionParameters, LockVestingPositionParameters, OpenLimitOrderParameters,
    OpenPositionParameters, RemainingAccountsInfo, RemoveLiquidityByBpsParameters,
    RemoveLiquidityParameters, RemovePositionParameters, SetRewardEmissionParameters,
    SwapExactInParameters, SwapPartialFillParameters,
};

#[program]
pub mod cpi_example {
    use super::*;

    // Swaps

    /// Swaps an exact amount and returns what the user received.
    pub fn swap<'info>(
        ctx: Context<'info, Swap<'info>>,
        parameters: SwapExactInParameters,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<u64> {
        instructions::swap(ctx, parameters, remaining_accounts_info)
    }

    /// Swaps as much of the input as it can and returns what the user received.
    pub fn swap_partial_fill<'info>(
        ctx: Context<'info, SwapPartialFill<'info>>,
        parameters: SwapPartialFillParameters,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<u64> {
        instructions::swap_partial_fill(ctx, parameters, remaining_accounts_info)
    }

    // Pools

    /// Creates a pool with the fees and settings of a static config.
    pub fn initialize_pool_with_static_config(
        ctx: Context<InitializePoolWithStaticConfig>,
        initial_sqrt_price: u128,
    ) -> Result<()> {
        instructions::initialize_pool_with_static_config(ctx, initial_sqrt_price)
    }

    /// Creates a pool with the fees and settings the creator picks.
    pub fn initialize_pool_with_dynamic_config(
        ctx: Context<InitializePoolWithDynamicConfig>,
        parameters: InitializePoolWithDynamicParameters,
    ) -> Result<()> {
        instructions::initialize_pool_with_dynamic_config(ctx, parameters)
    }

    /// Creates the launch pool of a token pair. The payer has to hold both tokens.
    pub fn initialize_launch_pool(
        ctx: Context<InitializeLaunchPool>,
        parameters: InitializePoolWithDynamicParameters,
    ) -> Result<()> {
        instructions::initialize_launch_pool(ctx, parameters)
    }

    /// Creates a tick array of a pool.
    pub fn initialize_tick_array(ctx: Context<InitializeTickArray>, index: i32) -> Result<()> {
        instructions::initialize_tick_array(ctx, index)
    }

    /// Creates the bitmap for the tick arrays far from the price of 1.
    pub fn initialize_tick_bitmap_extension(
        ctx: Context<InitializeTickBitmapExtension>,
    ) -> Result<()> {
        instructions::initialize_tick_bitmap_extension(ctx)
    }

    /// Makes room for more price observations in a pool's oracle.
    pub fn increase_oracle_length(
        ctx: Context<IncreaseOracleLength>,
        length_to_add: u16,
    ) -> Result<()> {
        instructions::increase_oracle_length(ctx, length_to_add)
    }

    // Positions

    /// Creates an empty position and mints its NFT to the owner.
    pub fn open_position<'info>(
        ctx: Context<'info, OpenPosition<'info>>,
        parameters: OpenPositionParameters,
    ) -> Result<()> {
        instructions::open_position(ctx, parameters)
    }

    /// Adds price ranges to a position.
    pub fn expand_position<'info>(
        ctx: Context<'info, ExpandPosition<'info>>,
        parameters: OpenPositionParameters,
    ) -> Result<()> {
        instructions::expand_position(ctx, parameters)
    }

    /// Removes empty price ranges from a position.
    pub fn remove_position<'info>(
        ctx: Context<'info, RemovePosition<'info>>,
        parameters: RemovePositionParameters,
    ) -> Result<()> {
        instructions::remove_position(ctx, parameters)
    }

    /// Closes an empty position and frees its rent.
    pub fn close_position<'info>(ctx: Context<'info, ClosePosition<'info>>) -> Result<()> {
        instructions::close_position(ctx)
    }

    /// Sets what the NFT's delegate may do with a position.
    pub fn update_position_delegate_permission(
        ctx: Context<UpdatePositionDelegatePermission>,
        permission: u32,
    ) -> Result<()> {
        instructions::update_position_delegate_permission(ctx, permission)
    }

    // Liquidity

    /// Adds the given liquidity to ranges of a position.
    pub fn add_liquidity<'info>(
        ctx: Context<'info, AddLiquidity<'info>>,
        parameters: AddLiquidityParameters,
        remaining_account_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::add_liquidity(ctx, parameters, remaining_account_info)
    }

    /// Adds liquidity to ranges of a position in proportion to their weights.
    pub fn add_liquidity_by_weight<'info>(
        ctx: Context<'info, AddLiquidityByWeight<'info>>,
        parameters: AddLiquidityByWeightParameters,
        remaining_account_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::add_liquidity_by_weight(ctx, parameters, remaining_account_info)
    }

    /// Adds as much liquidity to one range as the amounts allow.
    pub fn add_liquidity_imbalance<'info>(
        ctx: Context<'info, AddLiquidityImbalance<'info>>,
        parameters: AddLiquidityImbalanceParameters,
        remaining_account_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::add_liquidity_imbalance(ctx, parameters, remaining_account_info)
    }

    /// Removes the given liquidity from ranges of a position.
    pub fn remove_liquidity<'info>(
        ctx: Context<'info, RemoveLiquidity<'info>>,
        parameters: RemoveLiquidityParameters,
        remaining_account_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::remove_liquidity(ctx, parameters, remaining_account_info)
    }

    /// Removes a share of the liquidity of a position.
    pub fn remove_liquidity_by_bps<'info>(
        ctx: Context<'info, RemoveLiquidityByBps<'info>>,
        parameters: RemoveLiquidityByBpsParameters,
        remaining_account_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::remove_liquidity_by_bps(ctx, parameters, remaining_account_info)
    }

    // Fees and rewards

    /// Credits the fees and rewards earned so far to a position.
    pub fn refresh_fees_and_rewards<'info>(
        ctx: Context<'info, RefreshFeesAndRewards<'info>>,
        bitmap: u64,
    ) -> Result<()> {
        instructions::refresh_fees_and_rewards(ctx, bitmap)
    }

    /// Claims the fees credited to a position.
    pub fn claim_fee<'info>(
        ctx: Context<'info, ClaimFee<'info>>,
        min_amount_x: u64,
        min_amount_y: u64,
        remaining_account_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::claim_fee(ctx, min_amount_x, min_amount_y, remaining_account_info)
    }

    /// Claims a reward credited to a position.
    pub fn claim_reward<'info>(
        ctx: Context<'info, ClaimReward<'info>>,
        reward_index: u8,
        min_amount: u64,
        remaining_account_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::claim_reward(ctx, reward_index, min_amount, remaining_account_info)
    }

    // Locks

    /// Locks liquidity of a position, to be released on a schedule.
    pub fn lock_vesting_position(
        ctx: Context<LockVestingPosition>,
        parameters: LockVestingPositionParameters,
    ) -> Result<()> {
        instructions::lock_vesting_position(ctx, parameters)
    }

    /// Locks liquidity of a position for good.
    pub fn lock_permanent_position(
        ctx: Context<LockPermanentPosition>,
        parameters: LockPermanentPositionParameters,
    ) -> Result<()> {
        instructions::lock_permanent_position(ctx, parameters)
    }

    // Limit orders

    /// Places a limit order and mints its NFT to the owner.
    pub fn open_limit_order<'info>(
        ctx: Context<'info, OpenLimitOrder<'info>>,
        parameters: OpenLimitOrderParameters,
        remaining_account_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::open_limit_order(ctx, parameters, remaining_account_info)
    }

    /// Withdraws ticks of a limit order, filled or not.
    pub fn cancel_limit_order<'info>(
        ctx: Context<'info, CancelLimitOrder<'info>>,
        parameters: CancelLimitOrderParameters,
        remaining_account_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::cancel_limit_order(ctx, parameters, remaining_account_info)
    }

    /// Closes an empty limit order and frees its rent.
    pub fn close_limit_order<'info>(ctx: Context<'info, CloseLimitOrder<'info>>) -> Result<()> {
        instructions::close_limit_order(ctx)
    }

    /// Sets what the NFT's delegate may do with a limit order.
    pub fn update_limit_order_delegate_permission(
        ctx: Context<UpdateLimitOrderDelegatePermission>,
        permission: u32,
    ) -> Result<()> {
        instructions::update_limit_order_delegate_permission(ctx, permission)
    }

    // Reward and partner side

    /// Adds a reward to a pool. The pool creator can sign for reward index 0.
    pub fn initialize_reward(ctx: Context<InitializeReward>, index: u8) -> Result<()> {
        instructions::initialize_reward(ctx, index)
    }

    /// Funds a reward and sets how fast it pays out.
    pub fn set_reward_emission<'info>(
        ctx: Context<'info, SetRewardEmission<'info>>,
        parameters: SetRewardEmissionParameters,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::set_reward_emission(ctx, parameters, remaining_accounts_info)
    }

    /// Changes who manages a reward. The pool creator can sign for reward index 0.
    pub fn update_reward_authority(ctx: Context<UpdateRewardAuthority>, index: u8) -> Result<()> {
        instructions::update_reward_authority(ctx, index)
    }

    /// Returns the rewards of the time the pool had no active liquidity.
    pub fn withdraw_ineligible_rewards<'info>(
        ctx: Context<'info, WithdrawIneligibleRewards<'info>>,
        index: u8,
        min_amount: u64,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::withdraw_ineligible_rewards(ctx, index, min_amount, remaining_accounts_info)
    }

    /// Claims the partner's share of the fees.
    pub fn claim_partner_fee<'info>(
        ctx: Context<'info, ClaimPartnerFee<'info>>,
        parameters: ClaimPartnerFeeParameters,
        remaining_accounts_info: RemainingAccountsInfo,
    ) -> Result<()> {
        instructions::claim_partner_fee(ctx, parameters, remaining_accounts_info)
    }
}
