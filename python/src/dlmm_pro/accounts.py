"""The program's accounts, decoded with the items that follow their fields."""

import struct
from dataclasses import dataclass
from enum import IntEnum, IntFlag
from functools import cached_property
from typing import Any, NamedTuple, Self

from solders.clock import Clock
from solders.pubkey import Pubkey

from ._codec import Reader
from .curve import PoolPrice
from .errors import DecodeError, InvalidParameterError
from .idl import types
from .idl.constants import MAX_BASIS_POINT, NUM_REWARDS
from .idl.types import PoolActivationInfoParameters, PoolActivationParameters

_TICK = struct.Struct("<16s16s16s16s16sQi3x?8Q")
_TICK_REWARDS_SIZE = NUM_REWARDS * 16
_RANGE = struct.Struct("<16s16s16s16s16s16sQQii8x")
_RANGE_REWARDS_SIZE = NUM_REWARDS * 32
_ORDER_TICK = struct.Struct("<QQi?3x")


class PoolExtension(IntFlag):
    LIQUIDITY_MINING = 1
    """The pool can pay rewards to its positions."""
    ACTIVATION_ACCESS = 2
    """Swaps and liquidity are restricted until the pool is activated."""


class PoolStatus(IntFlag):
    """What is disabled in a pool."""

    SWAP_DISABLED = 1
    ADD_LIQUIDITY_DISABLED = 2


class PoolType(IntEnum):
    STATIC = 0
    DYNAMIC = 1
    LAUNCH_POOL = 2


class ActivationType(IntEnum):
    """The unit of a pool's activation point and fee schedule."""

    SLOT = 0
    TIMESTAMP = 1


class ActivationMode(IntEnum):
    OPEN = 0
    BONDING_CURVE = 1
    """Liquidity is for the whitelist until the price reaches a target."""
    TIME_BASED = 2
    """Swaps, deposits and withdrawals open at a point each."""


class CollectFeeMode(IntEnum):
    """The token that a pool collects its fees in."""

    OUTPUT_TOKEN = 0
    ONLY_Y = 1


class ActionGroup(IntEnum):
    """Instructions that the circuit breaker can disable together."""

    SWAP = 0
    ADD_LIQUIDITY = 1
    """Includes opening and expanding a position."""
    REMOVE_LIQUIDITY = 2
    OPEN_LIMIT_ORDER = 3
    CLOSE_LIMIT_ORDER = 4
    """Includes canceling a limit order."""
    CLAIM_FEE = 5
    CLAIM_REWARD = 6
    POSITION_MANAGEMENT = 7
    """Closing and locking a position, removing its ranges, and all delegates."""
    REWARD_MANAGEMENT = 8
    CREATE_POOL = 9
    MAINTENANCE = 10


@dataclass(frozen=True, slots=True)
class PoolReward:
    """A reward of a pool. Its mint is the default key if it is not set up."""

    mint: Pubkey
    vault: Pubkey
    authority: Pubkey
    emission_per_second: int
    """Q64.64."""
    open_time: int
    end_time: int
    token_flag: int

    @classmethod
    def read(cls, reader: Reader) -> Self:
        mint, vault, authority = reader.pubkey(), reader.pubkey(), reader.pubkey()
        emission, open_time, end_time = reader.u128(), reader.u64(), reader.u64()
        reader.take(32)
        token_flag = reader.u8()
        reader.take(15)
        return cls(mint, vault, authority, emission, open_time, end_time, token_flag)


