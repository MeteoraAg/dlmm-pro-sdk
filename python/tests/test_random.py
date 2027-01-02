"""Random steps against the program's binary, each one predicted by the SDK to the unit."""

import random
from collections import Counter
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, replace
from decimal import Decimal

import pytest
from chain import NO_DYNAMIC_FEE, Chain
from solders.keypair import Keypair
from solders.pubkey import Pubkey
from solders.transaction_metadata import FailedTransactionMetadata
from spl.token.constants import TOKEN_PROGRAM_ID

from dlmm_pro.accounts import LimitOrder, Position, PositionRange, Tick
from dlmm_pro.bitmap import tick_arrays_ahead
from dlmm_pro.curve import Amounts, deposit_amounts, liquidity_from_amounts, withdraw_amounts
from dlmm_pro.errors import DlmmProError, InvalidParameterError
from dlmm_pro.fees import claimable_fees
from dlmm_pro.idl import types
from dlmm_pro.market import LiquidityRange, Market
from dlmm_pro.orders import Quote
from dlmm_pro.pda import find_token_account
from dlmm_pro.quote import SwapQuote
from dlmm_pro.tick import sqrt_price_at_tick, tick_array_index
from dlmm_pro.transaction import Batch

SEEDS = range(40)
STEPS = 60
USDC = Pubkey.from_string("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v")
FUNDS = 4 * 10**18
# The first tick that only a bitmap extension covers, at a tick spacing of 1.
EXTENSION_TICK = 512 * 128
# How far from the start price the ranges and orders of each tick spacing go.
REACH = {1: 700, 10: 4_000, 64: 24_000, 256: 66_000}
NOTHING = Amounts(0, 0)


@dataclass
class Maker:
    keypair: Keypair
    market: Market
    balances: Amounts


def minus(left: Amounts, right: Amounts) -> Amounts:
    return Amounts(left.x - right.x, left.y - right.y)


def total(amounts: list[Amounts]) -> Amounts:
    return Amounts(sum(item.x for item in amounts), sum(item.y for item in amounts))


def find_tick(market: Market, tick_id: int) -> Tick | None:
    index = tick_array_index(tick_id, market.pool.data.tick_spacing)
    array = market.tick_arrays.get(index)
    return array.tick(tick_id) if array else None


def open_amount(tick: Tick) -> int:
    return tick.open_order_amount + tick.processed_order_remaining_amount


def fees_of(market: Market, position: Position) -> Amounts:
    return claimable_fees(market.pool, position, lambda tick_id: find_tick(market, tick_id))


def share_of(item: PositionRange, bps: int) -> int:
    return item.unlocked_liquidity * bps // 10_000


def withdrawal(market: Market, position: Position, bps: int = 10_000) -> Amounts:
    return total(
        [
            withdraw_amounts(market.pool.price, item.lower_id, item.upper_id, share_of(item, bps))
            for item in position.ranges
        ]
    )


def rounding(orders: list[LimitOrder]) -> tuple[Amounts, Amounts]:
    """Returns how far canceling orders together can be from the sum of their payouts.

    It is exact unless several are at one tick. There a cancel changes what the next one gets: a
    unit of what it offered can turn out filled, which pays the price of the unit, and the fees
    round up to a unit higher.
    """
    counts = Counter(item.tick_id for order in orders for item in order.open_ticks)
    lowest = highest = NOTHING
    for order in orders:
        for item in order.open_ticks:
            if counts[item.tick_id] == 1:
                continue
            price = sqrt_price_at_tick(item.tick_id) ** 2
            worth = price >> 128 if item.is_ask else 2**128 // price
            low, high = Amounts(-1, 0), Amounts(1, worth + 2)
            if not item.is_ask:
                low, high = Amounts(0, -1), Amounts(worth + 2, 1)
            lowest, highest = lowest.plus(low), highest.plus(high)
    return lowest, highest


