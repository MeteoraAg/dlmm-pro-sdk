from dataclasses import replace
from decimal import Decimal
from itertools import islice, takewhile
from typing import Any

import pytest
from vectors import ERRORS, blank_pool, key, load

from dlmm_pro.bitmap import tick_arrays_ahead
from dlmm_pro.errors import InvalidParameterError
from dlmm_pro.idl.types import TickArrayBitmapExtension
from dlmm_pro.price import tick_at_or_above, tick_at_or_below, tick_price
from dlmm_pro.tick import (
    MAX_TICK_ID,
    MIN_TICK_ID,
    align_tick,
    sqrt_price_at_tick,
    tick_array_index,
    tick_at_sqrt_price,
)

VECTORS = load("quotes.json")
PRICES = VECTORS["ticks"]["prices"]
ALIGNED = VECTORS["ticks"]["aligned"]
DECIMALS = [(6, 6), (9, 6), (6, 9), (0, 0), (18, 0), (0, 18)]
SPACINGS = [1, 10, 100, 209]


def walk_params() -> list[Any]:
    params = []
    for number, walk in enumerate(VECTORS["walks"]):
        # Go checks the extension first, then the limit of tick arrays and the tick id limit.
        missing_extension = walk["flag"] and not walk["hasExtension"]
        marks = []
        if walk["limit"] <= 0:
            marks = [pytest.mark.skip(reason="no limit of tick arrays to check")]
        elif not missing_extension and not MIN_TICK_ID <= walk.get("tickIdLimit", 0) <= MAX_TICK_ID:
            marks = [pytest.mark.skip(reason="no tick id limit check in the walk")]
        name = f"{number}-from{walk['current']}-{'down' if walk['swapForY'] else 'up'}"
        params.append(pytest.param(walk, id=name, marks=marks))
    return params


def walk_bitmaps(walk: dict[str, Any]) -> tuple[list[int], TickArrayBitmapExtension]:
    inner = [0] * 16
    positive = [[0] * 8 for _ in range(12)]
    negative = [[0] * 8 for _ in range(12)]
    for index in walk["set"]:
        if -512 <= index < 512:
            inner[(index + 512) // 64] |= 1 << (index + 512) % 64
            continue
        rows, bit = (positive, index - 512) if index >= 512 else (negative, -index - 513)
        rows[bit // 512][bit % 512 // 64] |= 1 << bit % 64
    return inner, TickArrayBitmapExtension(key(10), positive, negative)


@pytest.mark.parametrize("walk", walk_params())
def test_tick_arrays_ahead_matches_typescript(walk: dict[str, Any]) -> None:
    inner, extension = walk_bitmaps(walk)
    pool = blank_pool()
    data = replace(
        pool.data,
        tick_current_id=walk["current"],
        tick_spacing=walk["spacing"],
        is_bitmap_extension_initialized=walk["flag"],
        tick_array_bitmap=inner,
    )
    swap_for_y = walk["swapForY"]

    def indexes() -> list[int]:
        ahead = tick_arrays_ahead(
            replace(pool, data=data),
            extension if walk["hasExtension"] else None,
            swap_for_y=swap_for_y,
        )
        if (limit := walk.get("tickIdLimit")) is not None:
            end = tick_array_index(limit, walk["spacing"])
            ahead = list(takewhile(lambda i: i >= end if swap_for_y else i <= end, ahead))
        return list(islice(ahead, walk["limit"]))

    if error := walk.get("error"):
        with pytest.raises(ERRORS[error]):
            indexes()
    else:
        assert indexes() == (walk.get("want") or [])


@pytest.mark.parametrize("case", PRICES, ids=lambda c: str(c["tick"]))
def test_tick_sqrt_prices_match_typescript(case: dict[str, Any]) -> None:
    if not case.get("sqrtPrice"):
        with pytest.raises(InvalidParameterError):
            sqrt_price_at_tick(case["tick"])
        return
    sqrt_price = sqrt_price_at_tick(case["tick"])
    assert sqrt_price == int(case["sqrtPrice"])
    for offset, want in zip((-1, 0, 1), case["at"], strict=True):
        if want is None:
            with pytest.raises(InvalidParameterError):
                tick_at_sqrt_price(sqrt_price + offset)
        else:
            assert tick_at_sqrt_price(sqrt_price + offset) == want


@pytest.mark.parametrize("row", ALIGNED, ids=lambda r: f"{r[0]}-spacing{r[1]}")
def test_aligned_ticks_match_typescript(row: list[int]) -> None:
    tick, spacing, index, aligned, _ = row
    assert tick_array_index(tick, spacing) == index
    assert align_tick(tick, spacing) == aligned


def usable_ticks(spacing: int) -> list[int]:
    highest = align_tick(MAX_TICK_ID, spacing)
    near = [-200_000, -54_321, -1_000, -2, -1, 0, 1, 2, 1_000, 54_321, 200_000]
    return sorted({-highest, highest, *(align_tick(tick, spacing) for tick in near)})


@pytest.mark.parametrize("decimals", DECIMALS, ids=lambda d: f"{d[0]}-{d[1]}")
@pytest.mark.parametrize("spacing", SPACINGS)
def test_the_price_of_a_tick_finds_the_tick(spacing: int, decimals: tuple[int, int]) -> None:
    failures = []
    for tick in usable_ticks(spacing):
        price = tick_price(tick, *decimals)
        for find in (tick_at_or_below, tick_at_or_above):
            try:
                found = find(price, *decimals, spacing)
            except InvalidParameterError as error:
                failures.append(f"{find.__name__} of tick {tick}: {error}")
                continue
            if found != tick:
                failures.append(f"{find.__name__} of tick {tick}: {found}")
    assert not failures, "\n".join(failures)


@pytest.mark.parametrize("tick", [-200_000, -10, 0, 200_000])
@pytest.mark.parametrize("spacing", [1, 10])
def test_a_price_between_ticks_rounds_down_and_up(tick: int, spacing: int) -> None:
    price = (tick_price(tick, 9, 6) + tick_price(tick + spacing, 9, 6)) / 2
    assert tick_at_or_below(price, 9, 6, spacing) == tick
    assert tick_at_or_above(price, 9, 6, spacing) == tick + spacing


@pytest.mark.parametrize("price", ["0", "-1", "1e-30", "1e30"])
def test_a_price_outside_the_range_is_refused(price: str) -> None:
    for find in (tick_at_or_below, tick_at_or_above):
        with pytest.raises(InvalidParameterError):
            find(Decimal(price), 6, 6, 1)
