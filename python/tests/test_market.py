"""The builders of a `Market`, run against the program."""

from collections.abc import Sequence
from dataclasses import replace
from decimal import Decimal

import pytest
from chain import COMPUTE_UNITS, TOKEN_2022_PROGRAM_ID, Chain, Desk, Trader, change
from solders.message import MessageV1
from solders.pubkey import Pubkey

from dlmm_pro.accounts import Position
from dlmm_pro.curve import Amounts
from dlmm_pro.errors import AccountNotFoundError, InvalidParameterError
from dlmm_pro.idl import instructions, types
from dlmm_pro.idl.constants import PROGRAM_ID
from dlmm_pro.idl.errors import ErrorCode
from dlmm_pro.market import LiquidityRange, Market
from dlmm_pro.orders import Fill, Quote
from dlmm_pro.pda import find_nft_account, find_token_account
from dlmm_pro.quote import SwapQuote
from dlmm_pro.tick import tick_array_index
from dlmm_pro.transaction import Batch, build_message

ONE = Decimal(1)


@pytest.fixture
def chain() -> Chain:
    return Chain()


@pytest.fixture
async def desk(chain: Chain) -> Desk:
    return await chain.open_desk()


def quote(trader: Trader, tick_id: int, size: str = "1") -> Quote:
    return Quote(trader.market.tick_price(tick_id), Decimal(size))


def quotes(trader: Trader, tick_ids: Sequence[int], size: str = "1") -> list[Quote]:
    return [quote(trader, tick_id, size) for tick_id in tick_ids]


def one_side(
    trader: Trader, tick_ids: Sequence[int], *, is_ask: bool
) -> tuple[list[Quote], list[Quote]]:
    """Returns the bids and asks of quotes on one side."""
    side = quotes(trader, tick_ids)
    return ([], side) if is_ask else (side, [])


def span(trader: Trader, lower_id: int, upper_id: int, x: int = 0, y: int = 0) -> LiquidityRange:
    market = trader.market
    return LiquidityRange(market.tick_price(lower_id), market.tick_price(upper_id), x, y)


def order_ticks(trader: Trader, *, is_ask: bool) -> list[int]:
    return sorted(
        tick.tick_id
        for order in trader.market.orders.values()
        for tick in order.open_ticks
        if tick.is_ask == is_ask
    )


def only_position(trader: Trader) -> Position:
    (position,) = trader.market.positions.values()
    return position


def ranges_of(position: Position) -> list[tuple[int, int]]:
    return [(item.lower_id, item.upper_id) for item in position.ranges]


def payout(trader: Trader) -> Amounts:
    total = Amounts(0, 0)
    for order in trader.market.orders.values():
        for fill in trader.market.fills(order):
            total = total.plus(fill.payout)
    return total


async def cancel_all(trader: Trader) -> Amounts:
    """Returns what canceling all orders paid into the wallet."""
    before = trader.held()
    await trader.send(trader.market.cancel_orders())
    return change(trader.held(), before)


def assert_spent(trader: Trader, before: Amounts, batch: Batch) -> None:
    """The maximum of each token is what an order or a swap takes, to the unit."""
    assert change(before, trader.held()) == (batch.max_spent_x, batch.max_spent_y)


async def test_load_rejects_an_unknown_pool(chain: Chain) -> None:
    with pytest.raises(AccountNotFoundError):
        await Market.load(chain.rpc, Pubkey.new_unique(), chain.wallet().pubkey())


async def test_load_ignores_other_pools_and_other_nfts(desk: Desk) -> None:
    chain, maker = desk.chain, desk.maker
    data = chain.pool(desk.pool).data
    other_pool = chain.create_pool(data.token_x_mint, data.token_y_mint, tick_spacing=10)
    other = Trader(
        chain,
        maker.wallet,
        await Market.load(chain.rpc, other_pool, maker.wallet.pubkey()),
    )
    for trader in (maker, other):
        await trader.send(trader.market.open_orders(asks=[quote(trader, 10)]))
        await trader.send(trader.market.open_position([span(trader, 10, 20, x=10**6)]))
    nft = chain.create_mint(0, program=TOKEN_2022_PROGRAM_ID)
    chain.fund(maker.wallet.pubkey(), nft, 1)
    await maker.sync()
    await other.sync()
    for trader in (maker, other):
        assert len(trader.market.orders) == len(trader.market.positions) == 1
    assert maker.market.orders.keys() != other.market.orders.keys()
    assert maker.market.positions.keys() != other.market.positions.keys()


async def test_a_pool_of_native_sol_takes_wrapped_sol(chain: Chain) -> None:
    sol, token = chain.create_native_mint(), chain.create_mint(6)
    maker = await chain.open_trader(chain.create_pool(sol, token))
    await maker.send(maker.market.setup_token_accounts())
    lamports = chain.account(maker.wallet.pubkey()).lamports

    await maker.send(maker.market.wrap_sol(10**9))
    assert maker.held().x == maker.market.balances.x == 10**9
    assert lamports - chain.account(maker.wallet.pubkey()).lamports >= 10**9

    batch = maker.market.open_orders(asks=[Quote(maker.market.lowest_ask, Decimal("0.25"))])
    await maker.send(batch)
    assert (maker.held().x, batch.max_spent_x) == (750_000_000, 250_000_000)

    before = chain.account(maker.wallet.pubkey()).lamports
    await maker.send(maker.market.unwrap_sol())
    assert chain.account(maker.wallet.pubkey()).lamports > before + 750_000_000
    assert maker.market.balances.x == 0


