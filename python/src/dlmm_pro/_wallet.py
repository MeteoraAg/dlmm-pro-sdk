"""The program's instructions with the accounts of one owner in one pool."""

import asyncio
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import NamedTuple, TypedDict

from solders.instruction import AccountMeta, Instruction
from solders.pubkey import Pubkey
from spl.token.instructions import approve, create_idempotent_associated_token_account
from spl.token.models import ApproveParams

from .accounts import LimitOrder, Pool, Position
from .errors import InvalidParameterError
from .hook import ReadAccounts, Transfer, hook_accounts
from .idl import instructions
from .idl.constants import POOL_AUTHORITY, TOKEN_2022_PROGRAM_ID
from .idl.types import (
    AccountsType,
    AddLiquidityParameters,
    CancelLimitOrderParameters,
    FeeLimit,
    OpenLimitOrderParameters,
    OpenPositionParameters,
    RemainingAccountsInfo,
    RemainingAccountsSlice,
    RemoveLiquidityByBpsParameters,
    RemovePositionParameters,
    SwapExactInParameters,
    SwapPartialFillParameters,
    TickRange,
)
from .mint import Mint
from .pda import (
    find_bitmap_extension_address,
    find_limit_order_address,
    find_nft_account,
    find_oracle_address,
    find_position_address,
    find_tick_array_address,
    find_token_account,
)
from .quote import SwapQuote
from .tick import is_outer_tick_array, tick_array_indexes

_CANCEL_PERMISSION = 1

Metas = tuple[AccountMeta, ...]


class HookAccounts(NamedTuple):
    """What the transfer hooks of the pool's tokens need, by token and direction."""

    deposit_x: Metas = ()
    deposit_y: Metas = ()
    withdraw_x: Metas = ()
    withdraw_y: Metas = ()
    rewards: tuple[Metas, ...] = ()


class _Tokens(TypedDict):
    reserve_x: Pubkey
    reserve_y: Pubkey
    token_x_mint: Pubkey
    token_y_mint: Pubkey
    token_x_program: Pubkey
    token_y_program: Pubkey


class _Swap(_Tokens):
    pool: Pubkey
    tick_array_bitmap_extension: Pubkey | None
    user_token_in: Pubkey
    user_token_out: Pubkey
    oracle: Pubkey
    user: Pubkey
    remaining_accounts_info: RemainingAccountsInfo
    remaining_accounts: list[AccountMeta]


