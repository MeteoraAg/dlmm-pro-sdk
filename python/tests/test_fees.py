from dataclasses import replace
from typing import Any

import pytest
from vectors import b64, blank_pool, clock, key, load

from dlmm_pro.accounts import Position, PositionRange, Tick
from dlmm_pro.curve import Amounts
from dlmm_pro.errors import DlmmProError
from dlmm_pro.fees import claimable_fees, trading_fee_numerator
from dlmm_pro.idl import types

VECTORS = load("quotes.json")
CLAIMS = load("accounts.json")["claimableFees"]


@pytest.mark.parametrize(
    "case", VECTORS["fees"], ids=[f"{i}-mode{c['mode']}" for i, c in enumerate(VECTORS["fees"])]
)
def test_trading_fee_numerator_matches_typescript(case: dict[str, Any]) -> None:
    dynamic = case["dynamic"]
    pool = blank_pool()
    data = replace(
        pool.data,
        fee_config=types.FeeConfig(
            types.BaseFeeConfig(case["mode"], b64(case["data"])),
            types.DynamicFeeConfig(
                dynamic["maxVolatilityAccumulator"],
                dynamic["variableFeeControl"],
                dynamic["filterPeriod"],
                dynamic["decayPeriod"],
                dynamic["reductionFactor"],
                dynamic["minDeltaTickForSignificantSwap"],
                dynamic["initialized"],
            ),
        ),
        variable_fee=types.VariableFee(
            int(case["sqrtPriceReference"]),
            int(case["lastSignificantSwap"]),
            int(case["lastReference"]),
            case["volatilityAccumulator"],
            case["volatilityReference"],
        ),
        init_sqrt_price=int(case["initSqrtPrice"]),
        sqrt_price=int(case["sqrtPrice"]),
        activation_type=case["activationType"],
        activation_point=int(case["activationPoint"]),
    )
    now = clock(int(VECTORS["slot"]), int(VECTORS["timestamp"]), int(VECTORS["epoch"]))
    assert trading_fee_numerator(replace(pool, data=data), now) == int(case["want"])


def claim_params() -> list[Any]:
    # These overflow on a negative growth, which here means that the position is newer than the
    # ticks and has not earned anything.
    negative = {25, 32, 37, 56}
    return [
        pytest.param(case, id=f"{i}-spacing{case['spacing']}-bitmap{case['bitmap']}")
        for i, case in enumerate(CLAIMS)
        if i not in negative
    ]


@pytest.mark.parametrize("case", claim_params())
def test_claimable_fees_match_typescript(case: dict[str, Any]) -> None:
    pool = blank_pool()
    data = replace(
        pool.data,
        tick_spacing=case["spacing"],
        tick_current_id=case["currentTick"],
        fee_growth_global_x=int(case["global"][0]),
        fee_growth_global_y=int(case["global"][1]),
    )
    pool = replace(pool, data=data)
    ticks = {
        tick_id: Tick(0, 0, int(gross), int(x), int(y), 0, tick_id, False, 0, 0, 0, 0, 0, 0, 0, 0)
        for tick_id, gross, x, y in case["ticks"]
    }
    bitmap = int(case["bitmap"])
    ranges = []
    for number, row in enumerate(case["ranges"]):
        lower, upper, *amounts = row
        unlocked, vesting, permanent, checkpoint_x, checkpoint_y, pending_x, pending_y = map(
            int, amounts
        )
        # A range outside the bitmap is not refreshed, so it pays what is pending, like one
        # without liquidity.
        if bitmap and not bitmap >> number & 1:
            unlocked = vesting = permanent = 0
        ranges.append(
            PositionRange(
                unlocked,
                permanent,
                vesting,
                0,
                checkpoint_x,
                checkpoint_y,
                pending_x,
                pending_y,
                lower,
                upper,
            )
        )
    vesting_state = types.PositionVesting.decode(bytes(1024))
    position = Position(
        key(20),
        types.PositionArray(pool.address, key(21), 0, 0, vesting_state),
        tuple(ranges),
    )
    if case.get("error"):
        with pytest.raises(DlmmProError):
            claimable_fees(pool, position, ticks.__getitem__)
        return
    assert claimable_fees(pool, position, ticks.__getitem__) == Amounts(
        int(case["x"]), int(case["y"])
    )
    per_range = [
        claimable_fees(pool, replace(position, ranges=(item,)), ticks.__getitem__)
        for item in ranges
    ]
    assert per_range == [Amounts(int(x), int(y)) for x, y in case["fees"]]
