"""The trading fee of a pool and what its positions have earned."""

from collections.abc import Callable
from enum import IntEnum

from solders.clock import Clock

from ._codec import Reader
from ._math import I128_MAX, Q64, U128_MAX, div_up, u64
from .accounts import Pool, Position, PositionRange, Tick
from .curve import Amounts
from .errors import InvalidParameterError, MathOverflowError
from .idl.constants import MAX_BASIS_POINT, MAX_FEE_NUMERATOR
from .idl.types import BaseFeeConfig, DynamicFeeConfig, VariableFee

# A pool keeps the price that its volatility is measured from for this many seconds.
_MAX_REFERENCE_AGE = 3_600
# Divides variable_fee_control * volatility^2 into a fee numerator.
_VARIABLE_FEE_SCALE = 100_000_000_000


class BaseFeeMode(IntEnum):
    FIXED = 0
    TIME_SCHEDULER_LINEAR = 1
    TIME_SCHEDULER_EXPONENTIAL = 2
    MARKET_CAP_SCHEDULER_LINEAR = 3
    MARKET_CAP_SCHEDULER_EXPONENTIAL = 4


def trading_fee_numerator(pool: Pool, clock: Clock) -> int:
    """Returns the base and dynamic fee of a swap, over `FEE_DENOMINATOR`."""
    data = pool.data
    elapsed = pool.current_point(clock) - data.activation_point
    base = _base_fee(data.fee_config.base_fee, elapsed, data.sqrt_price, data.init_sqrt_price)
    dynamic = _dynamic_fee(
        data.variable_fee, data.fee_config.dynamic_fee, data.sqrt_price, clock.unix_timestamp
    )
    return min(base + dynamic, MAX_FEE_NUMERATOR)


