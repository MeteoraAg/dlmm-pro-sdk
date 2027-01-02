from dataclasses import replace

import pytest
from solders.pubkey import Pubkey
from vectors import blank_pool, clock, key, load

from dlmm_pro.accounts import ActivationMode, ActivationType, Pool, PoolStatus
from dlmm_pro.errors import InvalidParameterError
from dlmm_pro.idl.types import PoolActivationInfoParameters, PoolActivationParameters
from dlmm_pro.pda import (
    find_bitmap_extension_address,
    find_limit_order_address,
    find_nft_account,
    find_oracle_address,
    find_position_address,
    find_tick_array_address,
)

PDAS = load("accounts.json")["pdas"]
POINT = 1 << 33
NOW = clock(slot=50, timestamp=POINT)
WHITELISTED = key(7)


def test_program_addresses_match_typescript() -> None:
    pool, mint, owner = key(3), key(4), key(5)
    assert str(find_oracle_address(pool)) == PDAS["oracle"]
    assert str(find_bitmap_extension_address(pool)) == PDAS["bitmapExtension"]
    for array in PDAS["tickArrays"]:
        assert str(find_tick_array_address(pool, array["index"])) == array["address"]
    assert str(find_position_address(mint)) == PDAS["position"]
    assert str(find_limit_order_address(mint)) == PDAS["limitOrder"]
    assert str(find_nft_account(owner, mint)) == PDAS["nftAccount"]


def time_based(action: int, point: int) -> PoolActivationParameters:
    """The second activation opens an action at a point: 0 to swap and 1 to add liquidity."""
    data = bytearray(15)
    data[5 * action : 5 * action + 5] = point.to_bytes(5, "little")
    return PoolActivationParameters(
        WHITELISTED,
        WHITELISTED,
        Pubkey.default(),
        (
            PoolActivationInfoParameters(ActivationMode.OPEN, bytes(15)),
            PoolActivationInfoParameters(ActivationMode.TIME_BASED, bytes(data)),
        ),
    )


def pool_with(
    status: int, activation_type: int, activation: PoolActivationParameters | None
) -> Pool:
    pool = blank_pool()
    data = replace(pool.data, pool_status=status, activation_type=activation_type)
    return replace(pool, data=data, activation=activation)


TIMESTAMP, SLOT = ActivationType.TIMESTAMP, ActivationType.SLOT
NO_SWAPS, NO_DEPOSITS = PoolStatus.SWAP_DISABLED, PoolStatus.ADD_LIQUIDITY_DISABLED


@pytest.mark.parametrize(
    ("status", "activation_type", "activation", "swapper", "want"),
    [
        pytest.param(0, TIMESTAMP, None, None, True, id="no activation"),
        pytest.param(NO_SWAPS, SLOT, None, None, False, id="swaps disabled"),
        pytest.param(NO_DEPOSITS, SLOT, None, None, True, id="deposits disabled"),
        pytest.param(0, TIMESTAMP, time_based(0, POINT), None, True, id="on the point"),
        pytest.param(0, TIMESTAMP, time_based(0, POINT + 1), None, False, id="before the point"),
        pytest.param(0, SLOT, time_based(0, 51), None, False, id="slot pool before the point"),
        pytest.param(0, SLOT, time_based(0, 51), WHITELISTED, True, id="whitelisted"),
        pytest.param(
            NO_SWAPS,
            SLOT,
            time_based(0, 0),
            WHITELISTED,
            False,
            id="whitelisted but disabled",
        ),
    ],
)
def test_can_swap(
    status: int,
    activation_type: int,
    activation: PoolActivationParameters | None,
    swapper: Pubkey | None,
    want: bool,
) -> None:
    assert pool_with(status, activation_type, activation).can_swap(NOW, swapper) is want


@pytest.mark.parametrize(
    ("status", "activation", "wallet", "want"),
    [
        pytest.param(NO_DEPOSITS, None, None, False, id="deposits disabled"),
        pytest.param(NO_SWAPS, None, None, True, id="swaps disabled"),
        pytest.param(0, time_based(1, 50), None, True, id="on the point"),
        pytest.param(0, time_based(1, 51), None, False, id="before the point"),
        pytest.param(0, time_based(1, 51), WHITELISTED, True, id="whitelisted"),
    ],
)
def test_can_add_liquidity(
    status: int,
    activation: PoolActivationParameters | None,
    wallet: Pubkey | None,
    want: bool,
) -> None:
    assert pool_with(status, SLOT, activation).can_add_liquidity(NOW, wallet) is want


def test_an_unknown_activation_type_is_refused() -> None:
    with pytest.raises(InvalidParameterError):
        pool_with(0, 2, None).can_swap(NOW)
