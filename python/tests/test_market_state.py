"""What a `Market` knows between reads, and what it takes in from a feed."""

from decimal import Decimal
from typing import Any

import pytest
from chain import Chain, Desk, Trader
from solders.pubkey import Pubkey
from solders.sysvar import CLOCK

from dlmm_pro.accounts import ActionGroup, PoolExtension, PoolStatus
from dlmm_pro.idl import types
from dlmm_pro.idl.constants import PROGRAM_ID
from dlmm_pro.idl.errors import ErrorCode
from dlmm_pro.market import LiquidityRange, Market
from dlmm_pro.orders import Quote
from dlmm_pro.pda import find_tick_array_address
from dlmm_pro.transaction import Batch


@pytest.fixture
def chain() -> Chain:
    return Chain()


@pytest.fixture
async def desk(chain: Chain) -> Desk:
    return await chain.open_desk()


def ask(trader: Trader, tick_id: int = 10) -> Batch:
    price = trader.market.tick_price(tick_id)
    return trader.market.open_orders(asks=[Quote(price, Decimal(1))])


def data(chain: Chain, address: Pubkey) -> bytes:
    return bytes(chain.account(address).data)


async def test_apply_ignores_what_is_older(desk: Desk) -> None:
    chain, market = desk.chain, desk.maker.market
    old, slot = data(chain, desk.pool), market.slot
    await desk.taker.swap_to(50)
    new = data(chain, desk.pool)

    market.apply(desk.pool, new, slot + 2)
    price = market.price
    assert price > 1
    market.apply(desk.pool, old, slot + 1)
    assert market.price == price
    assert market.slot == slot + 2
    market.apply(desk.pool, old, slot + 2)
    assert market.price == 1


async def test_apply_ignores_accounts_that_it_does_not_follow(desk: Desk) -> None:
    market = desk.maker.market
    followed, slot = market.accounts(), market.slot
    market.apply(Pubkey.new_unique(), b"not an account", slot + 1_000)
    assert market.accounts() == followed
    assert market.slot == slot
    assert not market.missing()


async def test_an_order_is_followed_before_it_exists(desk: Desk) -> None:
    chain, market = desk.chain, desk.maker.market
    await desk.maker.sync()
    (order,) = ask(desk.maker).orders
    assert order in market.accounts()
    assert order in market.missing()

    chain.advance(slots=299)
    await market.fetch(chain.rpc, {desk.pool})
    assert order in market.accounts()
    await market.refresh(chain.rpc)
    assert order in market.accounts()

    chain.advance(slots=2)
    await market.fetch(chain.rpc, {desk.pool})
    assert order not in market.accounts()


async def test_an_order_that_never_landed_is_dropped_by_its_own_account(desk: Desk) -> None:
    market = desk.maker.market
    (order,) = ask(desk.maker).orders
    market.apply(order, b"", market.slot + 299)
    assert order in market.accounts()
    market.apply(order, b"", market.slot + 1)
    assert order not in market.accounts()


async def test_opening_lists_what_has_not_arrived(desk: Desk) -> None:
    maker, market = desk.maker, desk.maker.market
    batch = ask(maker) + market.open_position(
        [LiquidityRange(market.tick_price(-20), market.price, amount_y=10**6)]
    )
    assert market.opening == {*batch.orders, *batch.positions}
    await maker.send(batch)
    assert not market.opening

    ask(maker)
    desk.chain.advance(slots=301)
    await maker.sync()
    assert not market.opening


async def test_refresh_keeps_what_it_finds_while_a_feed_goes_on(
    desk: Desk, monkeypatch: pytest.MonkeyPatch
) -> None:
    chain, maker = desk.chain, desk.maker
    market = await Market.load(chain.rpc, desk.pool, maker.wallet.pubkey())
    await maker.send(ask(maker))
    read, reads = chain.get_multiple_accounts, 0

    async def read_slowly(*args: Any) -> Any:
        nonlocal reads
        answer = await read(*args)
        reads += 1
        if reads > 1:
            market.apply(CLOCK, data(chain, CLOCK), market.slot + 1)
        return answer

    monkeypatch.setattr(chain, "get_multiple_accounts", read_slowly)
    await market.refresh(chain.rpc)
    assert market.orders.keys() == maker.market.orders.keys()


async def test_an_order_arrives_through_the_feed(desk: Desk) -> None:
    chain, market = desk.chain, desk.maker.market
    batch = ask(desk.maker)
    (order,) = batch.orders
    chain.send(batch, desk.maker.wallet)
    market.apply(order, data(chain, order), market.slot + 1)
    assert set(market.orders) == {order}


async def test_a_closed_order_is_dropped(desk: Desk) -> None:
    maker, market = desk.maker, desk.maker.market
    await maker.send(ask(maker))
    (order,) = market.orders
    market.apply(order, b"", market.slot + 1)
    assert not market.orders
    assert order not in market.accounts()


