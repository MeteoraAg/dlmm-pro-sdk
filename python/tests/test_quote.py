from itertools import islice, takewhile
from typing import Any

import pytest
from solders.clock import Clock
from solders.pubkey import Pubkey
from spl.token.constants import TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID
from vectors import ERRORS, b64, load

from dlmm_pro.accounts import Pool, TickArray
from dlmm_pro.bitmap import tick_arrays_ahead
from dlmm_pro.idl.types import TickArrayBitmapExtension
from dlmm_pro.mint import Mint
from dlmm_pro.pda import find_tick_array_address
from dlmm_pro.quote import SwapQuote, SwapState, quote_exact_in, quote_partial_fill
from dlmm_pro.tick import tick_array_index

VECTORS = load("quotes.json")
for _market in VECTORS["markets"]:
    _market["cases"] = [case for case in _market["cases"] if not case.get("referral")]
AMOUNTS = {
    "amount_in": "in",
    "amount_out": "out",
    "min_amount_out": "min",
    "amount_left": "left",
    "transfer_fee_in": "feeIn",
    "transfer_fee_out": "feeOut",
    "liquidity_fee": "lp",
    "limit_order_fee": "order",
    "protocol_fee": "protocol",
    "partner_fee": "partner",
    "sqrt_price": "sqrtPrice",
    "liquidity": "liquidity",
}


def swap_state(market: dict[str, Any], case: dict[str, Any], clock: Clock) -> SwapState:
    """Builds what Go's FetchSwapState reads, from the accounts of a market."""
    pool = Pool.decode(Pubkey.from_string(market["address"]), b64(market["pool"]))
    swap_for_y = case.get("swapForY", False)
    extension = None
    if pool.data.is_bitmap_extension_initialized:
        extension = TickArrayBitmapExtension.decode(b64(market["extension"]))
    ahead = tick_arrays_ahead(pool, extension, swap_for_y=swap_for_y)
    if (limit := case.get("fetchLimit")) is not None:
        end = tick_array_index(limit, pool.data.tick_spacing)
        ahead = list(takewhile(lambda i: i >= end if swap_for_y else i <= end, ahead))
    arrays = tuple(
        TickArray.decode(
            pool,
            find_tick_array_address(pool.address, index),
            b64(market["arrays"][str(index)]),
        )
        for index in islice(ahead, case.get("maxTickArrays") or 3)
    )
    fees = [
        Mint.decode(
            mint, TOKEN_2022_PROGRAM_ID if flag else TOKEN_PROGRAM_ID, b64(market[name])
        ).transfer_fee(clock.epoch)
        for name, mint, flag in (
            ("mintX", pool.data.token_x_mint, pool.data.token_x_flag),
            ("mintY", pool.data.token_y_mint, pool.data.token_y_flag),
        )
    ]
    fee_in, fee_out = fees if swap_for_y else fees[::-1]
    return SwapState(pool, swap_for_y, extension, arrays, clock, fee_in, fee_out)


def quote(market: dict[str, Any], case: dict[str, Any], clock: Clock) -> SwapQuote:
    state = swap_state(market, case, clock)
    activation = state.pool.activation
    swapper = None
    if case.get("whitelisted") and activation is not None:
        swapper = activation.whitelisted_swap
    amount = int(case["amount"])
    slippage = case.get("slippage", 0)
    if case.get("partial"):
        return quote_partial_fill(
            state,
            amount,
            tick_id_limit=case.get("limit"),
            slippage_bps=slippage,
            swapper=swapper,
        )
    return quote_exact_in(state, amount, slippage_bps=slippage, swapper=swapper)


def differences(got: SwapQuote, want: dict[str, Any]) -> dict[str, tuple[object, object]]:
    expected: dict[str, object] = {
        name: int(want.get(field) or 0) for name, field in AMOUNTS.items()
    }
    expected["fees_in_token_x"] = want.get("inX", False)
    expected["tick_id"] = want.get("tickId", 0)
    expected["tick_arrays"] = tuple(want.get("arrays") or ())
    return {
        name: (getattr(got, name), value)
        for name, value in expected.items()
        if getattr(got, name) != value
    }


@pytest.mark.parametrize("market", VECTORS["markets"], ids=lambda m: m["name"])
def test_quotes_match_typescript(market: dict[str, Any]) -> None:
    clock = Clock.from_bytes(b64(VECTORS["clock"]))
    failures = []
    for number, case in enumerate(market["cases"]):
        label = f"case {number}: { {k: v for k, v in case.items() if k != 'want'} }"
        want = case["want"]
        try:
            if error := want.get("error"):
                with pytest.raises(ERRORS[error]):
                    quote(market, case, clock)
            elif diff := differences(quote(market, case, clock), want):
                failures.append(f"{label}: (got, want) {diff}")
        except (Exception, pytest.fail.Exception) as exception:
            failures.append(f"{label}: {exception!r}, want {want.get('error', 'a quote')}")
    assert not failures, "\n".join(failures)