@dataclass(frozen=True, slots=True)
class Pool:
    address: Pubkey
    data: types.Pool
    rewards: tuple[PoolReward, ...]
    """Empty for a pool without `PoolExtension.LIQUIDITY_MINING`."""
    activation: PoolActivationParameters | None
    """None for a pool without `PoolExtension.ACTIVATION_ACCESS`."""

    @classmethod
    def decode(cls, address: Pubkey, data: bytes) -> Self:
        pool, rest = types.Pool.split(data)
        reader = Reader(rest)
        rewards: tuple[PoolReward, ...] = ()
        activation = None
        if pool.extensions & PoolExtension.LIQUIDITY_MINING:
            rewards = reader.array(lambda: PoolReward.read(reader), NUM_REWARDS)
        if pool.extensions & PoolExtension.ACTIVATION_ACCESS:
            activation = PoolActivationParameters.read(reader)
        return cls(address, pool, rewards, activation)

    @property
    def price(self) -> PoolPrice:
        return PoolPrice(self.data.sqrt_price, self.data.tick_current_id)

    def current_point(self, clock: Clock) -> int:
        """Returns the slot or the time, whichever the pool goes by."""
        if self.data.activation_type == ActivationType.SLOT:
            return clock.slot
        if self.data.activation_type == ActivationType.TIMESTAMP:
            return clock.unix_timestamp
        raise InvalidParameterError(f"activation type {self.data.activation_type}")

    def can_swap(self, clock: Clock, wallet: Pubkey | None = None) -> bool:
        """Tells if the pool takes swaps, which a whitelisted wallet can do earlier."""
        point = self.current_point(clock)
        if self.data.pool_status & PoolStatus.SWAP_DISABLED:
            return False
        if self.activation is None or _is_wallet(self.activation.whitelisted_swap, wallet):
            return True
        return all(
            activation.activation_mode == ActivationMode.BONDING_CURVE
            or _is_active(activation, 0, point)
            for activation in self.activation.activations
        )

    def can_add_liquidity(self, clock: Clock, wallet: Pubkey | None = None) -> bool:
        """Tells if the pool takes deposits and limit orders."""
        point = self.current_point(clock)
        if self.data.pool_status & PoolStatus.ADD_LIQUIDITY_DISABLED:
            return False
        if self.activation is None or _is_wallet(self.activation.whitelisted_add_liquidity, wallet):
            return True
        return all(_is_active(activation, 1, point) for activation in self.activation.activations)

    def can_remove_liquidity(self, clock: Clock, wallet: Pubkey | None = None) -> bool:
        """Tells if the pool pays out liquidity and limit orders."""
        point = self.current_point(clock)
        if self.activation is None or _is_wallet(
            self.activation.whitelisted_remove_liquidity, wallet
        ):
            return True
        return all(_is_active(activation, 2, point) for activation in self.activation.activations)


def _is_wallet(whitelisted: Pubkey, wallet: Pubkey | None) -> bool:
    return wallet is not None and wallet != Pubkey.default() and wallet == whitelisted


def _is_active(activation: PoolActivationInfoParameters, action: int, point: int) -> bool:
    """Reads the activation of an action: 0 to swap, 1 to add and 2 to remove liquidity."""
    data = activation.data
    if activation.activation_mode == ActivationMode.OPEN:
        return True
    if activation.activation_mode == ActivationMode.BONDING_CURVE:
        return data[0] == 1
    if activation.activation_mode == ActivationMode.TIME_BASED:
        return point >= int.from_bytes(data[5 * action : 5 * action + 5], "little")
    return False


class Tick(NamedTuple):
    """A tick that liquidity or limit orders can start from."""

    sqrt_price: int
    liquidity_net: int
    liquidity_gross: int
    fee_growth_outside_x: int
    fee_growth_outside_y: int
    ref_count: int
    tick_id: int
    limit_order_is_ask: bool
    open_order_amount: int
    total_processing_order_amount: int
    processed_order_remaining_amount: int
    order_age: int
    fulfilled_order_amount_x: int
    fulfilled_order_amount_y: int
    limit_order_fee_ask_side: int
    limit_order_fee_bid_side: int


@dataclass(frozen=True)
class TickArray:
    address: Pubkey
    data: types.TickArray
    _items: bytes
    _has_rewards: bool

    @classmethod
    def decode(cls, pool: Pool, address: Pubkey, data: bytes) -> Self:
        return cls(address, *types.TickArray.split(data), _has_rewards(pool))

    @cached_property
    def ticks(self) -> tuple[Tick, ...]:
        """In ascending order."""
        return tuple(
            Tick(
                _u128(sqrt_price),
                int.from_bytes(liquidity_net, "little", signed=True),
                _u128(liquidity_gross),
                _u128(growth_x),
                _u128(growth_y),
                *rest,
            )
            for sqrt_price, liquidity_net, liquidity_gross, growth_x, growth_y, *rest in _items(
                _TICK, self._items, _TICK_REWARDS_SIZE if self._has_rewards else 0
            )
        )

    def tick(self, tick_id: int) -> Tick | None:
        return next((tick for tick in self.ticks if tick.tick_id == tick_id), None)