async def test_a_wrap_goes_in_front_of_an_order(chain: Chain) -> None:
    sol, token = chain.create_native_mint(), chain.create_mint(6)
    maker = await chain.open_trader(chain.create_pool(sol, token))
    await maker.send(maker.market.setup_token_accounts())
    ask = Quote(maker.market.lowest_ask, Decimal("0.5"))
    await maker.send(maker.market.wrap_sol(10**9) + maker.market.open_orders(asks=[ask]))
    assert maker.held().x == 500_000_000
    assert len(maker.market.orders) == 1


async def test_setup_creates_only_the_missing_token_accounts(desk: Desk) -> None:
    fresh = await desk.chain.open_trader(desk.pool, funds=0)
    owner, mint_x = fresh.wallet.pubkey(), fresh.market.mint_x
    account = find_token_account(owner, mint_x.address, mint_x.program)
    assert desk.chain.svm.get_account(account) is None
    await fresh.send(fresh.market.setup_token_accounts())
    await fresh.send(fresh.market.setup_token_accounts())
    assert desk.chain.balance(account) == 0


async def test_quotes_are_rounded_away_from_the_price(desk: Desk) -> None:
    maker = desk.maker
    bid = Quote(maker.market.tick_price(-15), ONE)
    ask = Quote(maker.market.tick_price(15), ONE)
    await maker.send(maker.market.open_orders([bid], [ask]))
    assert order_ticks(maker, is_ask=False) == [-20]
    assert order_ticks(maker, is_ask=True) == [20]


async def test_quotes_on_one_tick_become_one(desk: Desk) -> None:
    maker = desk.maker
    await maker.send(maker.market.open_orders(asks=quotes(maker, [12, 20], "0.5")))
    (order,) = maker.market.orders.values()
    assert [(tick.tick_id, tick.amount) for tick in order.ticks] == [(20, 10**6)]


@pytest.mark.parametrize(
    ("bid_count", "ask_count", "orders"), [(25, 25, 2), (25, 0, 1), (0, 25, 1)]
)
async def test_each_side_is_one_order(
    desk: Desk, bid_count: int, ask_count: int, orders: int
) -> None:
    maker = desk.maker
    bids = range(-10, -10 * (bid_count + 1), -10)
    asks = range(10, 10 * (ask_count + 1), 10)
    batch = maker.market.open_orders(quotes(maker, bids), quotes(maker, asks))
    before = maker.held()
    await maker.send(batch)
    assert_spent(maker, before, batch)
    assert len(batch.orders) == orders
    assert set(maker.market.orders) == set(batch.orders)
    assert order_ticks(maker, is_ask=False) == sorted(bids)
    assert order_ticks(maker, is_ask=True) == sorted(asks)


@pytest.mark.parametrize("is_ask", [True, False])
def test_an_order_holds_25_prices(desk: Desk, is_ask: bool) -> None:
    step = 10 if is_ask else -10
    order = quotes(desk.maker, range(step, 27 * step, step))
    bids, asks = ([], order) if is_ask else (order, [])
    with pytest.raises(InvalidParameterError, match="26 prices"):
        desk.maker.market.open_orders(bids, asks)


@pytest.mark.parametrize(
    ("is_ask", "tick_id", "size"), [(True, 10, "0.0000001"), (False, -10, "0.000001")]
)
async def test_a_size_below_one_unit_is_rejected(
    desk: Desk, is_ask: bool, tick_id: int, size: str
) -> None:
    order = [quote(desk.maker, tick_id, size)]
    bids, asks = ([], order) if is_ask else (order, [])
    with pytest.raises(InvalidParameterError, match="too small"):
        desk.maker.market.open_orders(bids, asks)