class Simulation:
    def __init__(self, seed: int) -> None:
        self.rng = random.Random(seed)
        self.chain = Chain()
        self.delegates: dict[Pubkey, Keypair] = {}
        # Addresses are random, so choices go by when things were opened.
        self.opened: list[Pubkey] = []

    async def start(self) -> None:
        rng = self.rng
        # The clock of LiteSVM starts at 0, where a dynamic fee has no reference yet.
        self.chain.advance(seconds=1_800_000_000)
        self.spacing = rng.choice([1, 1, 10, 64, 256])
        extension = rng.random() < 0.3
        start = rng.randint(-60_000, 60_000)
        if extension and self.spacing == 1:
            start = rng.choice([-1, 1]) * EXTENSION_TICK + rng.randint(-200, 200)
        if rng.random() < 0.3:
            start = start // self.spacing * self.spacing
        self.start_tick = start
        low, high = sqrt_price_at_tick(start), sqrt_price_at_tick(start + 1)
        sqrt_price = low if rng.random() < 0.3 else rng.randrange(low, high)
        mode = int(rng.random() < 0.4)
        self.mint_x = self.chain.create_mint(rng.randint(0, 12))
        if mode:
            # Only some mints can be the one that all fees are collected in.
            self.mint_y = self._usdc()
        else:
            self.mint_y = self.chain.create_mint(rng.randint(0, 12))
        fee = rng.choice([100_000, rng.randint(100_000, 50_000_000)])
        dynamic = self._dynamic_fee() if rng.random() < 0.5 else NO_DYNAMIC_FEE
        self.pool = self.chain.create_pool(
            self.mint_x,
            self.mint_y,
            sqrt_price=sqrt_price,
            tick_spacing=self.spacing,
            fee_numerator=fee,
            dynamic_fee=dynamic,
            collect_fee_mode=mode,
            bitmap_extension=extension,
        )
        self.makers = [await self._maker() for _ in range(rng.randint(2, 3))]

    def _usdc(self) -> Pubkey:
        template = self.chain.create_mint(6)
        self.chain.set_account(USDC, self.chain.account(template).data, TOKEN_PROGRAM_ID)
        return USDC

    def _dynamic_fee(self) -> types.DynamicFeeConfig:
        rng = self.rng
        accumulator = rng.randint(10_000, 5_000_000)
        highest_control = min(5_000_000, 990_000_000 * 10**11 // accumulator**2)
        filter_period = rng.randint(1, 100)
        return types.DynamicFeeConfig(
            max_volatility_accumulator=accumulator,
            variable_fee_control=rng.randint(1_000, highest_control),
            filter_period=filter_period,
            decay_period=rng.randint(filter_period + 1, 3_600),
            reduction_factor=rng.randint(1, 9_999),
            min_delta_tick_for_significant_swap=rng.randint(1, 100),
            initialized=1,
        )

    async def _maker(self) -> Maker:
        keypair = self.chain.wallet()
        for mint in (self.mint_x, self.mint_y):
            self.chain.fund(keypair.pubkey(), mint, FUNDS)
        market = await Market.load(self.chain.rpc, self.pool, keypair.pubkey(), depth=32)
        return Maker(keypair, market, Amounts(FUNDS, FUNDS))

    def balances(self, owner: Pubkey) -> Amounts:
        return Amounts(
            *(
                self.chain.balance(find_token_account(owner, mint, TOKEN_PROGRAM_ID))
                for mint in (self.mint_x, self.mint_y)
            )
        )

    def send(
        self,
        maker: Maker,
        batch: Batch,
        expected: Amounts,
        signer: Keypair | None = None,
        *,
        margin: tuple[Amounts, Amounts] = (NOTHING, NOTHING),
    ) -> None:
        """Sends a batch and checks what it moves into the maker's token accounts."""
        before = self.balances(maker.keypair.pubkey())
        self.chain.send(batch, signer or maker.keypair)
        moved = minus(self.balances(maker.keypair.pubkey()), before)
        extra = minus(moved, expected)
        message = f"moved {moved}, predicted {expected}"
        lowest, highest = margin
        assert lowest.x <= extra.x <= highest.x, message
        assert lowest.y <= extra.y <= highest.y, message
        maker.balances = maker.balances.plus(moved)

    async def step(self) -> None:
        steps: list[tuple[Callable[[Maker], Awaitable[None]], int]] = [
            (self.open_orders, 20),
            (self.reject_order, 2),
            (self.cancel_orders, 8),
            (self.open_position, 10),
            (self.move_position, 5),
            (self.withdraw, 5),
            (self.claim, 7),
            (self.close_position, 3),
            (self.swap, 25),
            (self.swap_to_order, 15),
            (self.wait, 5),
        ]
        actions, weights = zip(*steps, strict=True)
        action = self.rng.choices(actions, weights)[0]
        maker = self.rng.choice(self.makers)
        await maker.market.refresh(self.chain.rpc)
        await action(maker)

    def _orders(self, market: Market) -> list[LimitOrder]:
        return sorted(market.orders.values(), key=lambda order: self.opened.index(order.address))

    def _positions(self, market: Market) -> list[Position]:
        return sorted(market.positions.values(), key=lambda item: self.opened.index(item.address))

    async def wait(self, _: Maker) -> None:
        seconds = self.rng.choice([1, 30, 200, 1_000, 5_000])
        self.chain.advance(seconds=seconds, slots=seconds)

    def _units(self, value: int, tick_id: int) -> int:
        """Returns the token X that is worth an amount of token Y at a tick."""
        return max(value * 2**128 // sqrt_price_at_tick(tick_id) ** 2, 1)

    def _value(self, low: int, high: int) -> int:
        return int(10 ** self.rng.uniform(low, high))

    def _usable(self, tick_id: int) -> int:
        reach = REACH[self.spacing]
        tick_id = min(max(tick_id, self.start_tick - reach), self.start_tick + reach)
        return tick_id // self.spacing * self.spacing

    def _busy_ticks(self) -> list[int]:
        ticks: set[int] = set()
        for maker in self.makers:
            for order in maker.market.orders.values():
                ticks.update(item.tick_id for item in order.open_ticks)
            for position in maker.market.positions.values():
                for item in position.ranges:
                    ticks.update((item.lower_id, item.upper_id))
        return sorted(ticks)

    def _order_tick(self, base: int, *, is_ask: bool) -> int:
        """Returns a tick that an order of a side can rest at."""
        first = base + self.spacing if is_ask else base
        sign = 1 if is_ask else -1
        busy = [tick for tick in self._busy_ticks() if sign * (tick - first) >= 0]
        if busy and self.rng.random() < 0.5:
            return self.rng.choice(busy)
        steps = self.rng.choice([0, self.rng.randint(0, 6), self.rng.randint(0, 40)])
        if self.rng.random() < 0.1:
            steps = self.rng.randint(0, REACH[self.spacing] // self.spacing)
        return first + sign * steps * self.spacing

    def _quote(self, market: Market, tick_id: int, *, is_ask: bool) -> Quote:
        value = self.rng.choice([self._value(3, 5), self._value(7, 10), self._value(7, 10)])
        atoms = self._units(value, tick_id)
        if not is_ask:
            # A bid is sized in token X and has to be worth at least one unit of token Y.
            atoms += 1
        size = Decimal(atoms).scaleb(-market.mint_x.decimals)
        return Quote(market.tick_price(tick_id), size)

    async def open_orders(self, maker: Maker) -> None:
        market, rng = maker.market, self.rng
        is_ask = rng.random() < 0.5
        base = market.pool.data.tick_current_id // self.spacing * self.spacing
        count = rng.choice([1, 1, 2, 3, 5, 10, 25])
        quotes = [
            self._quote(market, self._order_tick(base, is_ask=is_ask), is_ask=is_ask)
            for _ in range(count)
        ]
        delegate = None
        if rng.random() < 0.2:
            delegate = rng.choice([other for other in self.makers if other is not maker]).keypair
        batch = market.open_orders(
            asks=quotes if is_ask else (),
            bids=() if is_ask else quotes,
            max_drift=rng.choice([None, None, None, 2]),
            cancel_delegate=delegate.pubkey() if delegate else None,
        )
        spent = self._spent(batch, maker)
        assert spent.x <= batch.max_spent_x
        assert spent.y <= batch.max_spent_y
        await market.refresh(self.chain.rpc)
        (address,) = batch.orders
        self.opened.append(address)
        order = market.orders[address]
        # Without transfer fees the wallet pays exactly what the order offers.
        offered = sum(item.amount for item in order.ticks)
        assert spent == (Amounts(offered, 0) if is_ask else Amounts(0, offered))
        if delegate:
            self.delegates[address] = delegate

    def _spent(self, batch: Batch, maker: Maker) -> Amounts:
        before = self.balances(maker.keypair.pubkey())
        self.chain.send(batch, maker.keypair)
        spent = minus(before, self.balances(maker.keypair.pubkey()))
        maker.balances = minus(maker.balances, spent)
        return spent

    async def reject_order(self, maker: Maker) -> None:
        market = maker.market
        is_ask = self.rng.random() < 0.5
        base = market.pool.data.tick_current_id // self.spacing * self.spacing
        tick_id = base if is_ask else base + self.spacing
        quotes = [self._quote(market, tick_id, is_ask=is_ask)]
        batch = market.open_orders(asks=quotes if is_ask else (), bids=() if is_ask else quotes)
        result = self.chain.try_send(batch, maker.keypair)
        assert isinstance(result, FailedTransactionMetadata), "the price has reached the order"

    async def cancel_orders(self, maker: Maker) -> None:
        market = maker.market
        if not market.orders:
            return
        orders = self._orders(market)
        chosen = self.rng.sample(orders, min(len(orders), self.rng.choice([1, 1, 2, 3])))
        delegate = self.delegates.get(chosen[0].address)
        if delegate and chosen[0].open_ticks:
            batch = market.cancel_orders(chosen[:1], delegate=delegate.pubkey())
            self.send(maker, batch, self._payout(market, chosen[:1]), delegate)
            return
        expected = self._payout(market, chosen)
        self.send(maker, market.cancel_orders(chosen), expected, margin=rounding(chosen))

    def _payout(self, market: Market, orders: list[LimitOrder]) -> Amounts:
        return total([fill.payout for order in orders for fill in market.fills(order)])

    def _ranges(self, market: Market) -> dict[tuple[int, int], Amounts]:
        rng = self.rng
        ranges: dict[tuple[int, int], Amounts] = {}
        current = market.pool.data.tick_current_id
        busy = self._busy_ticks()
        for _ in range(rng.choice([1, 1, 2, 3, 5])):
            width = self.spacing * rng.choice([1, 2, rng.randint(3, 30), rng.randint(100, 600)])
            lower = current + self.spacing * rng.randint(-40, 40) - rng.choice([0, width // 2])
            if busy and rng.random() < 0.3:
                lower = rng.choice(busy)
            lower = self._usable(lower)
            upper = self._usable(lower + width)
            if upper <= lower:
                upper = lower + self.spacing
            value = self._value(8, 11)
            ranges[lower, upper] = Amounts(self._units(value, lower), value)
        return ranges

    def _liquidity_ranges(
        self, market: Market, ranges: dict[tuple[int, int], Amounts]
    ) -> list[LiquidityRange]:
        return [
            LiquidityRange(market.tick_price(lower), market.tick_price(upper), *amounts)
            for (lower, upper), amounts in ranges.items()
        ]

    def _deposit(
        self, market: Market, ranges: dict[tuple[int, int], Amounts]
    ) -> tuple[Amounts, dict[tuple[int, int], int]]:
        price = market.pool.price
        liquidity = {
            ids: liquidity_from_amounts(price, *ids, *amounts) for ids, amounts in ranges.items()
        }
        needed = total([deposit_amounts(price, *ids, added) for ids, added in liquidity.items()])
        return needed, liquidity

    def _check_liquidity(self, position: Position, expected: dict[tuple[int, int], int]) -> None:
        actual = {
            (item.lower_id, item.upper_id): item.liquidity
            for item in position.ranges
            if item.liquidity
        }
        assert actual == expected

    async def open_position(self, maker: Maker) -> None:
        market = maker.market
        if len(market.positions) >= 3:
            return
        ranges = self._ranges(market)
        try:
            batch = market.open_position(self._liquidity_ranges(market, ranges))
        except InvalidParameterError:
            return
        needed, liquidity = self._deposit(market, ranges)
        assert needed.x <= batch.max_spent_x
        assert needed.y <= batch.max_spent_y
        self.send(maker, batch, minus(NOTHING, needed))
        await market.refresh(self.chain.rpc)
        (address,) = batch.positions
        self.opened.append(address)
        self._check_liquidity(market.positions[address], liquidity)

    def _position(self, market: Market) -> Position | None:
        positions = self._positions(market)
        return self.rng.choice(positions) if positions else None

    async def move_position(self, maker: Maker) -> None:
        market = maker.market
        position = self._position(market)
        if position is None:
            return
        ranges = self._ranges(market)
        if self.rng.random() < 0.4:
            kept = self.rng.choice(position.ranges)
            value = self._value(8, 11)
            ranges[kept.lower_id, kept.upper_id] = Amounts(self._units(value, kept.lower_id), value)
        try:
            batch = market.move_position(position, self._liquidity_ranges(market, ranges))
        except InvalidParameterError:
            return
        needed, liquidity = self._deposit(market, ranges)
        assert needed.x <= batch.max_spent_x
        assert needed.y <= batch.max_spent_y
        freed = withdrawal(market, position).plus(fees_of(market, position))
        self.send(maker, batch, minus(freed, needed))
        await market.refresh(self.chain.rpc)
        self._check_liquidity(market.positions[position.address], liquidity)

    async def withdraw(self, maker: Maker) -> None:
        market = maker.market
        position = self._position(market)
        if position is None or not any(item.unlocked_liquidity for item in position.ranges):
            return
        bps = self.rng.choice([10_000, self.rng.randint(1, 9_999)])
        if not any(share_of(item, bps) for item in position.ranges):
            return
        batch = market.withdraw_liquidity(position, share_bps=bps)
        self.send(maker, batch, withdrawal(market, position, bps))

    async def claim(self, maker: Maker) -> None:
        market = maker.market
        position = self._position(market)
        if position is None:
            return
        fees = fees_of(market, position)
        self.send(maker, market.claim(position), fees)
        await market.refresh(self.chain.rpc)
        assert fees_of(market, market.positions[position.address]) == NOTHING

    async def close_position(self, maker: Maker) -> None:
        position = self._position(maker.market)
        if position is not None:
            self._close(maker, position)

    def _close(self, maker: Maker, position: Position) -> None:
        market = maker.market
        freed = withdrawal(market, position).plus(fees_of(market, position))
        self.send(maker, market.close_position(position), freed)

    async def swap(self, maker: Maker) -> None:
        market, rng = maker.market, self.rng
        market.depth = rng.choice([1, 2, 32, 32, 32, 32])
        await market.refresh(self.chain.rpc)
        swap_for_y = rng.random() < 0.5
        current = market.pool.data.tick_current_id
        value = rng.choice(
            [self._value(0, 2), self._value(5, 9), self._value(7, 10), self._value(11, 13)]
        )
        amount = self._units(value, current) if swap_for_y else value
        kind = rng.choice(["exact", "exact", "partial", "limit"])
        limit = None
        if kind == "limit":
            away = rng.choice([rng.randint(-3, 3), rng.randint(1, 50) * self.spacing])
            limit = current - away if swap_for_y else current + away
            busy = self._busy_ticks()
            if busy and rng.random() < 0.5:
                limit = rng.choice(busy)
        await self._swap(maker, amount, swap_for_y=swap_for_y, kind=kind, limit=limit)

    async def swap_to_order(self, maker: Maker) -> None:
        """Swaps about as much as it takes to get into the orders at a tick."""
        market, rng = maker.market, self.rng
        market.depth = 32
        await market.refresh(self.chain.rpc)
        swap_for_y = rng.random() < 0.5
        current = market.pool.data.tick_current_id
        ahead: list[int] = []
        for tick_id in self._busy_ticks():
            if (tick_id <= current) != swap_for_y:
                continue
            tick = find_tick(market, tick_id)
            if tick and open_amount(tick) and tick.limit_order_is_ask != swap_for_y:
                ahead.append(tick_id)
        if not ahead:
            return
        ahead.sort(reverse=swap_for_y)
        target = ahead[min(rng.choice([0, 0, 0, 1, 2]), len(ahead) - 1)]
        try:
            full = market.quote_partial_fill(
                2**62, swap_for_y=swap_for_y, price_limit=market.tick_price(target)
            )
        except DlmmProError:
            return
        tick = find_tick(market, target)
        assert tick is not None
        whole = open_amount(tick)
        # The input that takes all orders of the tick.
        at_tick = self._units(whole, target) if swap_for_y else whole * tick.sqrt_price**2 >> 128
        part = int(at_tick * rng.random())
        amount = max(full.amount_in - rng.choice([0, part, at_tick + 1, at_tick // 2]), 1)
        kind = rng.choice(["exact", "partial", "limit"])
        limit = target if kind == "limit" else None
        await self._swap(maker, amount, swap_for_y=swap_for_y, kind=kind, limit=limit)

    async def _swap(
        self, maker: Maker, amount: int, *, swap_for_y: bool, kind: str, limit: int | None
    ) -> None:
        market = maker.market
        slippage = self.rng.choice([0, 10_000])
        try:
            if kind == "exact":
                quote = market.quote_swap(amount, swap_for_y=swap_for_y, slippage_bps=slippage)
            else:
                quote = market.quote_partial_fill(
                    amount,
                    swap_for_y=swap_for_y,
                    price_limit=None if limit is None else market.tick_price(limit),
                    slippage_bps=slippage,
                )
        except DlmmProError as error:
            self._check_failure(maker, amount, swap_for_y=swap_for_y, kind=kind, error=error)
            return
        await self._check_swap(maker, quote)

    def _check_failure(
        self, maker: Maker, amount: int, *, swap_for_y: bool, kind: str, error: DlmmProError
    ) -> None:
        market = maker.market
        ahead = tick_arrays_ahead(market.pool, market._extension, swap_for_y=swap_for_y)
        if len(ahead) > market.depth:
            return
        # Only what the instruction takes from a quote matters here.
        unquoted = SwapQuote(
            swap_for_y=swap_for_y,
            amount_in=amount,
            amount_out=0,
            min_amount_out=0,
            amount_left=0,
            transfer_fee_in=0,
            transfer_fee_out=0,
            liquidity_fee=0,
            limit_order_fee=0,
            protocol_fee=0,
            partner_fee=0,
            fees_in_token_x=False,
            sqrt_price=0,
            tick_id=0,
            liquidity=0,
            tick_arrays=(),
            is_partial_fill=False,
            tick_id_limit=None,
        )
        batch = market.swap(replace(unquoted, is_partial_fill=kind != "exact"))
        result = self.chain.try_send(batch, maker.keypair)
        assert isinstance(result, FailedTransactionMetadata), f"the program swaps despite {error!r}"

    async def _check_swap(self, maker: Maker, quote: SwapQuote) -> None:
        market = maker.market
        before = market.pool.data
        batch = market.swap(quote)
        paid, got = -quote.amount_in, quote.amount_out
        expected = Amounts(paid, got) if quote.swap_for_y else Amounts(got, paid)
        self.send(maker, batch, expected)
        await market.refresh(self.chain.rpc)
        after = market.pool.data
        assert (after.sqrt_price, after.tick_current_id, after.liquidity) == (
            quote.sqrt_price,
            quote.tick_id,
            quote.liquidity,
        )
        protocol = Amounts(
            after.protocol_fee_x - before.protocol_fee_x,
            after.protocol_fee_y - before.protocol_fee_y,
        )
        fee = quote.protocol_fee
        assert protocol == (Amounts(fee, 0) if quote.fees_in_token_x else Amounts(0, fee))
        # The next choices go by the busy ticks of every maker.
        for other in self.makers:
            await other.market.refresh(self.chain.rpc)

    async def finish(self) -> None:
        """Closes everything in a random order and adds up the tokens."""
        for maker in self.makers:
            await maker.market.refresh(self.chain.rpc)
        while open_makers := [m for m in self.makers if m.market.orders or m.market.positions]:
            maker = self.rng.choice(open_makers)
            market = maker.market
            await market.refresh(self.chain.rpc)
            position = self._position(market)
            if position is not None:
                self._close(maker, position)
            else:
                order = self.rng.choice(self._orders(market))
                self.send(maker, market.cancel_orders([order]), self._payout(market, [order]))
            await market.refresh(self.chain.rpc)
        self._check_totals()

    def _check_totals(self) -> None:
        pool = self.chain.pool(self.pool).data
        assert pool.liquidity == 0
        for maker in self.makers:
            assert self.balances(maker.keypair.pubkey()) == maker.balances
        reserves = Amounts(self.chain.balance(pool.reserve_x), self.chain.balance(pool.reserve_y))
        held = total([maker.balances for maker in self.makers]).plus(reserves)
        funded = FUNDS * len(self.makers)
        assert held == Amounts(funded, funded)
        assert reserves.x >= pool.protocol_fee_x
        assert reserves.y >= pool.protocol_fee_y


async def simulate(seed: int, steps: int = STEPS) -> None:
    simulation = Simulation(seed)
    await simulation.start()
    for _ in range(steps):
        await simulation.step()
    await simulation.finish()


@pytest.mark.parametrize("seed", SEEDS)
async def test_random_steps(seed: int) -> None:
    await simulate(seed)


async def test_refresh_forgets_a_closed_order() -> None:
    chain = Chain()
    maker = chain.wallet()
    x, y = chain.create_mint(6), chain.create_mint(6)
    pool = chain.create_pool(x, y, tick_spacing=10)
    for mint in (x, y):
        chain.fund(maker.pubkey(), mint, 10**12)
    opener = await Market.load(chain.rpc, pool, maker.pubkey())
    chain.send(opener.open_orders(asks=[Quote(Decimal("1.01"), Decimal(1))]), maker)
    # It knows the order from the NFT in the wallet, not because it opened it.
    market = await Market.load(chain.rpc, pool, maker.pubkey())
    chain.send(market.cancel_orders(), maker)
    await market.refresh(chain.rpc)
    assert not market.orders


@pytest.mark.parametrize(
    ("collect_fee_mode", "tick_id", "swapped", "extra"),
    [
        (0, 100, 1_001, Amounts(0, 1)),
        # A unit of X turns out sold, at a price of 10.
        (1, 23_030, 1_000, Amounts(-1, 11)),
    ],
)
async def test_cancel_of_orders_that_share_a_tick(
    collect_fee_mode: int, tick_id: int, swapped: int, extra: Amounts
) -> None:
    chain = Chain()
    maker, taker = chain.wallet(), chain.wallet()
    x, y = chain.create_mint(0), chain.create_mint(0)
    if collect_fee_mode:
        chain.set_account(USDC, chain.account(y).data, TOKEN_PROGRAM_ID)
        y = USDC
    pool = chain.create_pool(x, y, tick_spacing=10, collect_fee_mode=collect_fee_mode)
    for wallet in (maker, taker):
        for mint in (x, y):
            chain.fund(wallet.pubkey(), mint, 10**9)
    market = await Market.load(chain.rpc, pool, maker.pubkey())
    ask = Quote(market.tick_price(tick_id), Decimal(1_000))
    for _ in range(2):
        chain.send(market.open_orders(asks=[ask]), maker)
    other = await Market.load(chain.rpc, pool, taker.pubkey())
    chain.send(other.swap(other.quote_swap(swapped, swap_for_y=False)), taker)
    await market.refresh(chain.rpc)
    before, predicted = market.balances, market.inventory().orders
    chain.send(market.cancel_orders(), maker)
    await market.refresh(chain.rpc)
    assert minus(minus(market.balances, before), predicted) == extra