def _base_fee(config: BaseFeeConfig, elapsed: int, sqrt_price: int, init_sqrt_price: int) -> int:
    reader = Reader(config.data)
    cliff = reader.u64()
    if config.base_fee_mode == BaseFeeMode.FIXED:
        return cliff
    if config.base_fee_mode in {
        BaseFeeMode.TIME_SCHEDULER_LINEAR,
        BaseFeeMode.TIME_SCHEDULER_EXPONENTIAL,
    }:
        frequency, reduction, periods = reader.u64(), reader.u64(), reader.u16()
        # Before activation, when only whitelisted wallets trade, the fee is the lowest.
        period = periods
        if elapsed >= 0 and frequency:
            period = min(elapsed // frequency, periods)
        is_linear = config.base_fee_mode == BaseFeeMode.TIME_SCHEDULER_LINEAR
    elif config.base_fee_mode in {
        BaseFeeMode.MARKET_CAP_SCHEDULER_LINEAR,
        BaseFeeMode.MARKET_CAP_SCHEDULER_EXPONENTIAL,
    }:
        reduction, step_bps, duration = reader.u64(), reader.u32(), reader.u32()
        period = periods = reader.u16()
        if 0 <= elapsed <= duration and step_bps and init_sqrt_price:
            rise_bps = (sqrt_price - init_sqrt_price) * MAX_BASIS_POINT // init_sqrt_price
            period = min(max(rise_bps, 0) // step_bps, periods)
        is_linear = config.base_fee_mode == BaseFeeMode.MARKET_CAP_SCHEDULER_LINEAR
    else:
        raise InvalidParameterError(f"base fee mode {config.base_fee_mode}")
    if is_linear:
        return u64(cliff - u64(period * reduction))
    if reduction > MAX_BASIS_POINT:
        raise MathOverflowError(f"fee reduction of {reduction} bps")
    remaining = _power_q64(Q64 - reduction * Q64 // MAX_BASIS_POINT, period)
    if remaining == 0:
        raise MathOverflowError("the fee schedule reaches 0")
    return cliff * remaining >> 64


def _power_q64(base: int, exponent: int) -> int:
    result = Q64
    while exponent:
        if exponent & 1:
            result = result * base >> 64
        base = base * base >> 64
        exponent >>= 1
    return result


def _dynamic_fee(state: VariableFee, config: DynamicFeeConfig, sqrt_price: int, now: int) -> int:
    if not config.initialized:
        return 0
    accumulator = _volatility(state, config, sqrt_price, now)
    return u64(div_up(config.variable_fee_control * accumulator**2, _VARIABLE_FEE_SCALE))


def _volatility(state: VariableFee, config: DynamicFeeConfig, sqrt_price: int, now: int) -> int:
    """Returns the volatility that a swap is charged for.

    The swap first moves the references, by how old they and the last significant swap are.
    """
    reference_price, reference = state.sqrt_price_reference, state.volatility_reference
    last = max(state.last_reference_timestamp, state.last_significant_swap_timestamp)
    if now - state.last_reference_timestamp > _MAX_REFERENCE_AGE:
        reference_price, reference = sqrt_price, 0
    elif (elapsed := max(now - last, 0)) >= config.filter_period:
        reference_price, reference = sqrt_price, 0
        if elapsed < config.decay_period:
            reference = state.volatility_accumulator * config.reduction_factor // MAX_BASIS_POINT
    lower, higher = sorted((sqrt_price, reference_price))
    if lower == 0:
        raise MathOverflowError("the pool has no reference price")
    # The ticks between the prices are about 20000 * higher / lower - 20000.
    scale = 2 * MAX_BASIS_POINT
    delta = max(min(higher * scale, U128_MAX) // lower - scale, 0)
    return min(delta * MAX_BASIS_POINT + reference, config.max_volatility_accumulator)


def claimable_fees(
    pool: Pool, position: Position, find_tick: Callable[[int], Tick | None]
) -> Amounts:
    """Returns the fees that a claim of a position pays out, before transfer fees.

    Of a range without its ticks only the fees up to the last refresh are known.
    """
    total = Amounts(0, 0)
    for item in position.ranges:
        total = total.plus(_range_fees(pool, item, find_tick))
    return Amounts(u64(total.x), u64(total.y))


def _range_fees(
    pool: Pool, item: PositionRange, find_tick: Callable[[int], Tick | None]
) -> Amounts:
    pending = Amounts(item.pending_fee_x, item.pending_fee_y)
    lower, upper = find_tick(item.lower_id), find_tick(item.upper_id)
    if item.liquidity == 0 or lower is None or upper is None:
        return pending
    data = pool.data
    growth_x = _growth_inside(
        pool, data.fee_growth_global_x, lower, upper, lambda tick: tick.fee_growth_outside_x
    )
    growth_y = _growth_inside(
        pool, data.fee_growth_global_y, lower, upper, lambda tick: tick.fee_growth_outside_y
    )
    earned_x = _growth_since(item.fee_growth_checkpoint_x, growth_x) * item.liquidity >> 64
    earned_y = _growth_since(item.fee_growth_checkpoint_y, growth_y) * item.liquidity >> 64
    return pending.plus(Amounts(earned_x, earned_y))


def _growth_since(checkpoint: int, growth: int) -> int:
    since = growth - checkpoint & U128_MAX
    # It is negative if the pool or the ticks are older than the position.
    return 0 if since > I128_MAX else since


def _growth_inside(
    pool: Pool, growth: int, lower: Tick, upper: Tick, outside: Callable[[Tick], int]
) -> int:
    """Returns what a unit of liquidity between two ticks has earned, as Q64.64.

    The counters wrap, so only the difference of two results means something.
    """
    current = pool.data.tick_current_id
    if lower.liquidity_gross == 0:
        below = growth
    else:
        below = outside(lower) if current >= lower.tick_id else growth - outside(lower)
    if upper.liquidity_gross == 0:
        above = 0
    else:
        above = outside(upper) if current < upper.tick_id else growth - outside(upper)
    return growth - below - above & U128_MAX