@pytest.mark.parametrize("spacing", [1, 10, 256])
@pytest.mark.parametrize("start", [0, 55, -55])
async def test_the_price_bounds_what_can_rest(chain: Chain, spacing: int, start: int) -> None:
    desk = await chain.open_desk(tick_spacing=spacing)
    maker = desk.maker
    if start:
        await desk.taker.swap_to(start * spacing // 10)
        await maker.sync()
    market = maker.market
    crossing_bid = Quote(market.lowest_ask, ONE)
    crossing_ask = Quote(market.highest_bid, ONE)
    assert await maker.fail(market.open_orders(bids=[crossing_bid])) == ErrorCode.INVALID_PARAMETERS
    assert await maker.fail(market.open_orders(asks=[crossing_ask])) == ErrorCode.INVALID_PARAMETERS
    assert not market.orders

    resting_bid, resting_ask = Quote(market.highest_bid, ONE), Quote(market.lowest_ask, ONE)
    await maker.send(market.open_orders([resting_bid], [resting_ask]))
    (bid,) = order_ticks(maker, is_ask=False)
    (ask,) = order_ticks(maker, is_ask=True)
    assert ask - bid == spacing
    assert (market.tick_price(bid), market.tick_price(ask)) == (
        resting_bid.price,
        resting_ask.price,
    )


@pytest.mark.parametrize(
    ("spacing", "moved", "shift"),
    [(1, 3, 3), (1, -2, -3), (10, 25, 20), (10, -25, -30), (10, 39, 30)],
)
async def test_orders_move_with_the_price_within_the_drift(
    chain: Chain, spacing: int, moved: int, shift: int
) -> None:
    desk = await chain.open_desk(tick_spacing=spacing)
    maker = desk.maker
    bid, ask = -4 * spacing, 4 * spacing
    batch = maker.market.open_orders(quotes(maker, [bid]), quotes(maker, [ask]), max_drift=3)
    await desk.taker.swap_to(moved)
    before = maker.held()
    await maker.send(batch)
    assert_spent(maker, before, batch)
    assert order_ticks(maker, is_ask=False) == [bid + shift]
    assert order_ticks(maker, is_ask=True) == [ask + shift]


@pytest.mark.parametrize("moved", [40, -31])
async def test_orders_fail_when_the_price_left_the_drift(desk: Desk, moved: int) -> None:
    maker = desk.maker
    batch = maker.market.open_orders(quotes(maker, [-40]), quotes(maker, [40]), max_drift=3)
    await desk.taker.swap_to(moved)
    assert await maker.fail(batch) == ErrorCode.EXCEEDED_SLIPPAGE
    assert not maker.market.orders


@pytest.mark.parametrize(("tick_id", "moved"), [(-1, 2), (127, 2), (-128, -2)])
async def test_a_drifting_order_can_change_its_tick_array(
    chain: Chain, tick_id: int, moved: int
) -> None:
    desk = await chain.open_desk(tick_spacing=1)
    maker = desk.maker
    sides = one_side(maker, [tick_id], is_ask=tick_id > 0)
    batch = maker.market.open_orders(*sides, max_drift=3)
    await desk.taker.swap_to(moved)
    await maker.send(batch)
    (landed,) = order_ticks(maker, is_ask=tick_id > 0)
    assert landed == tick_id + desk.taker.market.pool.data.tick_current_id
    assert tick_array_index(landed, 1) != tick_array_index(tick_id, 1)


@pytest.mark.parametrize("collect_fee_mode", [0, 1])
@pytest.mark.parametrize("is_ask", [True, False])
@pytest.mark.parametrize("swapped", [0, 400_000, 10**10])
async def test_a_cancel_pays_what_the_fills_say(
    chain: Chain, collect_fee_mode: int, is_ask: bool, swapped: int
) -> None:
    mint_x, mint_y = chain.create_mint(6), chain.create_mint(6)
    chain.add_token_badge(mint_y)
    pool = chain.create_pool(mint_x, mint_y, tick_spacing=10, collect_fee_mode=collect_fee_mode)
    maker, taker = await chain.open_trader(pool), await chain.open_trader(pool)
    side = 1 if is_ask else -1
    ticks = [10 * side, 20 * side]
    await maker.send(maker.market.open_orders(*one_side(maker, ticks, is_ask=is_ask)))
    if swapped:
        await taker.swap_to(30 * side, swapped)
    await maker.sync()

    (order,) = maker.market.orders.values()
    fills = {fill.tick_id: fill for fill in maker.market.fills(order)}
    first, second = fills[10 * side], fills[20 * side]
    if swapped == 0:
        assert first.filled == second.filled == 0
    elif swapped < first.amount:
        assert 0 < first.filled < first.amount
        assert second.filled == 0
    else:
        assert (first.unfilled, second.unfilled) == (0, 0)
        fee_in_x = is_ask and collect_fee_mode == 0
        assert (first.fees.x > 0, first.fees.y > 0) == (fee_in_x, not fee_in_x)
    expected = payout(maker)
    assert await cancel_all(maker) == expected
    assert not maker.market.orders


@pytest.mark.parametrize("is_ask", [True, False])
async def test_orders_opened_after_a_fill_wait_behind_it(desk: Desk, is_ask: bool) -> None:
    maker, taker = desk.maker, desk.taker
    side = 1 if is_ask else -1
    order = one_side(maker, [10 * side], is_ask=is_ask)
    await maker.send(maker.market.open_orders(*order))
    (first,) = maker.market.orders
    await taker.swap_to(20 * side, 400_000)
    await maker.sync()
    await maker.send(maker.market.open_orders(*order))

    def fill(address: Pubkey) -> Fill:
        (result,) = maker.market.fills(maker.market.orders[address])
        return result

    (second,) = maker.market.orders.keys() - {first}
    assert 0 < fill(first).filled < fill(first).amount
    assert fill(second).filled == 0

    await taker.swap_to(20 * side, 800_000)
    await maker.sync()
    assert fill(first).unfilled == 0
    assert 0 < fill(second).filled < fill(second).amount

    expected = payout(maker)
    paid = await cancel_all(maker)
    # The first cancel leaves the second order what rounding took off both shares of the fee.
    assert 0 <= paid.x - expected.x <= 1
    assert 0 <= paid.y - expected.y <= 1


async def test_makers_of_one_group_share_a_partial_fill(desk: Desk) -> None:
    makers = [desk.maker, await desk.chain.open_trader(desk.pool)]
    for maker, size in zip(makers, ["1", "3"], strict=True):
        await maker.sync()
        await maker.send(maker.market.open_orders(asks=quotes(maker, [10], size)))
    await desk.taker.swap(1_000_000, swap_for_y=False)
    filled = []
    for maker in makers:
        await maker.sync()
        (order,) = maker.market.orders.values()
        filled.append(maker.market.fills(order)[0].filled)
        expected = payout(maker)
        assert await cancel_all(maker) == expected
    assert abs(3 * filled[0] - filled[1]) <= 3


async def test_cancel_takes_the_orders_that_it_is_given(desk: Desk) -> None:
    maker = desk.maker
    await maker.send(maker.market.open_orders(quotes(maker, [-10]), quotes(maker, [10])))
    (ask,) = (o for o in maker.market.orders.values() if o.ticks[0].is_ask)
    before = maker.held()
    await maker.send(maker.market.cancel_orders([ask]))
    assert change(maker.held(), before) == (10**6, 0)
    (left,) = maker.market.orders.values()
    assert not left.ticks[0].is_ask


async def test_a_delegate_cancels_to_the_owner_and_leaves_the_closing(desk: Desk) -> None:
    maker, delegate = desk.maker, desk.chain.wallet()
    ask = quotes(maker, [10])
    await maker.send(maker.market.open_orders(asks=ask, cancel_delegate=delegate.pubkey()))
    rent = desk.chain.account(maker.wallet.pubkey()).lamports
    before = maker.held()

    batch = maker.market.cancel_orders(delegate=delegate.pubkey())
    await maker.send(batch, signer=delegate)
    assert len(batch.instructions) == 1
    assert change(maker.held(), before) == (10**6, 0)
    (order,) = maker.market.orders.values()
    assert not order.open_ticks
    assert not maker.market.fills(order)

    close = maker.market.cancel_orders()
    assert len(close.instructions) == 1
    await maker.send(close)
    assert not maker.market.orders
    assert desk.chain.account(maker.wallet.pubkey()).lamports > rent


async def test_a_delegate_has_to_be_set(desk: Desk) -> None:
    maker, stranger = desk.maker, desk.chain.wallet()
    await maker.send(maker.market.open_orders(asks=quotes(maker, [10])))
    batch = maker.market.cancel_orders(delegate=stranger.pubkey())
    assert await maker.fail(batch, signer=stranger) == ErrorCode.INVALID_AUTHORITY
    assert payout(maker) == (10**6, 0)


async def test_replace_pays_out_a_partly_filled_order_and_opens_new_ones(desk: Desk) -> None:
    maker = desk.maker
    await maker.send(maker.market.open_orders(quotes(maker, [-10]), quotes(maker, [10])))
    old = set(maker.market.orders)
    await desk.taker.swap(400_000, swap_for_y=False)
    await maker.sync()
    returned, before = payout(maker), maker.held()

    batch = maker.market.replace_orders(quotes(maker, [-20], "2"), quotes(maker, [20], "2"))
    await maker.send(batch)
    assert change(maker.held(), before) == (
        returned.x - batch.max_spent_x,
        returned.y - batch.max_spent_y,
    )
    assert set(maker.market.orders) == set(batch.orders) != old
    assert order_ticks(maker, is_ask=False) == [-20]
    assert order_ticks(maker, is_ask=True) == [20]


async def test_replace_uses_version_1_when_version_0_is_too_small(desk: Desk) -> None:
    maker = desk.maker
    bids = quotes(maker, range(-10, -260, -10))
    asks = quotes(maker, range(10, 260, 10))
    await maker.send(maker.market.open_orders(bids, asks))
    batch = maker.market.replace_orders(bids, asks)
    blockhash = desk.chain.svm.latest_blockhash()
    message = build_message(
        batch, maker.wallet.pubkey(), blockhash, compute_unit_limit=COMPUTE_UNITS
    )
    assert isinstance(message, MessageV1)
    before = maker.held()
    await maker.send(batch)
    assert maker.held() == before
    assert set(maker.market.orders) == set(batch.orders)


@pytest.mark.parametrize(
    ("lower_id", "upper_id", "x", "y", "uses"),
    [
        (-200, -100, 0, 10**6, (False, True)),
        (100, 200, 10**6, 0, (True, False)),
        (-100, 100, 10**6, 10**6, (True, True)),
    ],
)
async def test_a_position_takes_the_tokens_of_its_side(
    desk: Desk, lower_id: int, upper_id: int, x: int, y: int, uses: tuple[bool, bool]
) -> None:
    maker = desk.maker
    batch = maker.market.open_position([span(maker, lower_id, upper_id, x, y)])
    before = maker.held()
    await maker.send(batch)
    spent = change(before, maker.held())
    assert (spent.x > 0, spent.y > 0) == uses
    assert spent.x <= min(x, batch.max_spent_x)
    assert spent.y <= min(y, batch.max_spent_y)
    assert x - spent.x <= 2
    assert y - spent.y <= 2
    assert ranges_of(only_position(maker)) == [(lower_id, upper_id)]
    assert set(maker.market.positions) == set(batch.positions)


@pytest.mark.parametrize(
    ("lower_id", "upper_id", "x", "y", "ids"),
    [
        (5, 25, 10**6, 0, (10, 30)),
        (-25, -5, 0, 10**6, (-30, -10)),
        (-5, 5, 10**6, 10**6, (-10, 10)),
        (12, 18, 10**6, 0, (20, 30)),
    ],
)
async def test_a_range_is_rounded_away_from_the_price(
    desk: Desk, lower_id: int, upper_id: int, x: int, y: int, ids: tuple[int, int]
) -> None:
    maker = desk.maker
    await maker.send(maker.market.open_position([span(maker, lower_id, upper_id, x, y)]))
    assert ranges_of(only_position(maker)) == [ids]


async def test_identical_ranges_become_one(desk: Desk) -> None:
    maker = desk.maker
    ranges = [span(maker, 2, 18, x=10**6), span(maker, 5, 15, x=10**6)]
    batch = maker.market.open_position(ranges)
    await maker.send(batch)
    assert ranges_of(only_position(maker)) == [(10, 20)]
    assert batch.max_spent_x == pytest.approx(2 * 10**6 * 101 // 100, abs=2)


async def test_a_move_keeps_the_ranges_that_stay(desk: Desk) -> None:
    maker = desk.maker
    kept = span(maker, 10, 20, x=10**6)
    await maker.send(maker.market.open_position([kept, span(maker, 30, 40, x=10**6)]))
    position = only_position(maker)
    await maker.send(maker.market.move_position(position, [kept, span(maker, -40, -30, y=10**6)]))
    moved = only_position(maker)
    assert moved.address == position.address
    assert ranges_of(moved) == [(10, 20), (-40, -30)]
    assert all(item.liquidity for item in moved.ranges)


async def test_a_move_to_new_ranges_drops_the_old_ones(desk: Desk) -> None:
    maker = desk.maker
    await maker.send(maker.market.open_position([span(maker, -100, 100, 10**6, 10**6)]))
    before = maker.held()
    await maker.send(
        maker.market.move_position(only_position(maker), [span(maker, 200, 300, x=500_000)])
    )
    assert ranges_of(only_position(maker)) == [(200, 300)]
    returned = change(maker.held(), before)
    assert returned.x == pytest.approx(500_000, abs=3)
    assert returned.y == pytest.approx(10**6, abs=10**4)


def ladder(trader: Trader, count: int, first: int = 1) -> list[LiquidityRange]:
    return [
        span(trader, 10 * step, 10 * step + 10, x=1_000) for step in range(first, first + count)
    ]


async def test_a_position_holds_45_ranges(desk: Desk) -> None:
    maker = desk.maker
    await maker.send(maker.market.open_position(ladder(maker, 45)))
    position = only_position(maker)
    assert len(position.ranges) == 45
    await maker.send(maker.market.move_position(position, ladder(maker, 45)))
    assert len(only_position(maker).ranges) == 45
    with pytest.raises(InvalidParameterError, match="45 old and 1 new"):
        maker.market.move_position(only_position(maker), ladder(maker, 1, first=100))


@pytest.mark.parametrize("count", [0, 46])
async def test_a_position_has_1_to_45_ranges(desk: Desk, count: int) -> None:
    with pytest.raises(InvalidParameterError, match=f"cannot have {count} ranges"):
        desk.maker.market.open_position(ladder(desk.maker, count))


@pytest.mark.parametrize("moved", [-5, 5])
async def test_a_deposit_takes_more_within_the_slippage(desk: Desk, moved: int) -> None:
    maker = desk.maker
    batch = maker.market.open_position([span(maker, -1000, 1000, 10**9, 10**9)])
    await desk.taker.swap_to(moved)
    before = maker.held()
    await maker.send(batch)
    spent = change(before, maker.held())
    assert max(spent) > 10**9
    assert spent.x <= batch.max_spent_x
    assert spent.y <= batch.max_spent_y


@pytest.mark.parametrize(("moved", "slippage_bps"), [(-50, 100), (50, 100), (5, 0)])
async def test_a_deposit_fails_beyond_the_slippage(
    desk: Desk, moved: int, slippage_bps: int
) -> None:
    maker = desk.maker
    batch = maker.market.open_position(
        [span(maker, -1000, 1000, 10**9, 10**9)], slippage_bps=slippage_bps
    )
    await desk.taker.swap_to(moved)
    before = maker.held()
    assert await maker.fail(batch) == ErrorCode.EXCEEDED_SLIPPAGE
    assert maker.held() == before
    assert not maker.market.positions


async def test_withdraw_takes_a_share_of_every_range(desk: Desk) -> None:
    maker = desk.maker
    await maker.send(
        maker.market.open_position(
            [span(maker, -100, 100, 10**6, 10**6), span(maker, 100, 200, x=10**6)]
        )
    )
    position = only_position(maker)
    before, inventory = maker.held(), maker.market.inventory().positions
    await maker.send(maker.market.withdraw_liquidity(position, share_bps=2_500))
    returned = change(maker.held(), before)
    assert returned.x == pytest.approx(inventory.x // 4, abs=2)
    assert returned.y == pytest.approx(inventory.y // 4, abs=2)
    for old, new in zip(position.ranges, only_position(maker).ranges, strict=True):
        assert new.liquidity == old.liquidity - old.liquidity * 2_500 // 10_000


@pytest.mark.parametrize("token", ["min_amount_x", "min_amount_y"])
async def test_withdraw_fails_below_a_minimum(desk: Desk, token: str) -> None:
    maker = desk.maker
    await maker.send(maker.market.open_position([span(maker, -100, 100, 10**6, 10**6)]))
    position, before = only_position(maker), maker.held()
    batch = maker.market.withdraw_liquidity(position, **{token: 2 * 10**6})
    assert await maker.fail(batch) == ErrorCode.EXCEEDED_SLIPPAGE
    assert maker.held() == before


async def test_an_emptied_position_can_be_withdrawn_and_closed(desk: Desk) -> None:
    maker = desk.maker
    await maker.send(maker.market.open_position([span(maker, 10, 20, x=10**6)]))
    await maker.send(maker.market.withdraw_liquidity(only_position(maker)))
    position = only_position(maker)
    assert not maker.market.withdraw_liquidity(position).instructions
    await maker.send(maker.market.close_position(position))
    assert not maker.market.positions


async def traded_position(desk: Desk) -> Trader:
    """A maker with a position that swaps in both directions paid fees to."""
    maker = desk.maker
    await maker.send(
        maker.market.open_position(
            [
                span(maker, -300, 300, 10**8, 10**8),
                span(maker, -50, 70, 10**7, 10**7),
                span(maker, 300, 400, x=10**7),
                span(maker, -400, -300, y=10**7),
            ]
        )
    )
    for swap_for_y, amount in [(False, 10**8), (True, 15 * 10**7), (False, 3 * 10**7)]:
        await desk.taker.swap(amount, swap_for_y=swap_for_y)
    await maker.sync()
    return maker


async def test_inventory_is_what_closing_pays_out(desk: Desk) -> None:
    maker = await traded_position(desk)
    position, total = only_position(maker), maker.market.inventory().total
    assert maker.market.inventory().wallet == maker.held()
    await maker.send(maker.market.close_position(position))
    slack = len(position.ranges)
    assert maker.held().x == pytest.approx(total.x, abs=slack)
    assert maker.held().y == pytest.approx(total.y, abs=slack)
    assert not maker.market.positions
    assert maker.market.inventory().total == maker.held()


async def test_position_amounts_are_what_closing_one_of_two_pays_out(desk: Desk) -> None:
    maker = await traded_position(desk)
    position = only_position(maker)
    await maker.send(maker.market.open_position([span(maker, -100, 100, 10**6, 10**6)]))
    (other,) = (item for item in maker.market.positions.values() if item != position)
    amounts, before = maker.market.position_amounts(position), maker.held()
    rest = maker.market.position_amounts(other)
    assert maker.market.inventory().positions == amounts.plus(rest)
    await maker.send(maker.market.close_position(position))
    paid, slack = change(maker.held(), before), len(position.ranges)
    assert paid.x == pytest.approx(amounts.x, abs=slack)
    assert paid.y == pytest.approx(amounts.y, abs=slack)
    assert only_position(maker) == other


async def test_a_claim_pays_the_fees(desk: Desk) -> None:
    maker = await traded_position(desk)
    position, before = only_position(maker), maker.held()
    liquidity = [item.liquidity for item in position.ranges]
    held = maker.market.inventory().positions
    await maker.send(maker.market.claim(position))
    fees = change(maker.held(), before)
    assert fees.x > 0
    assert fees.y > 0
    assert [item.liquidity for item in only_position(maker).ranges] == liquidity
    assert maker.market.inventory().positions == (held.x - fees.x, held.y - fees.y)


async def test_a_move_claims_the_fees(desk: Desk) -> None:
    maker = await traded_position(desk)
    total = maker.market.inventory().total
    await maker.send(
        maker.market.move_position(only_position(maker), [span(maker, 500, 600, x=10**6)])
    )
    after = maker.market.inventory()
    assert after.total.x == pytest.approx(total.x, abs=5)
    assert after.total.y == pytest.approx(total.y, abs=5)
    assert after.wallet.y == pytest.approx(total.y, abs=5)


def lock(trader: Trader, position: Position, bps: int) -> Batch:
    owner = trader.wallet.pubkey()
    instruction = instructions.lock_permanent_position(
        pool=trader.market.address,
        position=position.address,
        nft_account=find_nft_account(owner, position.data.nft_mint),
        signer=owner,
        parameters=types.LockPermanentPositionParameters(bps, None),
    )
    return Batch((instruction,))


def vest(trader: Trader, position: Position) -> Batch:
    """Locks a position for 100 seconds, with a fifth of it released every 20 seconds."""
    owner = trader.wallet.pubkey()
    instruction = instructions.lock_vesting_position(
        pool=trader.market.address,
        position=position.address,
        nft_account=find_nft_account(owner, position.data.nft_mint),
        signer=owner,
        parameters=types.LockVestingPositionParameters(
            cliff_point=None,
            cliff_unlock_bps=0,
            bps_per_period=2_000,
            period_frequency=20,
            number_of_period=5,
            bps=10_000,
            expected_layout_version=None,
        ),
    )
    return Batch((instruction,))


@pytest.mark.parametrize(("seconds", "released_bps"), [(19, 0), (50, 4_000), (100, 10_000)])
async def test_vested_liquidity_is_withdrawn(desk: Desk, seconds: int, released_bps: int) -> None:
    maker = desk.maker
    await maker.send(maker.market.open_position([span(maker, 10, 20, x=10**6)]))
    await maker.send(vest(maker, only_position(maker)))
    desk.chain.advance(seconds=seconds)
    await maker.sync()
    position = only_position(maker)
    (locked,) = position.ranges
    assert locked.unlocked_liquidity == 0

    batch = maker.market.withdraw_liquidity(position)
    if not released_bps:
        assert not batch.instructions
        return
    await maker.send(batch)
    (left,) = only_position(maker).ranges
    assert left.liquidity == locked.liquidity - locked.liquidity * released_bps // 10_000
    if not left.liquidity:
        await maker.send(maker.market.close_position(only_position(maker)))
        assert not maker.market.positions


async def test_locked_liquidity_stays_through_a_move(desk: Desk) -> None:
    maker = desk.maker
    await maker.send(maker.market.open_position([span(maker, 10, 20, x=10**6)]))
    await maker.send(lock(maker, only_position(maker), 5_000))
    (locked,) = only_position(maker).ranges
    assert locked.permanent_locked_liquidity > 0

    await maker.send(
        maker.market.move_position(only_position(maker), [span(maker, 30, 40, x=10**6)])
    )
    old, new = only_position(maker).ranges
    assert (old.lower_id, old.upper_id) == (10, 20)
    assert old.permanent_locked_liquidity == locked.permanent_locked_liquidity
    assert old.unlocked_liquidity == 0
    assert new.liquidity > 0


def reward_balance(trader: Trader, mint: Pubkey) -> int:
    program = trader.chain.account(mint).owner
    return trader.chain.balance(find_token_account(trader.wallet.pubkey(), mint, program))


@pytest.mark.parametrize("has_hook", [False, True])
@pytest.mark.parametrize("action", ["claim", "move", "close"])
async def test_rewards_are_paid_out(chain: Chain, action: str, has_hook: bool) -> None:
    desk = await chain.open_desk(extensions=1)
    maker = desk.maker
    await maker.send(maker.market.open_position([span(maker, -100, 100, 10**6, 10**6)]))
    reward = chain.create_hook_mint(6) if has_hook else chain.create_mint(6)
    chain.initialize_reward(desk.pool, reward)
    chain.emit_reward(desk.pool, per_second=10)
    chain.advance(seconds=1_000)
    await maker.sync()

    position = only_position(maker)
    batches = {
        "claim": maker.market.claim(position),
        "move": maker.market.move_position(position, [span(maker, 100, 200, x=10**6)]),
        "close": maker.market.close_position(position),
    }
    await maker.send(batches[action])
    assert reward_balance(maker, reward) == pytest.approx(10_000, abs=1)


async def test_a_claim_needs_the_mint_of_a_new_reward(chain: Chain) -> None:
    desk = await chain.open_desk(extensions=1)
    maker = desk.maker
    await maker.send(maker.market.open_position([span(maker, 10, 20, x=10**6)]))
    chain.initialize_reward(desk.pool, chain.create_mint(6))
    await maker.market.fetch(chain.rpc, {desk.pool})
    with pytest.raises(InvalidParameterError, match="has not read reward"):
        maker.market.claim(only_position(maker))
    await maker.market.read_mints(chain.rpc)
    await maker.send(maker.market.claim(only_position(maker)))


async def test_the_layout_version_starts_again_at_0(desk: Desk) -> None:
    maker, chain = desk.maker, desk.chain
    await maker.send(maker.market.open_position([span(maker, 10, 20, x=10**6)]))
    address = only_position(maker).address
    data, ranges = types.PositionArray.split(bytes(chain.account(address).data))
    chain.set_account(address, replace(data, layout_version=65_535).encode() + ranges, PROGRAM_ID)
    await maker.sync()
    await maker.send(
        maker.market.move_position(only_position(maker), [span(maker, 30, 40, x=10**6)])
    )
    assert only_position(maker).data.layout_version == 1


async def provide(desk: Desk) -> None:
    """Puts positions and limit orders on both sides of the price."""
    maker = desk.maker
    await maker.send(
        maker.market.open_position(
            [
                span(maker, -600, 600, 10**8, 10**8),
                span(maker, 100, 300, x=10**8),
                span(maker, -300, -100, y=10**8),
            ]
        )
    )
    await maker.send(
        maker.market.open_orders(
            quotes(maker, [-20, -150, -400], "20"), quotes(maker, [20, 150, 400], "20")
        )
    )


async def assert_swap_lands(taker: Trader, quote: SwapQuote) -> None:
    before = taker.held()
    await taker.send(taker.market.swap(quote))
    after = change(taker.held(), before)
    received, paid = (after.y, -after.x) if quote.swap_for_y else (after.x, -after.y)
    assert (paid, received) == (quote.amount_in, quote.amount_out)
    pool = taker.market.pool.data
    assert (pool.sqrt_price, pool.tick_current_id, pool.liquidity) == (
        quote.sqrt_price,
        quote.tick_id,
        quote.liquidity,
    )


@pytest.mark.parametrize("collect_fee_mode", [0, 1])
@pytest.mark.parametrize("swap_for_y", [True, False])
@pytest.mark.parametrize("amount", [1_000, 30_000_000, 90_000_000])
async def test_a_swap_moves_what_its_quote_says(
    chain: Chain, collect_fee_mode: int, swap_for_y: bool, amount: int
) -> None:
    mint_x, mint_y = chain.create_mint(6), chain.create_mint(6)
    chain.add_token_badge(mint_y)
    dynamic = types.DynamicFeeConfig(
        max_volatility_accumulator=100_000,
        variable_fee_control=40_000,
        filter_period=10,
        decay_period=120,
        reduction_factor=5_000,
        min_delta_tick_for_significant_swap=10,
        initialized=1,
    )
    pool = chain.create_pool(
        mint_x,
        mint_y,
        tick_spacing=10,
        collect_fee_mode=collect_fee_mode,
        dynamic_fee=dynamic,
    )
    desk = Desk(chain, pool, await chain.open_trader(pool), await chain.open_trader(pool))
    # The dynamic fee needs a clock that is past its last swap at time 0.
    chain.advance(seconds=100_000)
    await provide(desk)
    await desk.taker.sync()
    for _ in range(2):
        quoted = desk.taker.market.quote_swap(amount, swap_for_y=swap_for_y)
        await assert_swap_lands(desk.taker, quoted)


@pytest.mark.parametrize("swap_for_y", [True, False])
@pytest.mark.parametrize("limit", [None, 10, 150, 1_000])
async def test_a_partial_fill_moves_what_its_quote_says(
    desk: Desk, swap_for_y: bool, limit: int | None
) -> None:
    await provide(desk)
    taker = desk.taker
    await taker.sync()
    price = None
    if limit is not None:
        price = taker.market.tick_price(-limit if swap_for_y else limit)
    quoted = taker.market.quote_partial_fill(10**9, swap_for_y=swap_for_y, price_limit=price)
    assert quoted.amount_left > 0
    await assert_swap_lands(taker, quoted)


async def test_a_swap_fails_below_its_minimum(desk: Desk) -> None:
    await provide(desk)
    taker = desk.taker
    other = await desk.chain.open_trader(desk.pool)
    await taker.sync()
    quoted = taker.market.quote_swap(10**7, swap_for_y=True, slippage_bps=1)
    batch = taker.market.swap(quoted)
    await other.swap(10**8, swap_for_y=True)
    before = taker.held()
    assert await taker.fail(batch) == ErrorCode.EXCEEDED_SLIPPAGE
    assert taker.held() == before


@pytest.mark.parametrize("swap_for_y", [True, False])
async def test_a_swap_crosses_tick_arrays(chain: Chain, swap_for_y: bool) -> None:
    desk = await chain.open_desk(tick_spacing=1)
    maker, side = desk.maker, -1 if swap_for_y else 1
    # Each range is within a tick array of its own.
    ranges = [
        span(maker, start, start + 100, x=10**7)
        if side > 0
        else span(maker, -start - 100, -start, y=10**7)
        for start in (1, 130, 260)
    ]
    await maker.send(maker.market.open_position(ranges))
    await desk.taker.sync()
    quoted = desk.taker.market.quote_swap(25 * 10**6, swap_for_y=swap_for_y)
    assert len(quoted.tick_arrays) == 3
    await assert_swap_lands(desk.taker, quoted)


@pytest.mark.parametrize("first", ["order", "position"])
async def test_outer_tick_arrays_get_a_bitmap_extension(chain: Chain, first: str) -> None:
    desk = await chain.open_desk(tick_spacing=1)
    maker = desk.maker
    order = maker.market.open_orders(*one_side(maker, [66_000], is_ask=True))
    position = maker.market.open_position([span(maker, 66_000, 66_100, x=10**7)])
    # Both create it, because neither knows which one lands first.
    for batch in (order, position) if first == "order" else (position, order):
        await maker.send(batch)
    assert maker.market.pool.data.is_bitmap_extension_initialized
    assert len(maker.market.open_orders(*one_side(maker, [66_000], is_ask=True)).instructions) == 1


@pytest.mark.parametrize("side", [1, -1])
async def test_liquidity_in_outer_tick_arrays(chain: Chain, side: int) -> None:
    desk = await chain.open_desk(tick_spacing=1, bitmap_extension=True)
    maker, taker = desk.maker, desk.taker
    lower, upper = sorted((side * 66_000, side * 66_100))
    amounts = (10**7, 0) if side > 0 else (0, 10**7)
    await maker.send(maker.market.open_position([span(maker, lower, upper, *amounts)]))
    order = one_side(maker, [side * 66_200], is_ask=side > 0)
    await maker.send(maker.market.open_orders(*order))

    swap_for_y = side < 0
    await taker.sync()
    quoted = taker.market.quote_partial_fill(10**11, swap_for_y=swap_for_y)
    assert all(not -512 <= index < 512 for index in quoted.tick_arrays)
    await assert_swap_lands(taker, quoted)

    await maker.sync()
    expected = payout(maker)
    assert expected != (0, 0)
    assert await cancel_all(maker) == expected
    await maker.send(maker.market.close_position(only_position(maker)))
    assert not maker.market.positions


@pytest.mark.parametrize("swap_for_y", [True, False])
async def test_transfer_fees_are_part_of_what_is_spent(chain: Chain, swap_for_y: bool) -> None:
    mint_x = chain.create_transfer_fee_mint(6, 100)
    mint_y = chain.create_transfer_fee_mint(6, 250, maximum=5_000)
    pool = chain.create_pool(mint_x, mint_y, tick_spacing=10)
    desk = Desk(chain, pool, await chain.open_trader(pool), await chain.open_trader(pool))
    maker, taker = desk.maker, desk.taker

    batch = maker.market.open_orders(quotes(maker, [-10]), quotes(maker, [10]))
    before = maker.held()
    await maker.send(batch)
    assert_spent(maker, before, batch)
    assert batch.max_spent_x > 10**6

    deposit = maker.market.open_position([span(maker, -200, 200, 10**8, 10**8)])
    before = maker.held()
    await maker.send(deposit)
    spent = change(before, maker.held())
    assert spent.x <= deposit.max_spent_x
    assert spent.y <= deposit.max_spent_y

    await taker.sync()
    quoted = taker.market.quote_swap(10**7, swap_for_y=swap_for_y)
    assert quoted.transfer_fee_in > 0
    assert quoted.transfer_fee_out > 0
    await assert_swap_lands(taker, quoted)

    await maker.sync()
    fee_x = maker.market.mint_x.transfer_fee(0)
    fee_y = maker.market.mint_y.transfer_fee(0)
    # Each cancel is a transfer of its own, with its own fee.
    received = Amounts(0, 0)
    for order in maker.market.orders.values():
        for fill in maker.market.fills(order):
            paid = fill.payout
            received = received.plus(Amounts(fee_x.received(paid.x), fee_y.received(paid.y)))
    before = maker.held()
    await maker.send(maker.market.cancel_orders())
    assert change(maker.held(), before) == received
    await maker.send(maker.market.close_position(only_position(maker)))


@pytest.mark.parametrize("hooked", ["x", "y", "xy"])
async def test_mints_with_a_transfer_hook(chain: Chain, hooked: str) -> None:
    mint_x, mint_y = (
        chain.create_hook_mint(6) if token in hooked else chain.create_mint(6) for token in "xy"
    )
    pool = chain.create_pool(mint_x, mint_y, tick_spacing=10)
    maker, taker = await chain.open_trader(pool), await chain.open_trader(pool)

    batch = maker.market.open_orders(quotes(maker, [-10]), quotes(maker, [10]))
    before = maker.held()
    await maker.send(batch)
    assert_spent(maker, before, batch)
    await maker.send(maker.market.open_position([span(maker, -100, 100, 10**7, 10**7)]))
    for swap_for_y in (True, False):
        await taker.sync()
        quoted = taker.market.quote_swap(10**6, swap_for_y=swap_for_y)
        await assert_swap_lands(taker, quoted)
    await maker.sync()
    expected = payout(maker)
    assert await cancel_all(maker) == expected
    await maker.send(maker.market.move_position(only_position(maker), ladder(maker, 1)))
    await maker.send(maker.market.close_position(only_position(maker)))


async def test_cancel_with_no_orders_builds_nothing(desk: Desk) -> None:
    assert not desk.maker.market.cancel_orders().instructions
