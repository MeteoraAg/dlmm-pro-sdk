"""Live updates of a market over a websocket."""

import asyncio
from collections.abc import AsyncGenerator
from contextlib import suppress
from typing import NamedTuple

from solana.exceptions import SolanaExceptionBase
from solana.rpc.async_api import AsyncClient
from solana.rpc.core import RPCException
from solana.rpc.jsonrpc import SolanaJsonRpcError
from solana.rpc.websocket_api import SolanaWsClient, Subscription, UnsubscribeError
from solders.pubkey import Pubkey
from solders.rpc.responses import AccountNotification
from solders.sysvar import CLOCK
from websockets.exceptions import InvalidURI, WebSocketException

from ._rpc import read_accounts
from .market import Market

_MIN_RETRY_DELAY = 0.5
_MAX_RETRY_DELAY = 30.0
# A node sends what changed in a slot one account at a time. It is through when it is quiet.
_QUIET = 0.02
_LONGEST_WAIT_FOR_QUIET = 0.2
_CONNECTION_ERRORS = (
    OSError,
    WebSocketException,
    SolanaExceptionBase,
    SolanaJsonRpcError,
    RPCException,
    UnsubscribeError,
)


class Update(NamedTuple):
    slot: int
    """The newest slot that the market has seen."""
    error: Exception | None
    """What broke the connection, or None while the market is live."""


async def watch(
    market: Market, rpc: AsyncClient, ws_url: str, *, max_silence: float = 10
) -> AsyncGenerator[Update, None]:
    """Keeps a market up to date, and yields after each change and at least once a slot.

    What arrives while the caller is busy is taken in before the next yield, so a slow caller
    sees fewer updates and not old ones.

    When the connection breaks or nothing arrives for `max_silence` seconds, it yields once with the
    error. The market is out of date from then on. It connects and reads everything again until
    that works, with a yield for each attempt that fails.
    """
    delay = _MIN_RETRY_DELAY
    while True:
        try:
            async with SolanaWsClient(ws_url, close_timeout=1) as client:
                feed = _Feed(market, rpc, client)
                await market.refresh(rpc)
                await feed.sync()
                async with asyncio.timeout(max_silence):
                    while not feed.is_complete:
                        await feed.receive(max_silence)
                        await feed.sync()
                delay = _MIN_RETRY_DELAY
                while True:
                    yield Update(market.slot, None)
                    await feed.receive(max_silence)
                    await feed.sync()
        except InvalidURI:
            raise
        except _CONNECTION_ERRORS as error:
            yield Update(market.slot, error)
        await asyncio.sleep(delay)
        delay = min(2 * delay, _MAX_RETRY_DELAY)


class _Feed:
    """The subscriptions of one connection."""

    def __init__(self, market: Market, rpc: AsyncClient, client: SolanaWsClient) -> None:
        self._market = market
        self._rpc = rpc
        self._client = client
        self._subscriptions: dict[Pubkey, Subscription] = {}
        self._addresses: dict[int, Pubkey] = {}
        # A node does not send what changed before a subscription, and the one that answers reads
        # can be behind it. So these need a read at the slot of the first clock that came after the
        # subscription, or later. The slot is None until then.
        self._unread: dict[Pubkey, int | None] = {}

    @property
    def is_complete(self) -> bool:
        return not self._unread and self._subscriptions.keys() == self._market.accounts()

    async def sync(self) -> None:
        """Subscribes to what the market follows now, drops the rest and reads what is unread."""
        while True:
            new = self._market.accounts() - self._subscriptions.keys()
            # The market can drop an account and follow it again between two calls.
            unread = new | self._market.missing() - self._unread.keys()
            if not unread:
                break
            await asyncio.gather(*(self._subscribe(address) for address in new))
            # A clock that was sent before the subscriptions does not count.
            await self._settle()
            self._unread |= dict.fromkeys(unread)
            await self._read()
        old = self._subscriptions.keys() - self._market.accounts()
        await asyncio.gather(*(self._unsubscribe(address) for address in old))
        if any(since is not None for since in self._unread.values()):
            await self._read()
        if self._market.has_new_reward:
            await self._market.read_mints(self._rpc)

    async def _read(self) -> None:
        """Reads all accounts, because an order and its tick only fit together at one slot."""
        accounts = await read_accounts(self._rpc, self._subscriptions, self._market.commitment)
        slot = min(account.slot for account in accounts)
        is_behind = slot < self._market.slot
        self._unread = {
            address: since
            for address, since in self._unread.items()
            if since is None or since > slot
        }
        for account in accounts:
            if not (is_behind and account.address in self._unread):
                self._market.apply(account.address, account.data, account.slot)

    async def receive(self, max_silence: float) -> None:
        """Waits for an update, and takes in those that come with it."""
        async with asyncio.timeout(max_silence):
            await self._receive_one()
        await self._settle()

    async def _settle(self) -> None:
        with suppress(TimeoutError):
            async with asyncio.timeout(_LONGEST_WAIT_FOR_QUIET):
                while True:
                    async with asyncio.timeout(_QUIET):
                        await self._receive_one()

    async def _receive_one(self) -> None:
        notification = await self._client.recv()
        if not isinstance(notification, AccountNotification):
            return
        address = self._addresses.get(notification.subscription)
        if address is None:
            return
        slot = notification.result.context.slot
        self._market.apply(address, notification.result.value.data, slot)
        if address == CLOCK:
            self._unread = {
                unread: slot if since is None else since for unread, since in self._unread.items()
            }

    async def _subscribe(self, address: Pubkey) -> None:
        try:
            subscription = await self._client.account_subscribe(
                pubkey=address, commitment=self._market.commitment
            )
        except RuntimeError as error:
            raise ConnectionError("the connection is closed") from error
        self._subscriptions[address] = subscription
        self._addresses[subscription.subscription_id] = address

    async def _unsubscribe(self, address: Pubkey) -> None:
        subscription = self._subscriptions.pop(address)
        await self._client.unsubscribe(subscription)
        del self._addresses[subscription.subscription_id]
        self._unread.pop(address, None)