async def test_missing_lists_new_tick_arrays_and_fetch_reads_them(desk: Desk) -> None:
    chain, market = desk.chain, desk.maker.market
    assert not market.tick_arrays
    await desk.taker.send(ask(desk.taker, 5_000))
    market.apply(desk.pool, data(chain, desk.pool), market.slot + 1)

    array = find_tick_array_address(desk.pool, 3)
    assert market.missing() == {array}
    await market.fetch(chain.rpc, market.missing())
    assert not market.missing()
    assert set(market.tick_arrays) == {3}


async def test_the_followed_accounts_change_with_the_price(chain: Chain) -> None:
    desk = await chain.open_desk(tick_spacing=1)
    maker, taker = desk.maker, desk.taker
    for tick_id in (10, 200, 400):
        await maker.send(ask(maker, tick_id))
    watcher = await Market.load(chain.rpc, desk.pool, Pubkey.new_unique(), depth=1)
    first, second = (find_tick_array_address(desk.pool, index) for index in (0, 1))
    assert first in watcher.accounts()
    assert second not in watcher.accounts()

    await taker.swap_to(150)
    watcher.apply(desk.pool, data(chain, desk.pool), watcher.slot + 1)
    assert first not in watcher.accounts()
    assert watcher.missing() == {second}


@pytest.mark.parametrize("stale_array_has_the_tick", [False, True])
async def test_a_tick_array_older_than_an_order_counts_as_unfilled(
    desk: Desk, stale_array_has_the_tick: bool
) -> None:
    chain, maker, taker = desk.chain, desk.maker, desk.taker
    if stale_array_has_the_tick:
        await maker.send(ask(maker))
        await taker.swap_to(20)
        await taker.swap_to(0)
        await maker.sync()
    else:
        await maker.send(ask(maker, 30))
    market = maker.market
    batch = ask(maker)
    (order,) = batch.orders
    chain.send(batch, maker.wallet)
    market.apply(order, data(chain, order), market.slot + 1)

    (fill,) = market.fills(market.orders[order])
    assert (fill.filled, fill.unfilled) == (0, 10**6)


@pytest.mark.parametrize(
    ("status", "disabled"),
    [
        (PoolStatus.SWAP_DISABLED, {ActionGroup.SWAP}),
        (
            PoolStatus.ADD_LIQUIDITY_DISABLED,
            {ActionGroup.ADD_LIQUIDITY, ActionGroup.OPEN_LIMIT_ORDER},
        ),
    ],
)
async def test_a_paused_pool(desk: Desk, status: PoolStatus, disabled: set[ActionGroup]) -> None:
    desk.chain.set_pool(desk.pool, pool_status=int(status))
    await desk.maker.sync()
    market = desk.maker.market
    assert {action for action in ActionGroup if not market.is_enabled(action)} == disabled


@pytest.mark.parametrize("action", list(ActionGroup))
async def test_the_circuit_breaker_disables_an_action(desk: Desk, action: ActionGroup) -> None:
    desk.chain.disable_actions(1 << action)
    await desk.maker.sync()
    market = desk.maker.market
    assert [item for item in ActionGroup if not market.is_enabled(item)] == [action]


async def test_the_program_keeps_to_the_circuit_breaker(desk: Desk) -> None:
    desk.chain.disable_actions(1 << ActionGroup.OPEN_LIMIT_ORDER)
    assert await desk.maker.fail(ask(desk.maker)) == ErrorCode.ACTION_DISABLED
    assert not desk.maker.market.orders


def time_based(swap: int, add: int, remove: int) -> types.PoolActivationParameters:
    points = b"".join(point.to_bytes(5, "little") for point in (swap, add, remove))
    return types.PoolActivationParameters(
        whitelisted_swap=Pubkey.default(),
        whitelisted_add_liquidity=Pubkey.default(),
        whitelisted_remove_liquidity=Pubkey.default(),
        activations=[
            types.PoolActivationInfoParameters(activation_mode=2, data=points),
            types.PoolActivationInfoParameters(activation_mode=0, data=bytes(15)),
        ],
    )


async def test_a_pool_that_did_not_start(desk: Desk) -> None:
    chain, market = desk.chain, desk.maker.market
    # A static config cannot give a pool activation points, so they are written here.
    account = data(chain, desk.pool) + time_based(swap=300, add=200, remove=100).encode()
    chain.set_account(desk.pool, account, PROGRAM_ID)
    chain.set_pool(desk.pool, extensions=int(PoolExtension.ACTIVATION_ACCESS))
    await market.refresh(chain.rpc)

    def enabled() -> list[bool]:
        actions = (ActionGroup.SWAP, ActionGroup.ADD_LIQUIDITY, ActionGroup.REMOVE_LIQUIDITY)
        return [market.is_enabled(action) for action in actions]

    clock = chain.svm.get_clock()
    for now, expected in [
        (99, [False, False, False]),
        (100, [False, False, True]),
        (200, [False, True, True]),
        (300, [True, True, True]),
    ]:
        clock.unix_timestamp = now
        chain.svm.set_clock(clock)
        await market.fetch(chain.rpc, {CLOCK})
        assert enabled() == expected, now
