"""The program's binary in LiteSVM, which a `Market` can read like an RPC node."""

import re
from collections.abc import Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

from solana.rpc.async_api import AsyncClient
from solders.account import Account
from solders.compute_budget import ID as COMPUTE_BUDGET_ID
from solders.instruction import AccountMeta, Instruction
from solders.keypair import Keypair
from solders.litesvm import ComputeBudget, LiteSVM  # type: ignore[attr-defined]
from solders.pubkey import Pubkey
from solders.transaction_metadata import FailedTransactionMetadata, TransactionMetadata
from spl.token.constants import TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, WRAPPED_SOL_MINT
from spl.token.instructions import create_idempotent_associated_token_account, mint_to
from spl.token.models import MintToParams

from dlmm_pro.accounts import Pool
from dlmm_pro.curve import Amounts
from dlmm_pro.idl import instructions, types
from dlmm_pro.idl.constants import POOL_AUTHORITY, PROGRAM_ID
from dlmm_pro.idl.errors import ErrorCode
from dlmm_pro.market import Market
from dlmm_pro.pda import find_bitmap_extension_address, find_oracle_address, find_token_account
from dlmm_pro.quote import SwapQuote
from dlmm_pro.transaction import Batch, build_transaction

FIXTURES = Path(__file__).resolve().parents[2] / "tests/fixtures"
NO_DYNAMIC_FEE = types.DynamicFeeConfig(0, 0, 0, 0, 0, 0, 0)
SOL = 10**9
COMPUTE_UNITS = 1_400_000
ACCESS_REGISTRY_ID = Pubkey.from_string("regUFehW9oycnaV2auYyfqyYjKG1W1uLNT7rtUeemQr")
_TOKEN_BADGE_DISCRIMINATOR = bytes([116, 219, 204, 229, 249, 116, 255, 150])
_EXECUTE_DISCRIMINATOR = bytes([105, 37, 101, 197, 75, 251, 102, 26])


def find_address(*seeds: bytes) -> Pubkey:
    return Pubkey.find_program_address(list(seeds), PROGRAM_ID)[0]


def extension(kind: int, data: bytes) -> bytes:
    """An extension of a Token 2022 mint."""
    return kind.to_bytes(2, "little") + len(data).to_bytes(2, "little") + data