@dataclass(frozen=True, slots=True)
class Wallet:
    """Builds the instructions of an owner, whose accounts for the pool's tokens have to exist."""

    owner: Pubkey
    pool: Pool
    mint_x: Mint
    mint_y: Mint
    reward_mints: tuple[Mint | None, ...]
    """One for each of the pool's rewards, or None for one that is not set up."""
    hooks: HookAccounts

    def token_account(self, mint: Mint) -> Pubkey:
        return find_token_account(self.owner, mint.address, mint.program)

    async def resolve_hooks(self, read: ReadAccounts) -> HookAccounts:
        pool, mint_x, mint_y = self.pool.data, self.mint_x, self.mint_y
        pair = await asyncio.gather(
            hook_accounts(read, self._deposit(mint_x, pool.reserve_x)),
            hook_accounts(read, self._deposit(mint_y, pool.reserve_y)),
            hook_accounts(read, self._withdrawal(mint_x, pool.reserve_x)),
            hook_accounts(read, self._withdrawal(mint_y, pool.reserve_y)),
        )
        rewards = [
            await hook_accounts(read, self._withdrawal(mint, reward.vault)) if mint else ()
            for mint, reward in zip(self.reward_mints, self.pool.rewards, strict=True)
        ]
        return HookAccounts(*pair, tuple(rewards))

    def open_limit_order(
        self, nft_mint: Pubkey, parameters: OpenLimitOrderParameters, tick_arrays: Collection[int]
    ) -> tuple[Instruction, ...]:
        sold, reserve = self.mint_y, self.pool.data.reserve_y
        hook = {AccountsType.TRANSFER_HOOK_Y: self.hooks.deposit_y}
        if parameters.is_ask_side:
            sold, reserve = self.mint_x, self.pool.data.reserve_x
            hook = {AccountsType.TRANSFER_HOOK_X: self.hooks.deposit_x}
        info, hook_metas = _hook_metas(hook)
        opening = instructions.open_limit_order(
            pool=self.pool.address,
            nft_mint=nft_mint,
            nft_account=find_nft_account(self.owner, nft_mint),
            tick_array_bitmap_extension=self._outer_bitmap(tick_arrays),
            reserve=reserve,
            token_mint=sold.address,
            limit_order=find_limit_order_address(nft_mint),
            user_token=self.token_account(sold),
            payer=self.owner,
            owner=self.owner,
            token_program=sold.program,
            parameters=parameters,
            remaining_account_info=info,
            remaining_accounts=[*hook_metas, *self._tick_array_metas(tick_arrays)],
        )
        return (*self._create_outer_bitmap(tick_arrays), opening)

    def cancel_limit_order(self, order: LimitOrder, signer: Pubkey) -> Instruction:
        tick_ids = [tick.tick_id for tick in order.open_ticks]
        tick_arrays = tick_array_indexes(tick_ids, self.pool.data.tick_spacing)
        info, hook_metas = _hook_metas(self._withdraw_hooks)
        return instructions.cancel_limit_order(
            **self._tokens,
            pool=self.pool.address,
            tick_array_bitmap_extension=self._outer_bitmap(tick_arrays),
            limit_order=order.address,
            nft_account=find_nft_account(self.owner, order.data.nft_mint),
            user_token_x=self.token_account(self.mint_x),
            user_token_y=self.token_account(self.mint_y),
            signer=signer,
            parameters=CancelLimitOrderParameters(
                tick_ids=tick_ids, min_amount_x=0, min_amount_y=0
            ),
            remaining_account_info=info,
            remaining_accounts=[*hook_metas, *self._tick_array_metas(tick_arrays)],
        )

    def close_limit_order(self, order: LimitOrder) -> Instruction:
        tick_ids = [tick.tick_id for tick in order.ticks]
        tick_arrays = tick_array_indexes(tick_ids, self.pool.data.tick_spacing)
        return instructions.close_limit_order(
            pool=self.pool.address,
            limit_order=order.address,
            nft_mint=order.data.nft_mint,
            nft_account=find_nft_account(self.owner, order.data.nft_mint),
            owner=self.owner,
            rent_receiver=self.owner,
            remaining_accounts=self._tick_array_metas(tick_arrays),
        )

    def delegate_cancel(self, nft_mint: Pubkey, delegate: Pubkey) -> tuple[Instruction, ...]:
        """Makes a wallet the delegate of a limit order's NFT and lets it cancel the order."""
        nft_account = find_nft_account(self.owner, nft_mint)
        # The program does not accept a delegate that could move the NFT itself.
        approval = ApproveParams(
            program_id=TOKEN_2022_PROGRAM_ID,
            source=nft_account,
            delegate=delegate,
            owner=self.owner,
            amount=0,
        )
        permission = instructions.update_limit_order_delegate_permission(
            limit_order=find_limit_order_address(nft_mint),
            nft_account=nft_account,
            owner=self.owner,
            permission=_CANCEL_PERMISSION,
        )
        return approve(approval), permission

    def open_position(self, nft_mint: Pubkey, ranges: Sequence[TickRange]) -> Instruction:
        return instructions.open_position(
            pool=self.pool.address,
            nft_mint=nft_mint,
            nft_account=find_nft_account(self.owner, nft_mint),
            position=find_position_address(nft_mint),
            owner=self.owner,
            payer=self.owner,
            parameters=OpenPositionParameters(ranges),
            remaining_accounts=self._range_metas(ranges),
        )

    def expand_position(self, nft_mint: Pubkey, ranges: Sequence[TickRange]) -> Instruction:
        return instructions.expand_position(
            pool=self.pool.address,
            position=find_position_address(nft_mint),
            nft_account=find_nft_account(self.owner, nft_mint),
            signer=self.owner,
            payer=self.owner,
            parameters=OpenPositionParameters(ranges),
            remaining_accounts=self._range_metas(ranges),
        )

    def remove_ranges(
        self, nft_mint: Pubkey, ranges: Mapping[int, TickRange], layout_version: int
    ) -> Instruction:
        """Removes ranges, given by their index in the position."""
        return instructions.remove_position(
            pool=self.pool.address,
            position=find_position_address(nft_mint),
            nft_account=find_nft_account(self.owner, nft_mint),
            signer=self.owner,
            rent_receiver=self.owner,
            parameters=RemovePositionParameters(layout_version, _bitmap(ranges)),
            remaining_accounts=self._range_metas(ranges.values()),
        )

    def add_liquidity(
        self,
        nft_mint: Pubkey,
        ranges: Mapping[int, TickRange],
        liquidities: Sequence[int],
        max_amounts: tuple[int, int],
        layout_version: int,
    ) -> tuple[Instruction, ...]:
        """Adds liquidity to ranges, given by their index in the position, in ascending order."""
        tick_arrays = self._range_tick_arrays(ranges.values())
        info, hook_metas = _hook_metas(
            {
                AccountsType.TRANSFER_HOOK_X: self.hooks.deposit_x,
                AccountsType.TRANSFER_HOOK_Y: self.hooks.deposit_y,
            }
        )
        deposit = instructions.add_liquidity(
            **self._tokens,
            pool=self.pool.address,
            position=find_position_address(nft_mint),
            nft_account=find_nft_account(self.owner, nft_mint),
            tick_array_bitmap_extension=self._outer_bitmap(tick_arrays),
            user_token_x=self.token_account(self.mint_x),
            user_token_y=self.token_account(self.mint_y),
            signer=self.owner,
            parameters=AddLiquidityParameters(
                max_amount_x=max_amounts[0],
                max_amount_y=max_amounts[1],
                expected_layout_version=layout_version,
                bitmap=_bitmap(ranges),
                liquidities=liquidities,
            ),
            remaining_account_info=info,
            remaining_accounts=[*hook_metas, *self._tick_array_metas(tick_arrays)],
        )
        return (*self._create_outer_bitmap(tick_arrays), deposit)

    def remove_liquidity(
        self,
        position: Position,
        ranges: Mapping[int, TickRange],
        share_bps: int,
        min_amounts: tuple[int, int],
    ) -> Instruction:
        tick_arrays = self._range_tick_arrays(ranges.values())
        info, hook_metas = _hook_metas(self._withdraw_hooks)
        return instructions.remove_liquidity_by_bps(
            **self._tokens,
            pool=self.pool.address,
            position=position.address,
            nft_account=find_nft_account(self.owner, position.data.nft_mint),
            tick_array_bitmap_extension=self._outer_bitmap(tick_arrays),
            user_token_x=self.token_account(self.mint_x),
            user_token_y=self.token_account(self.mint_y),
            signer=self.owner,
            parameters=RemoveLiquidityByBpsParameters(
                min_amount_x=min_amounts[0],
                min_amount_y=min_amounts[1],
                expected_layout_version=position.data.layout_version,
                bps=share_bps,
                bitmap=_bitmap(ranges),
            ),
            remaining_account_info=info,
            remaining_accounts=[*hook_metas, *self._tick_array_metas(tick_arrays)],
        )

    def refresh(self, position: Position) -> Instruction:
        """Adds what the liquidity earned to the fees and rewards that a claim pays out."""
        ranges = dict(enumerate(position.tick_ranges))
        metas = self._range_metas(ranges.values())
        return instructions.refresh_fees_and_rewards(
            pool=self.pool.address,
            position=position.address,
            nft_account=find_nft_account(self.owner, position.data.nft_mint),
            signer=self.owner,
            bitmap=_bitmap(ranges),
            remaining_accounts=[AccountMeta(meta.pubkey, False, False) for meta in metas],
        )

    def claim(self, position: Position) -> tuple[Instruction, ...]:
        """Claims the fees and all rewards, as of the last refresh.

        It creates the owner's accounts for the rewards, which a pool can get at any time.
        """
        nft_account = find_nft_account(self.owner, position.data.nft_mint)
        info, hook_metas = _hook_metas(self._withdraw_hooks)
        fees = instructions.claim_fee(
            **self._tokens,
            pool=self.pool.address,
            position=position.address,
            nft_account=nft_account,
            signer=self.owner,
            user_token_x=self.token_account(self.mint_x),
            user_token_y=self.token_account(self.mint_y),
            min_amount_x=0,
            min_amount_y=0,
            remaining_account_info=info,
            remaining_accounts=hook_metas,
        )
        rewards: list[Instruction] = []
        for index, (reward, mint, hook) in enumerate(
            zip(self.pool.rewards, self.reward_mints, self.hooks.rewards, strict=True)
        ):
            if reward.mint == Pubkey.default():
                continue
            if mint is None:
                raise InvalidParameterError(f"the market has not read reward {reward.mint} yet")
            info, hook_metas = _hook_metas({AccountsType.TRANSFER_HOOK_REWARD: hook})
            rewards += (
                create_idempotent_associated_token_account(
                    self.owner, self.owner, mint.address, mint.program
                ),
                instructions.claim_reward(
                    pool=self.pool.address,
                    position=position.address,
                    nft_account=nft_account,
                    signer=self.owner,
                    reward_vault=reward.vault,
                    reward_mint=mint.address,
                    user_token_account=self.token_account(mint),
                    token_program=mint.program,
                    reward_index=index,
                    min_amount=0,
                    remaining_account_info=info,
                    remaining_accounts=hook_metas,
                ),
            )
        return (fees, *rewards)

    def close_position(self, position: Position) -> Instruction:
        return instructions.close_position(
            nft_mint=position.data.nft_mint,
            nft_account=find_nft_account(self.owner, position.data.nft_mint),
            pool=self.pool.address,
            position=position.address,
            rent_receiver=self.owner,
            owner=self.owner,
            remaining_accounts=self._range_metas(position.tick_ranges),
        )

    def swap(self, quote: SwapQuote, tick_arrays: Iterable[int]) -> Instruction:
        if quote.swap_for_y:
            mint_in, mint_out = self.mint_x, self.mint_y
            hook_x, hook_y = self.hooks.deposit_x, self.hooks.withdraw_y
        else:
            mint_in, mint_out = self.mint_y, self.mint_x
            hook_x, hook_y = self.hooks.withdraw_x, self.hooks.deposit_y
        info, hook_metas = _hook_metas(
            {AccountsType.TRANSFER_HOOK_X: hook_x, AccountsType.TRANSFER_HOOK_Y: hook_y}
        )
        # A swap looks for its next tick array in the extension too, wherever the price is.
        has_extension = self.pool.data.is_bitmap_extension_initialized
        extension = find_bitmap_extension_address(self.pool.address) if has_extension else None
        accounts: _Swap = {
            **self._tokens,
            "pool": self.pool.address,
            "tick_array_bitmap_extension": extension,
            "user_token_in": self.token_account(mint_in),
            "user_token_out": self.token_account(mint_out),
            "oracle": find_oracle_address(self.pool.address),
            "user": self.owner,
            "remaining_accounts_info": info,
            "remaining_accounts": [*hook_metas, *self._tick_array_metas(tick_arrays)],
        }
        if not quote.is_partial_fill:
            return instructions.swap(
                **accounts,
                parameters=SwapExactInParameters(quote.amount_in, quote.min_amount_out),
            )
        return instructions.swap_partial_fill(
            **accounts,
            parameters=SwapPartialFillParameters(
                input_amount=quote.amount_in + quote.amount_left,
                minimum_output_amount=quote.min_amount_out,
                tick_id_limit=quote.tick_id_limit,
                fee_limit=FeeLimit(None, None, None),
            ),
        )

    def _deposit(self, mint: Mint, vault: Pubkey) -> Transfer:
        source = self.token_account(mint)
        return Transfer(mint, source, vault, authority=self.owner, vault=vault, user=self.owner)

    def _withdrawal(self, mint: Mint, vault: Pubkey) -> Transfer:
        target = self.token_account(mint)
        return Transfer(mint, vault, target, authority=POOL_AUTHORITY, vault=vault, user=self.owner)

    @property
    def _tokens(self) -> _Tokens:
        return {
            "reserve_x": self.pool.data.reserve_x,
            "reserve_y": self.pool.data.reserve_y,
            "token_x_mint": self.mint_x.address,
            "token_y_mint": self.mint_y.address,
            "token_x_program": self.mint_x.program,
            "token_y_program": self.mint_y.program,
        }

    @property
    def _withdraw_hooks(self) -> dict[AccountsType, Metas]:
        return {
            AccountsType.TRANSFER_HOOK_X: self.hooks.withdraw_x,
            AccountsType.TRANSFER_HOOK_Y: self.hooks.withdraw_y,
        }

    def _outer_bitmap(self, tick_arrays: Iterable[int]) -> Pubkey | None:
        if any(map(is_outer_tick_array, tick_arrays)):
            return find_bitmap_extension_address(self.pool.address)
        return None

    def _create_outer_bitmap(self, tick_arrays: Iterable[int]) -> tuple[Instruction, ...]:
        """Creates the bitmap extension, where the pool has none yet and needs it."""
        address = self._outer_bitmap(tick_arrays)
        if address is None or self.pool.data.is_bitmap_extension_initialized:
            return ()
        creation = instructions.initialize_tick_bitmap_extension(
            pool=self.pool.address, tick_array_bitmap_extension=address, funder=self.owner
        )
        return (creation,)

    def _range_tick_arrays(self, ranges: Iterable[TickRange]) -> list[int]:
        tick_ids = [id_ for item in ranges for id_ in (item.tick_lower_id, item.tick_upper_id)]
        return tick_array_indexes(tick_ids, self.pool.data.tick_spacing)

    def _range_metas(self, ranges: Iterable[TickRange]) -> list[AccountMeta]:
        return self._tick_array_metas(self._range_tick_arrays(ranges))

    def _tick_array_metas(self, indexes: Iterable[int]) -> list[AccountMeta]:
        return [
            AccountMeta(
                find_tick_array_address(self.pool.address, index), is_signer=False, is_writable=True
            )
            for index in indexes
        ]


def _hook_metas(hooks: Mapping[AccountsType, Metas]) -> tuple[RemainingAccountsInfo, Metas]:
    """Returns the hook accounts in a row, and how many of them are for which transfer."""
    slices = [
        RemainingAccountsSlice(accounts_type=kind, length=len(metas))
        for kind, metas in hooks.items()
        if metas
    ]
    return RemainingAccountsInfo(slices), tuple(meta for metas in hooks.values() for meta in metas)


def _bitmap(indexes: Iterable[int]) -> int:
    return sum(1 << index for index in indexes)
