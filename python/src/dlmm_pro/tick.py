"""Ticks, their sqrt prices and the tick arrays that hold them."""

import math
from collections.abc import Iterable
from functools import lru_cache
from typing import Final

from ._math import Q64
from .errors import InvalidParameterError
from .idl.constants import (
    BITMAP_SIZE,
    MAX_SQRT_PRICE,
    MAX_TICK_SPACING,
    MAX_TICKS_PER_ARRAY,
    MIN_SQRT_PRICE,
)

MIN_TICK_ID: Final = -443_636
MAX_TICK_ID: Final = 443_636

# 1.0001^(2^i / 2) in Q96.
_POSITIVE_FACTORS = (
    79232123823359799118286999567,
    79236085330515764027303304731,
    79244008939048815603706035061,
    79259858533276714757314932305,
    79291567232598584799939703904,
    79355022692464371645785046466,
    79482085999252804386437311141,
    79736823300114093921829183326,
    80248749790819932309965073892,
    81282483887344747381513967011,
    83390072131320151908154831281,
    87770609709833776024991924138,
    97234110755111693312479820773,
    119332217159966728226237229890,
    179736315981702064433883588727,
    407748233172238350107850275304,
    2098478828474011932436660412517,
    55581415166113811149459800483533,
    38992368544603139932233054999993551,
)
# 1.0001^(-2^i / 2) in Q64.
_NEGATIVE_FACTORS = (
    18445821805675392311,
    18444899583751176498,
    18443055278223354162,
    18439367220385604838,
    18431993317065449817,
    18417254355718160513,
    18387811781193591352,
    18329067761203520168,
    18212142134806087854,
    17980523815641551639,
    17526086738831147013,
    16651378430235024244,
    15030750278693429944,
    12247334978882834399,
    8131365268884726200,
    3584323654723342297,
    696457651847595233,
    26294789957452057,
    37481735321082,
)
_LOG_TICK = math.log(1.0001) / 2


@lru_cache(maxsize=8192)
def sqrt_price_at_tick(tick_id: int) -> int:
    """Returns the sqrt price of a tick, as Q64.64.

    The price of a tick is 1.0001^tick_id, in the smallest units of token Y for one of token X.
    """
    if not MIN_TICK_ID <= tick_id <= MAX_TICK_ID:
        raise InvalidParameterError(f"tick {tick_id} is outside {MIN_TICK_ID} to {MAX_TICK_ID}")
    factors, precision = (_NEGATIVE_FACTORS, 64) if tick_id < 0 else (_POSITIVE_FACTORS, 96)
    power, exponent = 1 << precision, abs(tick_id)
    for factor in factors:
        if exponent & 1:
            power = power * factor >> precision
        exponent >>= 1
    return power >> (precision - 64)


def tick_at_sqrt_price(sqrt_price: int) -> int:
    """Returns the tick at or below a Q64.64 sqrt price."""
    if not MIN_SQRT_PRICE <= sqrt_price <= MAX_SQRT_PRICE:
        raise InvalidParameterError(f"sqrt price {sqrt_price} is outside the range of a pool")
    # The logarithm is at most one tick off.
    tick_id = math.floor(math.log(sqrt_price / Q64) / _LOG_TICK)
    tick_id = min(max(tick_id, MIN_TICK_ID), MAX_TICK_ID)
    while sqrt_price_at_tick(tick_id) > sqrt_price:
        tick_id -= 1
    while tick_id < MAX_TICK_ID and sqrt_price_at_tick(tick_id + 1) <= sqrt_price:
        tick_id += 1
    return tick_id


def align_tick(tick_id: int, tick_spacing: int) -> int:
    """Returns the usable tick at or below a tick.

    Ranges and orders can only use multiples of the pool's tick spacing.
    """
    check_tick_spacing(tick_spacing)
    return tick_id // tick_spacing * tick_spacing


def tick_array_index(tick_id: int, tick_spacing: int) -> int:
    """Returns the index of the tick array that covers a tick."""
    check_tick_spacing(tick_spacing)
    return tick_id // (tick_spacing * MAX_TICKS_PER_ARRAY)


def tick_array_indexes(tick_ids: Iterable[int], tick_spacing: int) -> list[int]:
    """Returns the tick arrays that cover ticks, each once and in ascending order."""
    return sorted({tick_array_index(tick_id, tick_spacing) for tick_id in tick_ids})


def is_outer_tick_array(index: int) -> bool:
    """Tells if a tick array is in the bitmap extension and not in the pool's own bitmap."""
    return not -BITMAP_SIZE <= index < BITMAP_SIZE


def check_tick_spacing(tick_spacing: int) -> None:
    if not 0 < tick_spacing <= MAX_TICK_SPACING:
        raise InvalidParameterError(f"tick spacing {tick_spacing}")
