"""Limit orders: what to quote and what has filled."""

from dataclasses import dataclass
from decimal import Decimal

from ._math import Q128, div_up, u64
from .accounts import CollectFeeMode, LimitOrderTick, Pool, Tick
from .curve import Amounts


@dataclass(frozen=True, slots=True)
class Quote:
    """A price of a limit order and how much to trade there."""

    price: Decimal
    """Whole tokens Y for a whole token X."""
    size: Decimal
    """Whole tokens X, to sell for an ask and to buy for a bid. A transfer fee of the token that the
    order sells comes on top."""


@dataclass(frozen=True, slots=True)
class Fill:
    """How far a limit order is filled at one tick, in the smallest units of the tokens."""

    tick_id: int
    is_ask: bool
    amount: int
    """What the order offered: token X for an ask and token Y for a bid."""
    filled: int
    """What was sold of it."""
    received: int
    """What the filled part was sold for, in the other token."""
    fees: Amounts
    """The maker's share of the trading fee, which a cancel pays out too."""

    @property
    def unfilled(self) -> int:
        return self.amount - self.filled

    @property
    def payout(self) -> Amounts:
        """What a cancel pays out, before transfer fees."""
        if self.is_ask:
            return self.fees.plus(Amounts(self.unfilled, self.received))
        return self.fees.plus(Amounts(self.received, self.unfilled))


def order_fill(pool: Pool, order: LimitOrderTick, tick: Tick | None) -> Fill:
    """Returns how far an order is filled at a tick, by the rules that a cancel goes by.

    A tick fills its orders in groups. All orders that wait when a swap reaches the tick become
    one group, which the tick's `order_age` counts, and share what the swaps take of it.

    The tick has to be from the slot of the order or a later one, because the program counts from 0
    again once the last order of a tick is canceled. Without a tick nothing counts as filled.
    """
    if tick is None or order.age >= tick.order_age:
        return Fill(order.tick_id, order.is_ask, order.amount, 0, 0, Amounts(0, 0))
    filled = order.amount
    if order.age + 1 == tick.order_age:
        filled -= _share(
            order.amount,
            tick.processed_order_remaining_amount,
            tick.total_processing_order_amount,
            round_up=True,
        )
    price = tick.sqrt_price**2
    if order.is_ask:
        received = filled * price // Q128
        fee = _share(tick.limit_order_fee_ask_side, filled, tick.fulfilled_order_amount_x)
    else:
        received = filled * Q128 // price
        fee = _share(tick.limit_order_fee_bid_side, filled, tick.fulfilled_order_amount_y)
    in_token_x = order.is_ask and pool.data.collect_fee_mode == CollectFeeMode.OUTPUT_TOKEN
    fees = Amounts(fee, 0) if in_token_x else Amounts(0, fee)
    return Fill(order.tick_id, order.is_ask, order.amount, filled, u64(received), fees)


def _share(amount: int, part: int, total: int, *, round_up: bool = False) -> int:
    if total == 0:
        return 0
    return div_up(amount * part, total) if round_up else amount * part // total
