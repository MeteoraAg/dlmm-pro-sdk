"""Prices of a whole token X in whole tokens Y."""

from decimal import Decimal, localcontext
from fractions import Fraction
from math import isqrt

from ._math import Q128
from .errors import InvalidParameterError
from .idl.constants import MAX_SQRT_PRICE, MIN_SQRT_PRICE
from .tick import align_tick, sqrt_price_at_tick, tick_at_sqrt_price

_PRECISION = 28
# A price this close to a tick counts as the price of the tick, so that one from tick_price
# finds its tick again.
_ROUNDING_NOISE = Fraction(1, 10**12)


def price_from_sqrt_price(sqrt_price: int, decimals_x: int, decimals_y: int) -> Decimal:
    with localcontext(prec=_PRECISION + 20) as exact:
        price = Decimal(sqrt_price) ** 2 / Q128
        exact.prec = _PRECISION
        return price.scaleb(decimals_x - decimals_y)


def sqrt_price_from_price(price: Decimal | Fraction, decimals_x: int, decimals_y: int) -> int:
    """Returns the Q64.64 square root of a price, rounded down."""
    if not price > 0:
        raise InvalidParameterError(f"price {price} is not positive")
    raw = Fraction(price) * Fraction(10) ** (decimals_y - decimals_x)
    return isqrt(raw.numerator * Q128 // raw.denominator)


def tick_price(tick_id: int, decimals_x: int, decimals_y: int) -> Decimal:
    return price_from_sqrt_price(sqrt_price_at_tick(tick_id), decimals_x, decimals_y)


def tick_at_or_below(price: Decimal, decimals_x: int, decimals_y: int, tick_spacing: int) -> int:
    """Returns the highest multiple of the tick spacing that is not above a price."""
    _, highest = _sqrt_prices(price, decimals_x, decimals_y)
    return align_tick(tick_at_sqrt_price(highest), tick_spacing)


def tick_at_or_above(price: Decimal, decimals_x: int, decimals_y: int, tick_spacing: int) -> int:
    """Returns the lowest multiple of the tick spacing that is not below a price."""
    lowest, _ = _sqrt_prices(price, decimals_x, decimals_y)
    tick_id = tick_at_sqrt_price(lowest)
    if sqrt_price_at_tick(tick_id) < lowest:
        tick_id += 1
    return -align_tick(-tick_id, tick_spacing)


def _sqrt_prices(price: Decimal, decimals_x: int, decimals_y: int) -> tuple[int, int]:
    """Returns the lowest and the highest sqrt price that count as a price."""
    exact = Fraction(price)
    lowest = sqrt_price_from_price(exact * (1 - _ROUNDING_NOISE), decimals_x, decimals_y)
    highest = sqrt_price_from_price(exact * (1 + _ROUNDING_NOISE), decimals_x, decimals_y)
    if highest < MIN_SQRT_PRICE or lowest > MAX_SQRT_PRICE:
        raise InvalidParameterError(f"price {price} is outside the range of a pool")
    return max(lowest, MIN_SQRT_PRICE), min(highest, MAX_SQRT_PRICE)