class Chain:
    def __init__(self) -> None:
        # LiteSVM does not read the limit of a version 1 transaction.
        budget = ComputeBudget(simd_0268_active=False)
        budget.compute_unit_limit = COMPUTE_UNITS
        self.svm = LiteSVM().with_compute_budget(budget)
        self.svm.add_program_from_file(PROGRAM_ID, FIXTURES / "dlmm_pro.so")
        self.authority = self.wallet()
        self._configs = 0
        self._badges: dict[Pubkey, Pubkey] = {}
        self._hook_metas: dict[Pubkey, list[AccountMeta]] = {}

    @property
    def rpc(self) -> AsyncClient:
        return cast("AsyncClient", self)

    def wallet(self) -> Keypair:
        wallet = Keypair()
        self.svm.airdrop(wallet.pubkey(), 1_000 * SOL)
        return wallet

    def send(
        self, batch: Batch | Sequence[Instruction], *signers: Keypair, version: int | None = None
    ) -> TransactionMetadata:
        result = self.try_send(batch, *signers, version=version)
        if isinstance(result, FailedTransactionMetadata):
            raise AssertionError("\n".join([str(result.err()), *result.meta().logs()]))
        return result

    def try_send(
        self, batch: Batch | Sequence[Instruction], *signers: Keypair, version: int | None = None
    ) -> TransactionMetadata | FailedTransactionMetadata:
        if not isinstance(batch, Batch):
            batch = Batch(tuple(batch))
        transaction = build_transaction(
            batch,
            signers,
            self.svm.latest_blockhash(),
            version=version,
            compute_unit_limit=COMPUTE_UNITS,
        )
        result = self.svm.send_transaction(transaction)
        self.svm.expire_blockhash()
        self.advance(slots=1)
        return result

    def advance(self, *, slots: int = 0, seconds: int = 0) -> None:
        clock = self.svm.get_clock()
        clock.slot += slots
        clock.unix_timestamp += seconds
        self.svm.set_clock(clock)

    def create_mint(
        self, decimals: int, *, program: Pubkey = TOKEN_PROGRAM_ID, extensions: bytes = b""
    ) -> Pubkey:
        mint = Pubkey.new_unique()
        data = (
            (1).to_bytes(4, "little")
            + bytes(self.authority.pubkey())
            + bytes(8)
            + bytes([decimals, 1])
            + bytes(36)
        )
        if extensions:
            data = data.ljust(165, b"\0") + b"\x01" + extensions
        self.set_account(mint, data, program)
        return mint

    def create_native_mint(self) -> Pubkey:
        data = bytes(44) + bytes([9, 1]) + bytes(36)
        self.set_account(WRAPPED_SOL_MINT, data, TOKEN_PROGRAM_ID)
        return WRAPPED_SOL_MINT

    def create_transfer_fee_mint(
        self, decimals: int, basis_points: int, maximum: int = 10**18
    ) -> Pubkey:
        fee = bytes(8) + maximum.to_bytes(8, "little") + basis_points.to_bytes(2, "little")
        config = bytes(32 + 32 + 8) + fee + fee
        return self.create_mint(
            decimals, program=TOKEN_2022_PROGRAM_ID, extensions=extension(1, config)
        )

    def create_hook_mint(self, decimals: int) -> Pubkey:
        """Returns a mint with a transfer hook that lists one extra account.

        The hook is the compute budget program, which accepts any instruction.
        """
        hook = bytes(self.authority.pubkey()) + bytes(COMPUTE_BUDGET_ID)
        mint = self.create_mint(
            decimals, program=TOKEN_2022_PROGRAM_ID, extensions=extension(14, hook)
        )
        extra = Pubkey.new_unique()
        entry = bytes([0]) + bytes(extra) + bytes(2)
        entries = (1).to_bytes(4, "little") + entry
        data = _EXECUTE_DISCRIMINATOR + len(entries).to_bytes(4, "little") + entries
        seeds = [b"extra-account-metas", bytes(mint)]
        address = Pubkey.find_program_address(seeds, COMPUTE_BUDGET_ID)[0]
        self.set_account(address, data, COMPUTE_BUDGET_ID)
        self.add_token_badge(mint)
        self._hook_metas[mint] = [
            AccountMeta(key, is_signer=False, is_writable=False)
            for key in (extra, COMPUTE_BUDGET_ID, address)
        ]
        return mint

    def add_token_badge(self, mint: Pubkey) -> None:
        """Lets pools use a mint that they would not take without permission."""
        badge = Pubkey.find_program_address([b"token_badge", bytes(mint)], ACCESS_REGISTRY_ID)[0]
        data = _TOKEN_BADGE_DISCRIMINATOR + bytes(mint) + bytes(32)
        self.set_account(badge, data, ACCESS_REGISTRY_ID)
        self._badges[mint] = badge

    def set_account(self, address: Pubkey, data: bytes, owner: Pubkey) -> None:
        self.svm.set_account(address, Account(SOL, data, owner))

    def fund(self, owner: Pubkey, mint: Pubkey, amount: int) -> Pubkey:
        """Mints tokens into the owner's associated token account."""
        program = self.account(mint).owner
        payer, account = self.authority.pubkey(), find_token_account(owner, mint, program)
        params = MintToParams(
            program_id=program, mint=mint, dest=account, mint_authority=payer, amount=amount
        )
        self.send(
            [
                create_idempotent_associated_token_account(payer, owner, mint, program),
                mint_to(params),
            ],
            self.authority,
        )
        return account

    def create_pool(
        self,
        mint_x: Pubkey,
        mint_y: Pubkey,
        *,
        sqrt_price: int = 1 << 64,
        tick_spacing: int = 1,
        fee_numerator: int = 1_000_000,
        dynamic_fee: types.DynamicFeeConfig = NO_DYNAMIC_FEE,
        collect_fee_mode: int = 0,
        extensions: int = 0,
        bitmap_extension: bool = False,
    ) -> Pubkey:
        self._configs += 1
        config = find_address(b"s_config", self._configs.to_bytes(8, "little"))
        base_fee = types.BaseFeeConfig(0, fee_numerator.to_bytes(8, "little").ljust(31, b"\0"))
        account = types.StaticConfig(
            index=self._configs,
            pool_creator_authority=Pubkey.default(),
            collect_fee_mode=collect_fee_mode,
            activation_type=1,
            extensions=extensions,
            tick_spacing=tick_spacing,
            fee_config=types.FeeConfig(base_fee, dynamic_fee),
        )
        self.set_account(config, account.encode(), PROGRAM_ID)
        low, high = sorted((bytes(mint_x), bytes(mint_y)))
        pool = find_address(b"pool", bytes(config), high, low)
        creator = self.authority.pubkey()
        initialize = instructions.initialize_pool_with_static_config(
            pool=pool,
            token_x_mint=mint_x,
            token_y_mint=mint_y,
            config=config,
            tick_array_bitmap_extension=find_bitmap_extension_address(pool)
            if bitmap_extension
            else None,
            oracle=find_oracle_address(pool),
            reserve_x=find_address(b"reserve", bytes(mint_x), bytes(pool)),
            reserve_y=find_address(b"reserve", bytes(mint_y), bytes(pool)),
            token_badge_x=self._badges.get(mint_x),
            token_badge_y=self._badges.get(mint_y),
            creator=creator,
            payer=creator,
            pool_creator_authority=Pubkey.default(),
            token_x_program=self.account(mint_x).owner,
            token_y_program=self.account(mint_y).owner,
            initial_sqrt_price=sqrt_price,
        )
        self.send([initialize], self.authority)
        return pool

    def account(self, address: Pubkey) -> Account:
        account = self.svm.get_account(address)
        assert account is not None, address
        return account

    def balance(self, token_account: Pubkey) -> int:
        return int.from_bytes(self.account(token_account).data[64:72], "little")

    def pool(self, address: Pubkey) -> Pool:
        return Pool.decode(address, bytes(self.account(address).data))

    def set_pool(self, address: Pubkey, **changes: Any) -> None:
        """Overwrites fields of a pool, for states that only its operators can set."""
        pool, rest = types.Pool.split(bytes(self.account(address).data))
        self.set_account(address, replace(pool, **changes).encode() + rest, PROGRAM_ID)

    def disable_actions(self, disabled_actions: int) -> None:
        """Sets the program's circuit breaker."""
        breaker = types.CircuitBreaker(disabled_actions, nonce=0)
        self.set_account(POOL_AUTHORITY, breaker.encode(), PROGRAM_ID)

    def initialize_reward(self, pool: Pubkey, mint: Pubkey) -> None:
        """Sets up the creator's reward of a pool, with the creator funded to pay it."""
        creator = self.authority.pubkey()
        self.fund(creator, mint, 10**15)
        initialize = instructions.initialize_reward(
            pool=pool,
            reward_vault=find_address(b"reward", bytes(pool), bytes([0])),
            reward_mint=mint,
            token_badge=self._badges.get(mint),
            signer=creator,
            payer=creator,
            reward_authority=creator,
            token_program=self.account(mint).owner,
            index=0,
        )
        self.send([initialize], self.authority)

    def emit_reward(self, pool: Pubkey, *, per_second: int, seconds: int = 86_400) -> None:
        reward = self.pool(pool).rewards[0]
        creator = self.authority.pubkey()
        program = self.account(reward.mint).owner
        hook = self._hook_metas.get(reward.mint, [])
        slices = [types.RemainingAccountsSlice(types.AccountsType.TRANSFER_HOOK_REWARD, len(hook))]
        emit = instructions.set_reward_emission(
            pool=pool,
            reward_vault=reward.vault,
            reward_mint=reward.mint,
            funder_token_account=find_token_account(creator, reward.mint, program),
            funder=creator,
            authority=creator,
            token_program=program,
            parameters=types.SetRewardEmissionParameters(
                index=0,
                open_time=None,
                end_time=self.svm.get_clock().unix_timestamp + seconds,
                emission_per_second=per_second << 64,
                max_amount=per_second * seconds,
            ),
            remaining_accounts_info=types.RemainingAccountsInfo(slices if hook else []),
            remaining_accounts=hook,
        )
        self.send([emit], self.authority)

    async def open_trader(self, pool: Pubkey, *, funds: int = 10**12, depth: int = 3) -> "Trader":
        """Returns a new wallet with both tokens of a pool, and its view of the pool."""
        wallet = self.wallet()
        data = self.pool(pool).data
        for mint in (data.token_x_mint, data.token_y_mint):
            if funds and mint != WRAPPED_SOL_MINT:
                self.fund(wallet.pubkey(), mint, funds)
        market = await Market.load(self.rpc, pool, wallet.pubkey(), depth=depth)
        return Trader(self, wallet, market)

    async def open_desk(
        self, *, decimals: tuple[int, int] = (6, 6), tick_spacing: int = 10, **pool: Any
    ) -> "Desk":
        """Returns a pool of two new mints at tick 0, with a maker and a taker."""
        mint_x, mint_y = (self.create_mint(value) for value in decimals)
        address = self.create_pool(mint_x, mint_y, tick_spacing=tick_spacing, **pool)
        maker, taker = await self.open_trader(address), await self.open_trader(address)
        return Desk(self, address, maker, taker)

    # What a market reads through solana-py.

    async def get_multiple_accounts(self, addresses: list[Pubkey], *_: object) -> Any:
        assert len(addresses) <= 100
        return self._response([self.svm.get_account(address) for address in addresses])

    async def get_token_accounts_by_owner(self, owner: Pubkey, opts: Any, *_: object) -> Any:
        accounts = self.svm.get_program_accounts(opts.program_id)
        return self._response(
            [
                SimpleNamespace(pubkey=address, account=account)
                for address, account in accounts
                if account.data[32:64] == bytes(owner) and len(account.data) >= 165
            ]
        )

    def _response(self, value: object) -> SimpleNamespace:
        context = SimpleNamespace(slot=self.svm.get_clock().slot)
        return SimpleNamespace(context=context, value=value)


