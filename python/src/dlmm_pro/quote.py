"""Exact quotes of swaps, computed like the program does it."""

from collections.abc import Sequence
from dataclasses import dataclass, field

from solders.clock import Clock
from solders.pubkey import Pubkey

from ._math import Q64, Q128, U64_MAX, U128_MAX, div_up, u64
from .accounts import CollectFeeMode, Pool, PoolType, Tick, TickArray
from .bitmap import tick_arrays_ahead
from .curve import amount_x_between, amount_y_between
from .errors import (
    InsufficientLiquidityError,
    InvalidParameterError,
    MathOverflowError,
    NothingFilledError,
    SwapDisabledError,
)
from .fees import trading_fee_numerator
from .idl.constants import (
    FEE_DENOMINATOR,
    LIMIT_ORDER_PROTOCOL_FEE_BPS,
    MAX_BASIS_POINT,
    MM_LAUNCH_POOL_PROTOCOL_FEE_BPS,
    MM_PROTOCOL_FEE_BPS,
)
from .idl.types import TickArrayBitmapExtension
from .mint import NO_TRANSFER_FEE, TransferFee
from .tick import (
    MAX_TICK_ID,
    MIN_TICK_ID,
    sqrt_price_at_tick,
    tick_array_index,
    tick_at_sqrt_price,
)


@dataclass(frozen=True, slots=True)
class SwapState:
    """What the quote of a swap is computed from."""

    pool: Pool
    swap_for_y: bool
    bitmap_extension: TickArrayBitmapExtension | None
    tick_arrays: Sequence[TickArray]
    """In the order the swap crosses them."""
    clock: Clock
    fee_in: TransferFee = NO_TRANSFER_FEE
    fee_out: TransferFee = NO_TRANSFER_FEE


@dataclass(frozen=True, slots=True)
class SwapQuote:
    """The result of a swap, in the smallest units of its tokens."""

    swap_for_y: bool
    amount_in: int
    """What the wallet pays, before the transfer fee."""
    amount_out: int
    """What the wallet receives, after the transfer fee."""
    min_amount_out: int
    """`amount_out` less the slippage."""
    amount_left: int
    """The input that stays in the wallet."""
    transfer_fee_in: int
    transfer_fee_out: int
    liquidity_fee: int
    limit_order_fee: int
    protocol_fee: int
    partner_fee: int
    fees_in_token_x: bool
    sqrt_price: int
    """The sqrt price, tick and liquidity are those of the pool after the swap."""
    tick_id: int
    liquidity: int
    tick_arrays: tuple[int, ...]
    """The tick arrays that the swap crossed."""
    is_partial_fill: bool
    tick_id_limit: int | None


def quote_exact_in(
    state: SwapState,
    amount_in: int,
    *,
    slippage_bps: int = 0,
    swapper: Pubkey | None = None,
) -> SwapQuote:
    """Quotes a swap of all of an amount, which fails on chain if it cannot use all of it."""
    _check_swap(state, amount_in, slippage_bps, swapper)
    walk = _walk(state, amount_in, None)
    if walk.amount_left:
        raise InsufficientLiquidityError(f"{walk.amount_left} of the input is left over")
    return walk.quote(state, amount_in, 0, slippage_bps)


def quote_partial_fill(
    state: SwapState,
    amount_in: int,
    *,
    tick_id_limit: int | None = None,
    slippage_bps: int = 0,
    swapper: Pubkey | None = None,
) -> SwapQuote:
    """Quotes a swap that fills what it can and leaves the rest in the wallet.

    The price does not move past `tick_id_limit`, which can be any tick. With a limit, a quote
    can use no input and still move the price.
    """
    if tick_id_limit is not None and not MIN_TICK_ID <= tick_id_limit <= MAX_TICK_ID:
        raise InvalidParameterError(f"tick id limit {tick_id_limit}")
    _check_swap(state, amount_in, slippage_bps, swapper)
    pool = state.pool.data
    if tick_id_limit is not None and not _is_ahead(
        tick_id_limit, pool.tick_current_id, swap_for_y=state.swap_for_y
    ):
        return _Walk.start(state, 0).quote(
            state, 0, amount_in, 0, is_partial_fill=True, tick_id_limit=tick_id_limit
        )
    walk = _walk(state, amount_in, tick_id_limit)
    used = walk.amount_in - walk.amount_left
    if tick_id_limit is None and used == 0:
        raise NothingFilledError("the swap would use none of its input")
    paid = state.fee_in.sent(used) if walk.amount_left else amount_in
    return walk.quote(
        state,
        paid,
        u64(amount_in - paid),
        slippage_bps,
        is_partial_fill=True,
        tick_id_limit=tick_id_limit,
    )


