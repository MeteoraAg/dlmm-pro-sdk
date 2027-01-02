from decimal import Decimal
from typing import Any

import pytest
from vectors import load

from dlmm_pro.curve import PoolPrice, deposit_amounts, liquidity_from_amounts, withdraw_amounts
from dlmm_pro.errors import InvalidParameterError, MathOverflowError
from dlmm_pro.price import tick_price

VECTORS = load("helpers.json")
REFUSED = (InvalidParameterError, MathOverflowError)


@pytest.mark.parametrize(
    "case",
    VECTORS["liquidity"],
    ids=[
        f"{i}-{c['lower']}to{c['upper']}at{c['tick']}" for i, c in enumerate(VECTORS["liquidity"])
    ],
)
def test_deposits_match_typescript(case: dict[str, Any]) -> None:
    price = PoolPrice(int(case["sqrt"]), case["tick"])
    lower, upper = case["lower"], case["upper"]
    want = case["fromAmounts"]
    amounts = int(case["x"]), int(case["y"])
    if want.get("error"):
        with pytest.raises(REFUSED):
            liquidity_from_amounts(price, lower, upper, *amounts)
    else:
        assert liquidity_from_amounts(price, lower, upper, *amounts) == int(want["liquidity"])
    for name, function in (("deposit", deposit_amounts), ("withdraw", withdraw_amounts)):
        want = case[name]
        if want.get("error"):
            with pytest.raises(REFUSED):
                function(price, lower, upper, int(case["liquidity"]))
        else:
            got = function(price, lower, upper, int(case["liquidity"]))
            assert got == (int(want["x"]), int(want["y"])), name


@pytest.mark.parametrize(
    "case",
    VECTORS["prices"],
    ids=[f"{c['tick']}-{c['x']}-{c['y']}" for c in VECTORS["prices"]],
)
def test_tick_prices_match_typescript(case: dict[str, Any]) -> None:
    want = case["want"]
    for decimals, name in (((0, 0), "raw"), ((case["x"], case["y"]), "ui")):
        if want.get("error"):
            with pytest.raises(REFUSED):
                tick_price(case["tick"], *decimals)
        else:
            expected = Decimal(want[name])
            # The same to 15 significant digits.
            assert abs(tick_price(case["tick"], *decimals) - expected) <= expected * Decimal(
                "1e-15"
            )