@dataclass
class Trader:
    """A wallet and its market, which reads the chain again after each transaction."""

    chain: Chain
    wallet: Keypair
    market: Market

    async def send(
        self, batch: Batch, *, signer: Keypair | None = None, version: int | None = None
    ) -> TransactionMetadata:
        result = self.chain.send(batch, signer or self.wallet, version=version)
        await self.sync()
        return result

    async def fail(self, batch: Batch, *, signer: Keypair | None = None) -> ErrorCode:
        """Returns the program's error of a transaction that has to fail."""
        result = self.chain.try_send(batch, signer or self.wallet)
        assert isinstance(result, FailedTransactionMetadata), "the transaction landed"
        await self.sync()
        return error_code(result)

    async def sync(self) -> None:
        await self.market.refresh(self.chain.rpc)

    def held(self) -> Amounts:
        """Returns what is in the token accounts of the pool's tokens, 0 for a missing one."""
        held = []
        for mint in (self.market.mint_x, self.market.mint_y):
            address = find_token_account(self.wallet.pubkey(), mint.address, mint.program)
            account = self.chain.svm.get_account(address)
            held.append(self.chain.balance(address) if account and account.data else 0)
        return Amounts(*held)

    async def swap(self, amount_in: int, *, swap_for_y: bool) -> SwapQuote:
        await self.sync()
        quote = self.market.quote_swap(amount_in, swap_for_y=swap_for_y)
        await self.send(self.market.swap(quote))
        return quote

    async def swap_to(self, tick_id: int, amount_in: int = 10**10) -> SwapQuote:
        """Swaps until the price is at a tick or the input is used up."""
        await self.sync()
        swap_for_y = tick_id <= self.market.pool.data.tick_current_id
        quote = self.market.quote_partial_fill(
            amount_in,
            swap_for_y=swap_for_y,
            price_limit=self.market.tick_price(tick_id),
            slippage_bps=0,
        )
        await self.send(self.market.swap(quote))
        return quote


@dataclass
class Desk:
    chain: Chain
    pool: Pubkey
    maker: Trader
    taker: Trader


def error_code(result: FailedTransactionMetadata) -> ErrorCode:
    logs = "\n".join(result.meta().logs())
    match = re.search(r"Error Number: (\d+)|custom program error: 0x([0-9a-f]+)", logs)
    assert match, f"{result.err()}\n{logs}"
    return ErrorCode(int(match[1]) if match[1] else int(match[2], 16))


def change(after: Amounts, before: Amounts) -> Amounts:
    return Amounts(after.x - before.x, after.y - before.y)


__all__ = ["TOKEN_2022_PROGRAM_ID", "Chain", "Desk", "Trader", "change", "extension"]
