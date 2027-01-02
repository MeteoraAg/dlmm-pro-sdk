"""A pool from the side of one market maker."""

import asyncio
from collections.abc import Collection, Iterable, Sequence
from contextlib import suppress
from dataclasses import dataclass
from decimal import Decimal
from typing import Self

from solana.rpc.async_api import AsyncClient
from solana.rpc.commitment import Commitment
from solders.clock import Clock
from solders.instruction import Instruction
from solders.keypair import Keypair
from solders.pubkey import Pubkey
from solders.system_program import TransferParams, transfer
from solders.sysvar import CLOCK
from spl.token.constants import TOKEN_PROGRAM_ID, WRAPPED_SOL_MINT
from spl.token.instructions import (
    close_account,
    create_idempotent_associated_token_account,
    sync_native,
)
from spl.token.models import CloseAccountParams, SyncNativeParams

from ._rpc import read_accounts, read_nft_mints
from ._wallet import HookAccounts, Wallet
from .accounts import ActionGroup, LimitOrder, Pool, Position, Tick, TickArray
from .bitmap import tick_arrays_ahead
from .curve import Amounts, deposit_amounts, liquidity_from_amounts, withdraw_amounts
from .errors import AccountNotFoundError, InvalidParameterError
from .fees import claimable_fees, trading_fee_numerator
from .idl import types
from .idl.constants import (
    FEE_DENOMINATOR,
    LIMIT_ORDER_MAX_TICK,
    MAX_BASIS_POINT,
    POOL_AUTHORITY,
    POSITION_MAX_RANGE,
)
from .idl.types import (
    CircuitBreaker,
    OpenLimitOrderParameters,
    RelativeTick,
    TickArrayBitmapExtension,
    TickLimitOrderAmount,
    TickRange,
)
from .mint import Mint, token_amount, token_program
from .orders import Fill, Quote, order_fill
from .pda import (
    find_bitmap_extension_address,
    find_limit_order_address,
    find_position_address,
    find_tick_array_address,
    find_token_account,
)
from .price import price_from_sqrt_price, tick_at_or_above, tick_at_or_below, tick_price
from .quote import SwapQuote, SwapState, max_with_slippage, quote_exact_in, quote_partial_fill
from .tick import align_tick, sqrt_price_at_tick, tick_array_index, tick_array_indexes
from .transaction import Batch

# A transaction cannot land later than about 150 slots after its blockhash.
_SLOTS_TO_LAND = 300


@dataclass(frozen=True, slots=True)
class LiquidityRange:
    """Liquidity to provide between two prices, with the amounts in the tokens' smallest units.

    A range below the price of the pool takes only token Y, and one above it only token X. It is
    rounded to usable ticks away from the price, and a range with both tokens to both sides.
    """

    lower: Decimal
    upper: Decimal
    amount_x: int = 0
    amount_y: int = 0


@dataclass(frozen=True, slots=True)
class Inventory:
    """What the owner has of both tokens, before transfer fees."""

    wallet: Amounts
    orders: Amounts
    """What canceling all limit orders pays out. Where several orders share a tick, rounding can
    turn a unit of one token into its price in the other."""
    positions: Amounts
    """The liquidity of all positions, with locked liquidity, and their fees."""

    @property
    def total(self) -> Amounts:
        return self.wallet.plus(self.orders).plus(self.positions)


