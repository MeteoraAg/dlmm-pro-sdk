"""Liquidity and the amounts behind it."""

from typing import NamedTuple

from ._math import Q64, div_up, u64
from .errors import InvalidParameterError
from .tick import sqrt_price_at_tick


class Amounts(NamedTuple):
    """An amount of both tokens, in their smallest units."""

    x: int
    y: int

    def plus(self, other: "Amounts") -> "Amounts":
        return Amounts(self.x + other.x, self.y + other.y)


class PoolPrice(NamedTuple):
    """Where the price of a pool is."""

    sqrt_price: int
    """Q64.64."""
    tick_id: int
    """The highest tick whose liquidity is in use.

    It is one below the tick of the price when the price came down to that tick.
    """


def liquidity_from_amounts(
    price: PoolPrice, lower_id: int, upper_id: int, amount_x: int, amount_y: int
) -> int:
    """Returns the most liquidity that amounts can pay for in a range.

    The amounts are what arrives in the pool, after transfer fees.
    """
    lower, upper = _sqrt_prices(lower_id, upper_id)
    if price.tick_id < lower_id:
        liquidity = _liquidity_from_x(lower, upper, amount_x)
    elif price.tick_id >= upper_id:
        liquidity = _liquidity_from_y(lower, upper, amount_y)
    elif price.sqrt_price <= lower:
        liquidity = _liquidity_from_x(price.sqrt_price, upper, amount_x)
    elif price.sqrt_price >= upper:
        liquidity = _liquidity_from_y(lower, price.sqrt_price, amount_y)
    else:
        liquidity = min(
            _liquidity_from_x(price.sqrt_price, upper, amount_x),
            _liquidity_from_y(lower, price.sqrt_price, amount_y),
        )
    if liquidity == 0:
        raise InvalidParameterError(f"the amounts are too small for range {lower_id} to {upper_id}")
    return liquidity


def deposit_amounts(price: PoolPrice, lower_id: int, upper_id: int, liquidity: int) -> Amounts:
    """Returns what the pool has to receive for liquidity in a range."""
    return _range_amounts(price, lower_id, upper_id, liquidity, round_up=True)


def withdraw_amounts(price: PoolPrice, lower_id: int, upper_id: int, liquidity: int) -> Amounts:
    """Returns what the pool pays out for liquidity in a range."""
    return _range_amounts(price, lower_id, upper_id, liquidity, round_up=False)


def _range_amounts(
    price: PoolPrice, lower_id: int, upper_id: int, liquidity: int, *, round_up: bool
) -> Amounts:
    lower, upper = _sqrt_prices(lower_id, upper_id)
    # Token X covers the range above the price and token Y the range below it.
    middle = price.sqrt_price
    if price.tick_id < lower_id:
        middle = lower
    elif price.tick_id >= upper_id:
        middle = upper
    if not lower <= middle <= upper:
        raise InvalidParameterError("the tick and the sqrt price do not match")
    return Amounts(
        u64(amount_x_between(middle, upper, liquidity, round_up=round_up)),
        u64(amount_y_between(lower, middle, liquidity, round_up=round_up)),
    )


def _sqrt_prices(lower_id: int, upper_id: int) -> tuple[int, int]:
    if lower_id >= upper_id:
        raise InvalidParameterError(f"range {lower_id} to {upper_id}")
    return sqrt_price_at_tick(lower_id), sqrt_price_at_tick(upper_id)


def amount_x_between(lower: int, upper: int, liquidity: int, *, round_up: bool) -> int:
    numerator, denominator = (upper - lower) * liquidity << 64, lower * upper
    return div_up(numerator, denominator) if round_up else numerator // denominator


def amount_y_between(lower: int, upper: int, liquidity: int, *, round_up: bool) -> int:
    numerator = (upper - lower) * liquidity
    return div_up(numerator, Q64) if round_up else numerator >> 64


def _liquidity_from_x(lower: int, upper: int, amount: int) -> int:
    return amount * lower * upper // (upper - lower) >> 64


def _liquidity_from_y(lower: int, upper: int, amount: int) -> int:
    return (amount << 64) // (upper - lower)