def min_with_slippage(amount: int, slippage_bps: int) -> int:
    """Returns the least to accept for something quoted at an amount."""
    _check_slippage(slippage_bps)
    return amount * (MAX_BASIS_POINT - slippage_bps) // MAX_BASIS_POINT


def max_with_slippage(amount: int, slippage_bps: int) -> int:
    """Returns the most to pay for something quoted at an amount."""
    _check_slippage(slippage_bps)
    return u64(amount * (MAX_BASIS_POINT + slippage_bps) // MAX_BASIS_POINT)


def _check_slippage(bps: int) -> None:
    if not 0 <= bps <= MAX_BASIS_POINT:
        raise InvalidParameterError(f"slippage of {bps} bps")


def _check_swap(
    state: SwapState, amount_in: int, slippage_bps: int, swapper: Pubkey | None
) -> None:
    _check_slippage(slippage_bps)
    if not 0 < amount_in <= U64_MAX:
        raise InvalidParameterError(f"amount in of {amount_in}")
    if not state.pool.can_swap(state.clock, swapper):
        raise SwapDisabledError(f"pool {state.pool.address}")
    if state.pool.data.collect_fee_mode > CollectFeeMode.ONLY_Y:
        raise InvalidParameterError(f"collect fee mode {state.pool.data.collect_fee_mode}")


def _is_ahead(tick_id: int, current_tick_id: int, *, swap_for_y: bool) -> bool:
    """Tells if a swap still has to cross a tick."""
    return tick_id <= current_tick_id if swap_for_y else tick_id > current_tick_id


def _is_past(index: int, limit: int, *, swap_for_y: bool) -> bool:
    return index < limit if swap_for_y else index > limit


def _walk(state: SwapState, amount_in: int, tick_id_limit: int | None) -> "_Walk":
    """Moves the price until the input, the tick arrays or the way to the limit end."""
    pool, swap_for_y = state.pool.data, state.swap_for_y
    walk = _Walk.start(state, amount_in)
    if walk.amount_in == 0:
        raise InvalidParameterError(f"nothing of amount in {amount_in} arrives")
    # One more than the state has, to know if something is behind them.
    ahead = tick_arrays_ahead(state.pool, state.bitmap_extension, swap_for_y=swap_for_y)
    ahead = ahead[: len(state.tick_arrays) + 1]
    # Without liquidity ahead, only a move to the tick id limit is left.
    if not ahead and tick_id_limit is None:
        raise InsufficientLiquidityError("there is none in the direction of the swap")
    loaded = {array.data.tick_index: array for array in state.tick_arrays}
    arrays = []
    for index in ahead:
        if index not in loaded:
            break
        arrays.append(loaded[index])
    fee_numerator = trading_fee_numerator(state.pool, state.clock)
    walk.cross(arrays, tick_id_limit, fee_numerator)
    if (
        tick_id_limit is None
        or walk.amount_left == 0
        or not _is_ahead(tick_id_limit, walk.tick_id, swap_for_y=swap_for_y)
    ):
        return walk
    # The rest of the way to the limit holds nothing if the next tick array is past it. The
    # bitmap does not tell where in a tick array the ticks are.
    limit_index = tick_array_index(tick_id_limit, pool.tick_spacing)
    if len(arrays) == len(ahead) or _is_past(
        ahead[len(arrays)], limit_index, swap_for_y=swap_for_y
    ):
        walk.move_to(tick_id_limit, fee_numerator)
    return walk


@dataclass(slots=True)
class _Walk:
    """A swap on its way through the ticks of a pool."""

    swap_for_y: bool
    fees_on_input: bool
    protocol_fee_bps: int
    """The protocol's share of the fee on a fill from positions."""
    sqrt_price: int
    tick_id: int
    liquidity: int
    amount_in: int
    """What arrived in the pool, of which `amount_left` is not used yet."""
    amount_left: int
    amount_out: int = 0
    liquidity_fee: int = 0
    order_fee: int = 0
    protocol_fee: int = 0
    tick_arrays: list[int] = field(default_factory=list)

    @classmethod
    def start(cls, state: SwapState, amount_in: int) -> "_Walk":
        pool = state.pool.data
        is_launch_pool = pool.pool_type == PoolType.LAUNCH_POOL
        received = state.fee_in.received(amount_in)
        return cls(
            swap_for_y=state.swap_for_y,
            fees_on_input=not state.swap_for_y and pool.collect_fee_mode == CollectFeeMode.ONLY_Y,
            protocol_fee_bps=MM_LAUNCH_POOL_PROTOCOL_FEE_BPS
            if is_launch_pool
            else MM_PROTOCOL_FEE_BPS,
            sqrt_price=pool.sqrt_price,
            tick_id=pool.tick_current_id,
            liquidity=pool.liquidity,
            amount_in=received,
            amount_left=received,
        )

    def cross(
        self, arrays: Sequence[TickArray], tick_id_limit: int | None, fee_numerator: int
    ) -> None:
        """Fills at the ticks that are ahead of the current one."""
        start = self.tick_id
        for array in arrays:
            self.tick_arrays.append(array.data.tick_index)
            for tick in reversed(array.ticks) if self.swap_for_y else array.ticks:
                if not _is_ahead(tick.tick_id, start, swap_for_y=self.swap_for_y):
                    continue
                if tick_id_limit is not None and _is_past(
                    tick.tick_id, tick_id_limit, swap_for_y=self.swap_for_y
                ):
                    return
                orders = tick.open_order_amount + tick.processed_order_remaining_amount
                if tick.liquidity_gross == 0 and orders == 0:
                    continue
                self.fill(tick, tick.sqrt_price, fee_numerator)
                if self.amount_left == 0:
                    return

    def move_to(self, tick_id: int, fee_numerator: int) -> None:
        """Takes the price to a tick that holds nothing."""
        sqrt_price = sqrt_price_at_tick(tick_id)
        # Nothing is filled on the way, so it is free. A fee on the input that rounds up to all
        # that is left would otherwise be charged for nothing.
        if self.liquidity == 0 or self.sqrt_price == sqrt_price:
            fee_numerator = 0
        self.fill(_empty_tick(tick_id), sqrt_price, fee_numerator)

    def fill(self, tick: Tick, target: int, fee_numerator: int) -> None:
        """Swaps through the liquidity up to a tick, and then through its limit orders.

        The price stays where the input ran out.
        """
        fee, available = 0, self.amount_left
        if self.fees_on_input:
            fee = div_up(available * fee_numerator, FEE_DENOMINATOR)
            available = u64(available - fee)
        liquidity_in, liquidity_out, sqrt_price = self._fill_liquidity(target, available)
        order_in, order_out = self._fill_orders(tick, target, available - liquidity_in)
        filled_in, filled_out = liquidity_in + order_in, u64(liquidity_out + order_out)
        used, out = self.amount_left, filled_out
        if filled_in < available:
            used = filled_in
            if self.fees_on_input:
                used = div_up(filled_in * FEE_DENOMINATOR, FEE_DENOMINATOR - fee_numerator)
                fee = used - filled_in
        from_liquidity, total = liquidity_in, filled_in
        if not self.fees_on_input:
            from_liquidity, total = liquidity_out, filled_out
            fee = div_up(filled_out * fee_numerator, FEE_DENOMINATOR)
            out = filled_out - fee
        self.amount_left = u64(self.amount_left - used)
        self.amount_out = u64(self.amount_out + out)
        self._split_fee(fee, from_liquidity, total, has_order_output=order_out > 0)
        self._move(tick, target, sqrt_price, order_out)

    def _fill_liquidity(self, target: int, amount_in: int) -> tuple[int, int, int]:
        """Returns the input it used, the output and the sqrt price it reached."""
        if self.liquidity == 0 or target == self.sqrt_price:
            return 0, 0, target
        in_between, out_between = amount_y_between, amount_x_between
        if self.swap_for_y:
            in_between, out_between = out_between, in_between
        lower, upper = sorted((self.sqrt_price, target))
        if lower == 0 or (target < self.sqrt_price) != self.swap_for_y:
            raise MathOverflowError("the price and the ticks do not match")
        used = in_between(lower, upper, self.liquidity, round_up=True)
        reached = target
        if used > amount_in:
            used, reached = amount_in, self._sqrt_price_after(amount_in)
        lower, upper = sorted((self.sqrt_price, reached))
        return used, u64(out_between(lower, upper, self.liquidity, round_up=False)), reached

    def _sqrt_price_after(self, amount_in: int) -> int:
        """Returns the sqrt price after an input moved it against the liquidity."""
        if self.swap_for_y:
            shifted = self.liquidity << 64
            return div_up(shifted * self.sqrt_price, amount_in * self.sqrt_price + shifted)
        return min(self.sqrt_price + amount_in * Q64 // self.liquidity, U128_MAX)

    def _fill_orders(self, tick: Tick, sqrt_price: int, amount_in: int) -> tuple[int, int]:
        """Swaps against the limit orders of a tick that are on the other side of the swap."""
        used = out = 0
        if amount_in == 0 or self.swap_for_y == tick.limit_order_is_ask:
            return used, out
        price = sqrt_price * sqrt_price
        # Orders that are already being filled go first.
        for amount in (tick.processed_order_remaining_amount, tick.open_order_amount):
            if amount == 0:
                continue
            if price == 0:
                raise MathOverflowError("a tick without a price")
            left = amount_in - used
            whole = (
                div_up(amount * Q128, price) if self.swap_for_y else div_up(amount * price, Q128)
            )
            if whole <= left:
                used, out = used + whole, out + amount
            else:
                used = amount_in
                out += left * price >> 128 if self.swap_for_y else left * Q128 // price
        return used, u64(out)

    def _split_fee(
        self, fee: int, from_liquidity: int, total: int, *, has_order_output: bool
    ) -> None:
        # A fee that takes the whole input leaves nothing to share it by.
        if total == 0:
            self.protocol_fee += fee
            return
        liquidity_fee = div_up(fee * from_liquidity, total)
        order_fee = fee - liquidity_fee
        protocol = _share(liquidity_fee, self.protocol_fee_bps)
        # Orders that filled for no output pay no maker.
        order_protocol = (
            _share(order_fee, LIMIT_ORDER_PROTOCOL_FEE_BPS) if has_order_output else order_fee
        )
        self.liquidity_fee += liquidity_fee - protocol
        self.order_fee += order_fee - order_protocol
        self.protocol_fee += protocol + order_protocol

    def _move(self, tick: Tick, target: int, sqrt_price: int, order_out: int) -> None:
        """Sets the price, tick and liquidity after a fill towards a tick."""
        if sqrt_price != target:
            # A price that did not move keeps its tick: it does not tell from which side the
            # tick was reached.
            if sqrt_price != self.sqrt_price:
                self.sqrt_price = sqrt_price
                tick_id = tick_at_sqrt_price(sqrt_price)
                self.tick_id = (
                    max(tick_id, tick.tick_id)
                    if self.swap_for_y
                    else min(tick_id, tick.tick_id - 1)
                )
            return
        self.sqrt_price = target
        orders = tick.open_order_amount + tick.processed_order_remaining_amount
        # Stop on the tick without crossing it, so that the next swap this way still fills its
        # limit orders.
        if self.amount_left == 0 and orders > order_out:
            self.tick_id = tick.tick_id if self.swap_for_y else tick.tick_id - 1
            return
        self.tick_id = tick.tick_id - 1 if self.swap_for_y else tick.tick_id
        self.liquidity += -tick.liquidity_net if self.swap_for_y else tick.liquidity_net
        if not 0 <= self.liquidity <= U128_MAX:
            raise MathOverflowError(f"liquidity at tick {tick.tick_id}")

    def quote(
        self,
        state: SwapState,
        paid: int,
        amount_left: int,
        slippage_bps: int,
        *,
        is_partial_fill: bool = False,
        tick_id_limit: int | None = None,
    ) -> SwapQuote:
        pool = state.pool.data
        protocol, partner = self._split_protocol_fee(state.pool)
        received = state.fee_out.received(self.amount_out)
        return SwapQuote(
            swap_for_y=self.swap_for_y,
            amount_in=paid,
            amount_out=received,
            min_amount_out=min_with_slippage(received, slippage_bps),
            amount_left=amount_left,
            transfer_fee_in=paid - (self.amount_in - self.amount_left),
            transfer_fee_out=self.amount_out - received,
            liquidity_fee=self.liquidity_fee,
            limit_order_fee=self.order_fee,
            protocol_fee=protocol,
            partner_fee=partner,
            fees_in_token_x=not self.swap_for_y
            and pool.collect_fee_mode == CollectFeeMode.OUTPUT_TOKEN,
            sqrt_price=self.sqrt_price,
            tick_id=self.tick_id,
            liquidity=self.liquidity,
            tick_arrays=tuple(self.tick_arrays),
            is_partial_fill=is_partial_fill,
            tick_id_limit=tick_id_limit,
        )

    def _split_protocol_fee(self, pool: Pool) -> tuple[int, int]:
        """Takes the partner's share out of the protocol fee."""
        protocol = u64(self.protocol_fee)
        partner = 0
        if pool.data.pool_partner.partner != Pubkey.default():
            partner = _share(protocol, pool.data.partner_fee_bps)
            protocol -= partner
        return protocol, partner


def _share(amount: int, bps: int) -> int:
    return amount * bps // MAX_BASIS_POINT


def _empty_tick(tick_id: int) -> Tick:
    return Tick(0, 0, 0, 0, 0, 0, tick_id, False, 0, 0, 0, 0, 0, 0, 0, 0)