class Market:
    """A pool with the limit orders, positions and balances that one wallet has in it.

    Only `load`, `refresh` and `fetch` read from the chain. Everything else goes by what they read,
    which `watch` or your own feed keeps up to date through `apply`. The methods that return a
    `Batch` build instructions for the owner to sign, and expect the token accounts of
    `setup_token_accounts`.
    """

    pool: Pool
    clock: Clock
    mint_x: Mint
    mint_y: Mint
    orders: dict[Pubkey, LimitOrder]
    """The owner's limit orders in the pool."""
    positions: dict[Pubkey, Position]
    """The owner's positions in the pool."""
    tick_arrays: dict[int, TickArray]
    """Those next to the price, and those of the orders and positions."""
    balances: Amounts
    """What is in the owner's token accounts."""
    slot: int
    """The newest slot that an account was read at."""

    def __init__(self, pool: Pubkey, owner: Pubkey, depth: int, commitment: Commitment) -> None:
        """Use `load` instead, which also reads the accounts."""
        self.address = pool
        self.owner = owner
        self.depth = depth
        self.commitment = commitment
        self.orders, self.positions, self.tick_arrays = {}, {}, {}
        self.balances = Amounts(0, 0)
        self.slot = 0
        self._extension_address = find_bitmap_extension_address(pool)
        self._extension: TickArrayBitmapExtension | None = None
        self._disabled_actions = 0
        self._reward_mints: tuple[Mint | None, ...] = ()
        self._hooks = HookAccounts()
        # When each account was read.
        self._slots: dict[Pubkey, int] = {}
        # The orders and positions, each with the slot until which it can still be opened.
        self._owned: dict[Pubkey, int] = {}
        self._followed: set[Pubkey] = {pool, CLOCK, POOL_AUTHORITY, self._extension_address}

    @classmethod
    async def load(
        cls,
        rpc: AsyncClient,
        pool: Pubkey,
        owner: Pubkey,
        *,
        depth: int = 3,
        commitment: Commitment = Commitment.CONFIRMED,
    ) -> Self:
        """Reads a pool and what the owner has in it.

        `depth` is how many tick arrays with liquidity or orders to follow on each side of the
        price. A swap can be quoted through that many.
        """
        market = cls(pool, owner, depth, commitment)
        await market.refresh(rpc)
        return market

    async def refresh(self, rpc: AsyncClient) -> None:
        """Reads everything again, and finds the owner's orders and positions by their NFTs."""
        nft_mints, _ = await asyncio.gather(
            read_nft_mints(rpc, self.owner, self.commitment),
            self.fetch(rpc, (self.address, CLOCK, POOL_AUTHORITY, self._extension_address)),
        )
        found = [
            find(mint)
            for mint in nft_mints
            for find in (find_limit_order_address, find_position_address)
        ]
        opening = {address: last for address, last in self._owned.items() if last >= self.slot}
        self._owned = dict.fromkeys(found, self.slot) | opening
        self.orders = {key: order for key, order in self.orders.items() if key in self._owned}
        self.positions = {key: item for key, item in self.positions.items() if key in self._owned}
        self._follow()
        await asyncio.gather(self.fetch(rpc, self._followed), self.read_mints(rpc))
        while missing := self.missing():
            await self.fetch(rpc, missing)

    async def fetch(self, rpc: AsyncClient, addresses: Collection[Pubkey]) -> None:
        """Reads some of the accounts that the market follows."""
        for account in await read_accounts(rpc, addresses, self.commitment):
            self._take(account.address, account.data, account.slot)
        self._follow()

    def accounts(self) -> set[Pubkey]:
        """Returns the accounts to watch, which change with the price and what the owner opens."""
        return set(self._followed)

    @property
    def opening(self) -> set[Pubkey]:
        """The orders and positions of batches that have not arrived, but still can.

        The inventory does not count them. One whose transaction failed is among them for about 2
        minutes.
        """
        return self._owned.keys() - self.orders.keys() - self.positions.keys()

    @property
    def has_new_reward(self) -> bool:
        """Tells if the pool got a reward since `read_mints`. Claims need it to be read."""
        return any(
            mint is None and reward.mint != Pubkey.default()
            for reward, mint in zip(self.pool.rewards, self._reward_mints, strict=True)
        )

    def missing(self) -> set[Pubkey]:
        """Returns the accounts that it follows and has not read yet.

        These are tick arrays that came near the price, or that a new order or position is in.
        """
        return self._followed - self._slots.keys()

    def apply(self, address: Pubkey, data: bytes, slot: int) -> None:
        """Takes in the data of an account at a slot, which is empty for a closed account.

        It ignores what is older than what it has, and accounts that it does not follow.
        """
        self._take(address, data, slot)
        self._follow()

    @property
    def price(self) -> Decimal:
        """Whole tokens Y for a whole token X."""
        return price_from_sqrt_price(self.pool.data.sqrt_price, *self._decimals)

    @property
    def lowest_ask(self) -> Decimal:
        """The lowest price at which an ask can rest. The program rejects one below it."""
        return self.tick_price(self._base_tick + self.pool.data.tick_spacing)

    @property
    def highest_bid(self) -> Decimal:
        """The highest price at which a bid can rest. The program rejects one above it."""
        return self.tick_price(self._base_tick)

    @property
    def fee_rate(self) -> Decimal:
        """The share of a swap that the pool takes as its trading fee now."""
        return Decimal(trading_fee_numerator(self.pool, self.clock)) / FEE_DENOMINATOR

    def tick_price(self, tick_id: int) -> Decimal:
        return tick_price(tick_id, *self._decimals)

    def is_enabled(self, action: ActionGroup) -> bool:
        """Tells if the program and the pool let the owner do something now.

        Some methods take more than one: `claim` also needs `MAINTENANCE`, and orders with a
        `cancel_delegate` need `POSITION_MANAGEMENT`.
        """
        if self._disabled_actions >> action & 1:
            return False
        match action:
            case ActionGroup.SWAP:
                return self.pool.can_swap(self.clock, self.owner)
            case ActionGroup.ADD_LIQUIDITY | ActionGroup.OPEN_LIMIT_ORDER:
                return self.pool.can_add_liquidity(self.clock, self.owner)
            case ActionGroup.REMOVE_LIQUIDITY | ActionGroup.CLOSE_LIMIT_ORDER:
                return self.pool.can_remove_liquidity(self.clock, self.owner)
        return True

    def fills(self, order: LimitOrder) -> tuple[Fill, ...]:
        """Returns how far an order is filled at each tick where it is not canceled."""
        return tuple(
            order_fill(self.pool, tick, self._find_tick(tick.tick_id)) for tick in order.open_ticks
        )

    def position_amounts(self, position: Position) -> Amounts:
        """Returns the liquidity of a position, with locked liquidity, and its fees."""
        amounts = claimable_fees(self.pool, position, self._find_tick)
        for item in position.ranges:
            amounts = amounts.plus(
                withdraw_amounts(self.pool.price, item.lower_id, item.upper_id, item.liquidity)
            )
        return amounts

    def inventory(self) -> Inventory:
        orders = positions = Amounts(0, 0)
        for order in self.orders.values():
            for fill in self.fills(order):
                orders = orders.plus(fill.payout)
        for position in self.positions.values():
            positions = positions.plus(self.position_amounts(position))
        return Inventory(self.balances, orders, positions)

    def open_orders(
        self,
        bids: Iterable[Quote] = (),
        asks: Iterable[Quote] = (),
        *,
        max_drift: int | None = None,
        cancel_delegate: Pubkey | None = None,
    ) -> Batch:
        """Opens a limit order for the bids and one for the asks, each with up to 25 prices.

        Bids are rounded down and asks up to a usable tick. The transaction fails if the price
        has reached one of them. With `max_drift` they instead move along with the price, by up
        to so many tick spacings, and the transaction fails if the price moved further.

        `cancel_delegate` is a wallet that can cancel the orders, with the payout to the owner.

        The first order or position at prices outside the pool's own bitmap also creates its
        bitmap extension, and the owner pays the rent for it.
        """
        batch = Batch()
        for quotes, is_ask in ((bids, False), (asks, True)):
            ticks = self._order_ticks(quotes, is_ask=is_ask)
            if len(ticks) > LIMIT_ORDER_MAX_TICK:
                raise InvalidParameterError(f"{len(ticks)} prices do not fit in one limit order")
            if ticks:
                batch += self._open_order(ticks, is_ask, max_drift, cancel_delegate)
        return batch

    def cancel_orders(
        self, orders: Iterable[LimitOrder] | None = None, *, delegate: Pubkey | None = None
    ) -> Batch:
        """Cancels limit orders, all by default, and closes them.

        With a `delegate`, that wallet signs instead of the owner. It cannot close the orders,
        which the owner can do later with this method.
        """
        wallet = self._wallet
        built: list[Instruction] = []
        for order in list(self.orders.values()) if orders is None else orders:
            if order.open_ticks:
                built.append(wallet.cancel_limit_order(order, delegate or self.owner))
            if delegate is None:
                built.append(wallet.close_limit_order(order))
        return Batch(tuple(built))

    def replace_orders(
        self,
        bids: Iterable[Quote] = (),
        asks: Iterable[Quote] = (),
        *,
        orders: Iterable[LimitOrder] | None = None,
        max_drift: int | None = None,
        cancel_delegate: Pubkey | None = None,
    ) -> Batch:
        """Cancels limit orders, all by default, and opens new ones. See `open_orders`.

        It only cancels orders that have arrived in the market. While those of the last batch are
        in `opening`, another one would add to them.

        One order a side can be replaced in one transaction, unless the prices are spread over
        many tick arrays. Then replace each side in its own transaction.
        """
        return self.cancel_orders(orders) + self.open_orders(
            bids, asks, max_drift=max_drift, cancel_delegate=cancel_delegate
        )

    def open_position(self, ranges: Iterable[LiquidityRange], *, slippage_bps: int = 100) -> Batch:
        """Opens a position with liquidity in up to 45 ranges.

        The liquidity is what the amounts pay for at the price that the market has. If the price
        moves, the program takes up to `slippage_bps` more than that needs of a token, and the
        transaction fails beyond that.
        """
        deposits = self._deposits(ranges)
        nft = Keypair()
        address = self._expect(find_position_address(nft.pubkey()))
        opened = Batch(
            (self._wallet.open_position(nft.pubkey(), list(deposits)),),
            signers=(nft,),
            positions=(address,),
        )
        return opened + self._deposit(nft.pubkey(), list(deposits), deposits, 0, slippage_bps)

    def move_position(
        self, position: Position, ranges: Iterable[LiquidityRange], *, slippage_bps: int = 100
    ) -> Batch:
        """Withdraws a position, claims its fees and rewards, and deposits into other ranges.

        Ranges with locked liquidity stay. See `open_position` for the rest.
        """
        deposits = self._deposits(ranges)
        layout = list(position.tick_ranges)
        added = [item for item in deposits if item not in layout]
        if len(layout) + len(added) > POSITION_MAX_RANGE:
            raise InvalidParameterError(
                f"{len(layout)} old and {len(added)} new ranges do not fit in one position"
            )
        dropped = {
            index: item
            for index, item in enumerate(layout)
            if item not in deposits
            and position.ranges[index].liquidity == self._unlocked_liquidity(position, index)
        }
        wallet, nft_mint = self._wallet, position.data.nft_mint
        built = [*self._withdraw(position), *wallet.claim(position)]
        version = position.data.layout_version
        # A position cannot be without a range, so the new ones go first. Each change counts up the
        # version, which starts again at 0 after the last u16.
        if added:
            built.append(wallet.expand_position(nft_mint, added))
            version = (version + 1) % 2**16
        if dropped:
            built.append(wallet.remove_ranges(nft_mint, dropped, version))
            version = (version + 1) % 2**16
        layout = [item for index, item in enumerate(layout) if index not in dropped] + added
        return Batch(tuple(built)) + self._deposit(
            nft_mint, layout, deposits, version, slippage_bps
        )

    def withdraw_liquidity(
        self,
        position: Position,
        *,
        share_bps: int = MAX_BASIS_POINT,
        min_amount_x: int = 0,
        min_amount_y: int = 0,
    ) -> Batch:
        """Withdraws a share of the liquidity in every range, all by default.

        The fees and rewards stay to be claimed.
        """
        return Batch(tuple(self._withdraw(position, share_bps, (min_amount_x, min_amount_y))))

    def claim(self, position: Position) -> Batch:
        """Claims the fees and rewards of a position."""
        wallet = self._wallet
        return Batch((wallet.refresh(position), *wallet.claim(position)))

    def close_position(self, position: Position) -> Batch:
        """Withdraws a position, claims its fees and rewards, and closes it."""
        wallet = self._wallet
        return Batch(
            (*self._withdraw(position), *wallet.claim(position), wallet.close_position(position))
        )

    def quote_swap(self, amount_in: int, *, swap_for_y: bool, slippage_bps: int = 50) -> SwapQuote:
        """Quotes a swap of all of an amount, which fails on chain if it cannot use all of it."""
        state = self._swap_state(swap_for_y=swap_for_y)
        return quote_exact_in(state, amount_in, slippage_bps=slippage_bps, swapper=self.owner)

    def quote_partial_fill(
        self,
        amount_in: int,
        *,
        swap_for_y: bool,
        price_limit: Decimal | None = None,
        slippage_bps: int = 50,
    ) -> SwapQuote:
        """Quotes a swap that stops at a price and leaves the rest of the input in the wallet.

        `slippage_bps` is taken off what it quotes as the output, so a swap that fills less than
        that on chain fails. Use 10,000 to take any fill up to the limit.
        """
        tick_id_limit = None
        if price_limit is not None:
            find_tick = tick_at_or_above if swap_for_y else tick_at_or_below
            tick_id_limit = find_tick(price_limit, *self._decimals, 1)
        return quote_partial_fill(
            self._swap_state(swap_for_y=swap_for_y),
            amount_in,
            tick_id_limit=tick_id_limit,
            slippage_bps=slippage_bps,
            swapper=self.owner,
        )

    def swap(self, quote: SwapQuote) -> Batch:
        """Swaps like a quote of `quote_swap` or `quote_partial_fill`."""
        ahead = self._tick_arrays_ahead(swap_for_y=quote.swap_for_y)
        most = quote.amount_in + quote.amount_left
        spent_x, spent_y = (most, 0) if quote.swap_for_y else (0, most)
        instruction = self._wallet.swap(quote, [array.data.tick_index for array in ahead])
        return Batch((instruction,), max_spent_x=spent_x, max_spent_y=spent_y)

    def setup_token_accounts(self) -> Batch:
        """Creates the owner's accounts for the pool's two tokens, where missing."""
        return Batch(
            tuple(
                create_idempotent_associated_token_account(
                    self.owner, self.owner, mint.address, mint.program
                )
                for mint in (self.mint_x, self.mint_y)
            )
        )

    def wrap_sol(self, lamports: int) -> Batch:
        """Moves SOL into the owner's token account for it, which the other methods pay from."""
        account = find_token_account(self.owner, WRAPPED_SOL_MINT, TOKEN_PROGRAM_ID)
        return Batch(
            (
                transfer(
                    TransferParams(from_pubkey=self.owner, to_pubkey=account, lamports=lamports)
                ),
                sync_native(SyncNativeParams(program_id=TOKEN_PROGRAM_ID, account=account)),
            )
        )

    def unwrap_sol(self) -> Batch:
        """Turns all wrapped SOL back into SOL. This closes the token account."""
        account = find_token_account(self.owner, WRAPPED_SOL_MINT, TOKEN_PROGRAM_ID)
        params = CloseAccountParams(
            program_id=TOKEN_PROGRAM_ID, account=account, dest=self.owner, owner=self.owner
        )
        return Batch((close_account(params),))

    @property
    def _decimals(self) -> tuple[int, int]:
        return self.mint_x.decimals, self.mint_y.decimals

    @property
    def _base_tick(self) -> int:
        """The highest usable tick that the price has reached."""
        return align_tick(self.pool.data.tick_current_id, self.pool.data.tick_spacing)

    @property
    def _wallet(self) -> Wallet:
        return Wallet(
            self.owner, self.pool, self.mint_x, self.mint_y, self._reward_mints, self._hooks
        )

    def _order_ticks(self, quotes: Iterable[Quote], *, is_ask: bool) -> list[tuple[int, int]]:
        """Returns the ticks of quotes in ascending order, each with what to sell there."""
        ticks: dict[int, int] = {}
        for quote in quotes:
            find_tick = tick_at_or_above if is_ask else tick_at_or_below
            tick_id = find_tick(quote.price, *self._decimals, self.pool.data.tick_spacing)
            amount = self.mint_x.to_atoms(quote.size)
            if not is_ask:
                amount = amount * sqrt_price_at_tick(tick_id) ** 2 >> 128
            if amount == 0:
                raise InvalidParameterError(f"size {quote.size} at {quote.price} is too small")
            ticks[tick_id] = ticks.get(tick_id, 0) + amount
        return sorted(ticks.items())

    def _open_order(
        self,
        ticks: Sequence[tuple[int, int]],
        is_ask: bool,
        max_drift: int | None,
        cancel_delegate: Pubkey | None,
    ) -> Batch:
        spacing, base = self.pool.data.tick_spacing, self._base_tick
        tick_ids = [tick_id for tick_id, _ in ticks]
        tick_arrays = tick_array_indexes(tick_ids, spacing)
        band = None
        if max_drift is not None:
            drift = max_drift * spacing
            band = RelativeTick(base - drift, base + drift)
            tick_arrays = sorted(
                {
                    index
                    for tick_id in tick_ids
                    for index in range(
                        tick_array_index(tick_id - drift, spacing),
                        tick_array_index(tick_id + drift, spacing) + 1,
                    )
                }
            )
            # The program counts them from the tick that the price is at then.
            tick_ids = [(tick_id - base) // spacing for tick_id in tick_ids]
        amounts = [amount for _, amount in ticks]
        mint = self.mint_x if is_ask else self.mint_y
        spent = mint.transfer_fee(self.clock.epoch).sent(sum(amounts))
        parameters = OpenLimitOrderParameters(
            is_ask_side=is_ask,
            max_amount=spent,
            relative_tick=band,
            ticks=list(map(TickLimitOrderAmount, tick_ids, amounts)),
        )
        nft = Keypair()
        wallet = self._wallet
        built = [*wallet.open_limit_order(nft.pubkey(), parameters, tick_arrays)]
        if cancel_delegate is not None:
            built += wallet.delegate_cancel(nft.pubkey(), cancel_delegate)
        spent_x, spent_y = (spent, 0) if is_ask else (0, spent)
        address = self._expect(find_limit_order_address(nft.pubkey()))
        return Batch(tuple(built), (nft,), (address,), (), spent_x, spent_y)

    def _deposits(self, ranges: Iterable[LiquidityRange]) -> dict[TickRange, Amounts]:
        deposits: dict[TickRange, Amounts] = {}
        for item in ranges:
            tick_range = self._tick_range(item)
            amounts = Amounts(item.amount_x, item.amount_y)
            deposits[tick_range] = deposits.get(tick_range, Amounts(0, 0)).plus(amounts)
        if not 0 < len(deposits) <= POSITION_MAX_RANGE:
            raise InvalidParameterError(f"a position cannot have {len(deposits)} ranges")
        return deposits

    def _tick_range(self, item: LiquidityRange) -> TickRange:
        spacing = self.pool.data.tick_spacing
        find_lower = tick_at_or_below if item.amount_y else tick_at_or_above
        find_upper = tick_at_or_above if item.amount_x else tick_at_or_below
        lower_id = find_lower(item.lower, *self._decimals, spacing)
        upper_id = find_upper(item.upper, *self._decimals, spacing)
        if lower_id == upper_id and item.lower < item.upper:
            # Both are between the same two ticks.
            lower_id, upper_id = (
                (lower_id, upper_id + spacing) if item.amount_x else (lower_id - spacing, upper_id)
            )
        return TickRange(lower_id, upper_id)

    def _deposit(
        self,
        nft_mint: Pubkey,
        layout: Sequence[TickRange],
        deposits: dict[TickRange, Amounts],
        layout_version: int,
        slippage_bps: int,
    ) -> Batch:
        """Deposits into ranges of a position that has those of `layout`."""
        fee_x = self.mint_x.transfer_fee(self.clock.epoch)
        fee_y = self.mint_y.transfer_fee(self.clock.epoch)
        price, needed = self.pool.price, Amounts(0, 0)
        ranges = {layout.index(item): item for item in deposits}
        liquidities = []
        for index in sorted(ranges):
            item = ranges[index]
            ids = item.tick_lower_id, item.tick_upper_id
            received_x = fee_x.received(deposits[item].x)
            received_y = fee_y.received(deposits[item].y)
            liquidity = liquidity_from_amounts(price, *ids, received_x, received_y)
            needed = needed.plus(deposit_amounts(price, *ids, liquidity))
            liquidities.append(liquidity)
        most = Amounts(
            max_with_slippage(fee_x.sent(needed.x), slippage_bps),
            max_with_slippage(fee_y.sent(needed.y), slippage_bps),
        )
        built = self._wallet.add_liquidity(nft_mint, ranges, liquidities, most, layout_version)
        return Batch(built, max_spent_x=most.x, max_spent_y=most.y)

    def _withdraw(
        self,
        position: Position,
        share_bps: int = MAX_BASIS_POINT,
        min_amounts: tuple[int, int] = (0, 0),
    ) -> list[Instruction]:
        """Returns nothing if there is no liquidity, which the program does not accept."""
        ranges = {
            index: item
            for index, item in enumerate(position.tick_ranges)
            if self._unlocked_liquidity(position, index)
        }
        if not ranges:
            return []
        return [self._wallet.remove_liquidity(position, ranges, share_bps, min_amounts)]

    def _unlocked_liquidity(self, position: Position, index: int) -> int:
        return position.unlocked_liquidity(index, self.pool.current_point(self.clock))

    def _swap_state(self, *, swap_for_y: bool) -> SwapState:
        fee_in, fee_out = (
            mint.transfer_fee(self.clock.epoch) for mint in (self.mint_x, self.mint_y)
        )
        if not swap_for_y:
            fee_in, fee_out = fee_out, fee_in
        return SwapState(
            pool=self.pool,
            swap_for_y=swap_for_y,
            bitmap_extension=self._extension,
            tick_arrays=self._tick_arrays_ahead(swap_for_y=swap_for_y),
            clock=self.clock,
            fee_in=fee_in,
            fee_out=fee_out,
        )

    def _tick_arrays_ahead(self, *, swap_for_y: bool) -> list[TickArray]:
        ahead = tick_arrays_ahead(self.pool, self._extension, swap_for_y=swap_for_y)
        return [
            self.tick_arrays[index] for index in ahead[: self.depth] if index in self.tick_arrays
        ]

    def _find_tick(self, tick_id: int) -> Tick | None:
        array = self.tick_arrays.get(tick_array_index(tick_id, self.pool.data.tick_spacing))
        return array.tick(tick_id) if array else None

    def _expect(self, address: Pubkey) -> Pubkey:
        """Follows an order or a position that a transaction is going to open."""
        self._owned[address] = self.slot + _SLOTS_TO_LAND
        self._followed.add(address)
        return address

    async def read_mints(self, rpc: AsyncClient) -> None:
        """Reads the mints, and the accounts that their transfer hooks need."""
        pool = self.pool.data
        rewards = [reward.mint for reward in self.pool.rewards]
        addresses = {pool.token_x_mint, pool.token_y_mint, *rewards} - {Pubkey.default()}
        mints = {
            account.address: Mint.decode(account.address, account.owner, account.data)
            for account in await read_accounts(rpc, addresses, self.commitment)
        }
        self.mint_x, self.mint_y = mints[pool.token_x_mint], mints[pool.token_y_mint]
        self._reward_mints = tuple(mints.get(mint) for mint in rewards)

        async def read(addresses: Collection[Pubkey]) -> list[bytes | None]:
            return [
                account.data for account in await read_accounts(rpc, addresses, self.commitment)
            ]

        self._hooks = await self._wallet.resolve_hooks(read)

    def _take(self, address: Pubkey, data: bytes, slot: int) -> None:
        if address not in self._followed or slot < self._slots.get(address, 0):
            return
        self._slots[address] = slot
        self.slot = max(self.slot, slot)
        if address == self.address:
            if not data:
                raise AccountNotFoundError(f"pool {address} was not found")
            self.pool = Pool.decode(address, data)
        elif address == CLOCK:
            self.clock = Clock.from_bytes(data)
        elif address == POOL_AUTHORITY:
            self._disabled_actions = CircuitBreaker.decode(data).disabled_actions if data else 0
        elif address == self._extension_address:
            self._extension = TickArrayBitmapExtension.decode(data) if data else None
        elif address == self._token_account_x:
            self.balances = self.balances._replace(x=token_amount(data) if data else 0)
        elif address == self._token_account_y:
            self.balances = self.balances._replace(y=token_amount(data) if data else 0)
        elif address in self._owned:
            self._take_owned(address, data, slot)
        elif data:
            array = TickArray.decode(self.pool, address, data)
            self.tick_arrays[array.data.tick_index] = array

    def _take_owned(self, address: Pubkey, data: bytes, slot: int) -> None:
        # The discriminator and the pool come first in both kinds of account.
        kind, pool = data[:8], data[8:40]
        if kind == types.LimitOrder.DISCRIMINATOR and pool == bytes(self.address):
            self.orders[address] = LimitOrder.decode(address, data)
        elif kind == types.PositionArray.DISCRIMINATOR and pool == bytes(self.address):
            self.positions[address] = Position.decode(self.pool, address, data)
        elif address in self.orders or address in self.positions or slot >= self._owned[address]:
            self.orders.pop(address, None)
            self.positions.pop(address, None)
            del self._owned[address]

    def _follow(self) -> None:
        """Works out which accounts to follow, and forgets what it has of the others."""
        pool = self.pool.data
        indexes: set[int] = set()
        for swap_for_y in (True, False):
            # The pool can arrive before the bitmap extension that it was given.
            with suppress(InvalidParameterError):
                ahead = tick_arrays_ahead(self.pool, self._extension, swap_for_y=swap_for_y)
                indexes.update(ahead[: self.depth])
        tick_ids = [tick.tick_id for order in self.orders.values() for tick in order.ticks]
        for position in self.positions.values():
            for item in position.ranges:
                tick_ids += item.lower_id, item.upper_id
        indexes.update(tick_array_indexes(tick_ids, pool.tick_spacing))
        self.tick_arrays = {i: array for i, array in self.tick_arrays.items() if i in indexes}
        self._owned = {
            address: last
            for address, last in self._owned.items()
            if last >= self.slot
            or address not in self._slots
            or address in self.orders
            or address in self.positions
        }
        self._token_account_x = find_token_account(
            self.owner, pool.token_x_mint, token_program(pool.token_x_flag)
        )
        self._token_account_y = find_token_account(
            self.owner, pool.token_y_mint, token_program(pool.token_y_flag)
        )
        self._followed = {
            *(self.address, CLOCK, POOL_AUTHORITY, self._extension_address),
            *(self._token_account_x, self._token_account_y),
            *(find_tick_array_address(self.address, index) for index in indexes),
            *self._owned,
        }
        self._slots = {
            address: slot for address, slot in self._slots.items() if address in self._followed
        }