@dataclass(frozen=True, slots=True)
class PositionRange:
    """The liquidity of a position in one range."""

    unlocked_liquidity: int
    permanent_locked_liquidity: int
    vesting_liquidity: int
    released_vesting_liquidity: int
    fee_growth_checkpoint_x: int
    fee_growth_checkpoint_y: int
    pending_fee_x: int
    """What was earned up to the last refresh, without what came since."""
    pending_fee_y: int
    lower_id: int
    upper_id: int

    @property
    def liquidity(self) -> int:
        return self.unlocked_liquidity + self.locked_liquidity

    @property
    def locked_liquidity(self) -> int:
        return self.vesting_liquidity + self.permanent_locked_liquidity


@dataclass(frozen=True, slots=True)
class Position:
    address: Pubkey
    data: types.PositionArray
    ranges: tuple[PositionRange, ...]

    @property
    def tick_ranges(self) -> tuple[types.TickRange, ...]:
        return tuple(types.TickRange(item.lower_id, item.upper_id) for item in self.ranges)

    def unlocked_liquidity(self, index: int, point: int) -> int:
        """Returns what a withdrawal can take from a range at a point of `Pool.current_point`.

        The program releases what has vested by then first.
        """
        item, vesting = self.ranges[index], self.data.vesting
        if not vesting.initialize or point < vesting.cliff_point:
            return item.unlocked_liquidity
        released_bps = vesting.cliff_unlock_bps
        if vesting.period_frequency and vesting.bps_per_period:
            periods = (point - vesting.cliff_point) // vesting.period_frequency
            released_bps += periods * vesting.bps_per_period
            if periods >= vesting.number_of_period:
                released_bps = MAX_BASIS_POINT
        total = item.vesting_liquidity + item.released_vesting_liquidity
        released = total * released_bps // MAX_BASIS_POINT
        return item.unlocked_liquidity + released - item.released_vesting_liquidity

    @classmethod
    def decode(cls, pool: Pool, address: Pubkey, data: bytes) -> Self:
        position, rest = types.PositionArray.split(data)
        rewards_size = _RANGE_REWARDS_SIZE if _has_rewards(pool) else 0
        ranges = tuple(
            PositionRange(*map(_u128, item[:6]), *item[6:])
            for item in _items(_RANGE, rest, rewards_size)
        )
        return cls(address, position, ranges)


class LimitOrderTick(NamedTuple):
    """The part of a limit order at one tick."""

    amount: int
    age: int
    tick_id: int
    is_ask: bool
    """False once the order is canceled at the tick."""

    @property
    def is_canceled(self) -> bool:
        return self.amount == 0 and self.age == 0


@dataclass(frozen=True, slots=True)
class LimitOrder:
    address: Pubkey
    data: types.LimitOrder
    ticks: tuple[LimitOrderTick, ...]

    @classmethod
    def decode(cls, address: Pubkey, data: bytes) -> Self:
        order, rest = types.LimitOrder.split(data)
        return cls(address, order, tuple(map(LimitOrderTick._make, _items(_ORDER_TICK, rest, 0))))

    @property
    def is_ask(self) -> bool:
        """The side of the order. It is False once the order is canceled at all ticks."""
        return any(tick.is_ask for tick in self.ticks)

    @property
    def open_ticks(self) -> tuple[LimitOrderTick, ...]:
        """The ticks at which the order is not canceled."""
        return tuple(tick for tick in self.ticks if not tick.is_canceled)


def _has_rewards(pool: Pool) -> bool:
    return bool(pool.data.extensions & PoolExtension.LIQUIDITY_MINING)


def _items(layout: struct.Struct, data: bytes, rewards_size: int) -> list[tuple[Any, ...]]:
    """Splits the items at the end of an account, which have rewards after their fields."""
    size = layout.size + rewards_size
    if len(data) % size:
        raise DecodeError(f"{len(data)} bytes do not split into items of {size}")
    return [layout.unpack_from(data, offset) for offset in range(0, len(data), size)]


def _u128(data: bytes) -> int:
    return int.from_bytes(data, "little")
