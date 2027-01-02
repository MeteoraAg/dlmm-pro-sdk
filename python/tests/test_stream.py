import asyncio
import base64
import json
from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import suppress
from dataclasses import dataclass
from decimal import Decimal
from types import SimpleNamespace
from typing import Any

import pytest
from chain import Chain
from solana.exceptions import SolanaRpcException
from solana.rpc.jsonrpc import SolanaJsonRpcError
from solana.rpc.websocket_api import UnsubscribeError
from solders.keypair import Keypair
from solders.pubkey import Pubkey
from solders.sysvar import CLOCK
from websockets.asyncio.server import Server, ServerConnection, serve
from websockets.exceptions import ConnectionClosed, InvalidURI

from dlmm_pro import stream
from dlmm_pro.market import Market
from dlmm_pro.orders import Quote
from dlmm_pro.stream import Update, watch
from dlmm_pro.transaction import Batch

TOKEN = 10**6
SILENCE = 0.3

Updates = AsyncGenerator[Update, None]


class Node:
    """The account subscriptions of a validator, with the accounts of a chain.

    It sends the clock again and again, like a validator does in each slot, and the other accounts
    with `publish`.
    """

    def __init__(self, chain: Chain) -> None:
        self.chain = chain
        self.port = 0
        self.refused_subscriptions = 0
        self.refuses_to_unsubscribe = False
        self.silent = False
        self.time_between_clocks = 0.03
        self.pause = 0.0
        self.connections: set[ServerConnection] = set()
        self._subscriptions: dict[int, tuple[ServerConnection, Pubkey]] = {}
        self._sent: dict[int, dict[str, Any]] = {}
        self._last_id = 0
        self._server: Server | None = None
        self._ticking: asyncio.Task[None] | None = None

    @property
    def url(self) -> str:
        return f"ws://127.0.0.1:{self.port}"

    async def start(self) -> None:
        self._server = await serve(self._handle, "127.0.0.1", self.port)
        self.port = next(iter(self._server.sockets)).getsockname()[1]
        self._ticking = asyncio.create_task(self._tick())

    async def stop(self) -> None:
        if self._ticking is not None:
            self._ticking.cancel()
            await asyncio.gather(self._ticking, return_exceptions=True)
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
            self._server = None

    def drop(self) -> None:
        for connection in self.connections:
            connection.transport.abort()

    def subscribed(self) -> set[Pubkey]:
        return {address for _, address in self._subscriptions.values()}

    async def publish(self) -> None:
        """Notifies of what changed, and returns when the client has received it."""
        for number, (connection, address) in list(self._subscriptions.items()):
            value = self._value(address)
            if value == self._sent[number]:
                continue
            await self._notify(number, connection, value)
            await asyncio.sleep(self.pause)
        for connection in list(self.connections):
            await (await connection.ping())
        # The client's reader task still has to take the frames out of its socket.
        await asyncio.sleep(0.005)

    async def _tick(self) -> None:
        while True:
            await asyncio.sleep(self.time_between_clocks)
            for number, (connection, address) in list(self._subscriptions.items()):
                if address == CLOCK and not self.silent:
                    with suppress(ConnectionClosed):
                        await self._notify(number, connection, self._value(CLOCK))

    async def _notify(
        self, number: int, connection: ServerConnection, value: dict[str, Any]
    ) -> None:
        self._sent[number] = value
        result = {"context": {"slot": self.chain.svm.get_clock().slot}, "value": value}
        params = {"result": result, "subscription": number}
        await self._send(connection, method="accountNotification", params=params)

    async def _handle(self, connection: ServerConnection) -> None:
        self.connections.add(connection)
        try:
            async for message in connection:
                await self._answer(connection, json.loads(message))
        except ConnectionClosed:
            pass
        finally:
            self.connections.remove(connection)
            self._subscriptions = {
                number: subscription
                for number, subscription in self._subscriptions.items()
                if subscription[0] is not connection
            }

    async def _answer(self, connection: ServerConnection, request: dict[str, Any]) -> None:
        if request["method"] == "accountUnsubscribe":
            del self._subscriptions[request["params"][0]]
            await self._send(connection, id=request["id"], result=not self.refuses_to_unsubscribe)
        elif self.refused_subscriptions:
            self.refused_subscriptions -= 1
            error = {"code": -32603, "message": "too many subscriptions"}
            await self._send(connection, id=request["id"], error=error)
        else:
            assert request["method"] == "accountSubscribe"
            address, config = request["params"]
            assert (config["encoding"], config["commitment"]) == ("base64", "confirmed")
            self._last_id += 1
            self._subscriptions[self._last_id] = connection, Pubkey.from_string(address)
            self._sent[self._last_id] = self._value(Pubkey.from_string(address))
            await self._send(connection, id=request["id"], result=self._last_id)

    async def _send(self, connection: ServerConnection, **message: object) -> None:
        await connection.send(json.dumps({"jsonrpc": "2.0", **message}))

    def _value(self, address: Pubkey) -> dict[str, Any]:
        account = self.chain.svm.get_account(address)
        if account is None or account.lamports == 0:
            lamports, owner, data = 0, Pubkey.default(), b""
        else:
            lamports, owner, data = account.lamports, account.owner, account.data
        return {
            "lamports": lamports,
            "owner": str(owner),
            "data": [base64.b64encode(data).decode(), "base64"],
            "executable": False,
            "rentEpoch": 0,
            "space": len(data),
        }


@dataclass
class Desk:
    """A pool with the orders of two makers around a price of 1."""

    chain: Chain
    pool: Pubkey
    maker: Keypair
    other: Keypair
    taker: Keypair

    async def load(self, wallet: Keypair, *, depth: int = 3) -> Market:
        return await Market.load(self.chain.rpc, self.pool, wallet.pubkey(), depth=depth)

    async def open_orders(self, wallet: Keypair, bids: list[str], asks: list[str]) -> Pubkey:
        """Returns the first of the orders that it opens."""
        market = await self.load(wallet)
        batch = market.open_orders(quotes(*bids), quotes(*asks))
        self.chain.send(batch, wallet)
        return batch.orders[0]

    async def cancel(self, order: Pubkey) -> None:
        market = await self.load(self.maker)
        self.chain.send(market.cancel_orders([market.orders[order]]), self.maker)

    async def swap(self, amount_in: int, *, swap_for_y: bool = False) -> None:
        self.chain.send(await self.build_swap(amount_in, swap_for_y=swap_for_y), self.taker)

    async def build_swap(self, amount_in: int, *, swap_for_y: bool = False) -> Batch:
        market = await self.load(self.taker)
        return market.swap(market.quote_swap(amount_in, swap_for_y=swap_for_y))


def quotes(*prices: str) -> list[Quote]:
    return [Quote(Decimal(price), Decimal(100)) for price in prices]


def view(market: Market) -> tuple[object, ...]:
    fills = {address: market.fills(order) for address, order in market.orders.items()}
    return (
        market.pool,
        market.orders,
        market.positions,
        market.tick_arrays,
        market.balances,
        market.price,
        fills,
        market.inventory(),
    )


async def assert_fresh(market: Market, desk: Desk) -> None:
    fresh = await Market.load(desk.chain.rpc, desk.pool, market.owner, depth=market.depth)
    assert view(market) == view(fresh)


def start(market: Market, node: Node, *, max_silence: float = 10) -> Updates:
    return watch(market, node.chain.rpc, node.url, max_silence=max_silence)


async def next_update(updates: Updates) -> Update:
    async with asyncio.timeout(2):
        return await anext(updates)


async def next_live(updates: Updates) -> None:
    update = await next_update(updates)
    assert update.error is None


async def next_error(updates: Updates, kind: type[Exception]) -> None:
    update = await next_update(updates)
    while update.error is None:
        # A clock that the node sent before.
        update = await next_update(updates)
    assert isinstance(update.error, kind), repr(update.error)


async def until(condition: Callable[[], bool]) -> None:
    async with asyncio.timeout(2):
        while not condition():  # noqa: ASYNC110
            await asyncio.sleep(0.001)


def hold_reads(monkeypatch: pytest.MonkeyPatch, market: Market, chain: Chain) -> None:
    """Lets reads answer with what the market's accounts are now, as a node that is behind does."""
    slot = chain.svm.get_clock().slot
    followed = market.accounts() | {market.mint_x.address, market.mint_y.address}
    accounts = {address: chain.svm.get_account(address) for address in followed}

    async def read(addresses: list[Pubkey], *_: object) -> Any:
        value = [accounts.get(address) for address in addresses]
        return SimpleNamespace(context=SimpleNamespace(slot=slot), value=value)

    monkeypatch.setattr(chain, "get_multiple_accounts", read)


def fail_next_read(monkeypatch: pytest.MonkeyPatch, chain: Chain, error: Exception) -> None:
    read = chain.get_multiple_accounts

    async def fail(*_: object) -> None:
        monkeypatch.setattr(chain, "get_multiple_accounts", read)
        raise error

    monkeypatch.setattr(chain, "get_multiple_accounts", fail)


@pytest.fixture(autouse=True)
def short_retries(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(stream, "_MIN_RETRY_DELAY", 0.001)
    monkeypatch.setattr(stream, "_MAX_RETRY_DELAY", 0.005)


@pytest.fixture
async def desk() -> Desk:
    chain = Chain()
    x, y = chain.create_mint(6), chain.create_mint(6)
    pool = chain.create_pool(x, y)
    desk = Desk(chain, pool, chain.wallet(), chain.wallet(), chain.wallet())
    for wallet in (desk.maker, desk.other, desk.taker):
        chain.fund(wallet.pubkey(), x, 10_000 * TOKEN)
        chain.fund(wallet.pubkey(), y, 10_000 * TOKEN)
    await desk.open_orders(desk.maker, ["0.995"], ["1.005"])
    await desk.open_orders(desk.other, ["0.98"], ["1.02", "1.035"])
    return desk


@pytest.fixture
async def node(desk: Desk) -> AsyncGenerator[Node, None]:
    node = Node(desk.chain)
    await node.start()
    yield node
    await node.stop()


async def test_follows_transactions(desk: Desk, node: Node) -> None:
    market = await desk.load(desk.maker)
    updates = start(market, node)
    await next_live(updates)
    assert node.subscribed() == market.accounts()
    await assert_fresh(market, desk)
    price, balances = market.price, market.balances

    await desk.swap(50 * TOKEN)
    await node.publish()
    await next_live(updates)
    assert market.price > price
    assert any(fill.filled for order in market.orders.values() for fill in market.fills(order))
    await assert_fresh(market, desk)

    desk.chain.send(market.cancel_orders(), desk.maker)
    await node.publish()
    await next_live(updates)
    assert not market.orders
    assert market.balances != balances
    await assert_fresh(market, desk)
    await updates.aclose()


async def test_takes_in_a_whole_transaction(desk: Desk, node: Node) -> None:
    market = await desk.load(desk.maker)
    updates = start(market, node)
    await next_live(updates)
    node.pause = 0.003

    desk.chain.send(market.replace_orders(quotes("0.99"), quotes("1.01")), desk.maker)
    publishing = asyncio.create_task(node.publish())
    await next_live(updates)
    await assert_fresh(market, desk)
    await publishing
    await updates.aclose()


async def test_watches_an_order_that_it_builds(desk: Desk, node: Node) -> None:
    market = await desk.load(desk.maker)
    updates = start(market, node)
    await next_live(updates)
    batch = market.open_orders(asks=quotes("1.01"))
    (order,) = batch.orders

    desk.chain.advance(slots=1)
    await node.publish()
    await next_live(updates)
    assert order in node.subscribed()
    assert order not in market.orders

    desk.chain.send(batch, desk.maker)
    await node.publish()
    await next_live(updates)
    assert order in market.orders
    await assert_fresh(market, desk)

    desk.chain.send(market.cancel_orders([market.orders[order]]), desk.maker)
    await node.publish()
    await next_live(updates)
    assert order not in market.orders
    assert order not in node.subscribed()
    assert node.subscribed() == market.accounts()
    await assert_fresh(market, desk)
    await updates.aclose()


async def test_reads_tick_arrays_that_the_price_comes_near(desk: Desk, node: Node) -> None:
    market = await desk.load(desk.taker, depth=1)
    updates = start(market, node)
    await next_live(updates)
    before, subscribed = set(market.tick_arrays), node.subscribed()

    await desk.swap(250 * TOKEN)
    await node.publish()
    await next_live(updates)
    assert set(market.tick_arrays) - before
    assert node.subscribed() - subscribed
    assert node.subscribed() == market.accounts()
    assert not market.missing()
    await assert_fresh(market, desk)
    await updates.aclose()


async def test_takes_in_all_that_waits(desk: Desk, node: Node) -> None:
    market = await desk.load(desk.maker)
    updates = start(market, node, max_silence=SILENCE)
    await next_live(updates)

    for _ in range(3):
        await desk.swap(20 * TOKEN)
        await node.publish()

    update = await next_update(updates)
    assert update == Update(desk.chain.svm.get_clock().slot, None)
    await assert_fresh(market, desk)
    node.silent = True
    await next_error(updates, TimeoutError)
    await updates.aclose()


async def test_finds_an_order_that_landed_before_it_subscribed(
    desk: Desk, node: Node, monkeypatch: pytest.MonkeyPatch
) -> None:
    market = await desk.load(desk.maker)
    updates = start(market, node)
    await next_live(updates)
    read = desk.chain.get_multiple_accounts
    hold_reads(monkeypatch, market, desk.chain)

    batch = market.open_orders(asks=quotes("1.01"))
    desk.chain.send(batch, desk.maker)
    for _ in range(5):
        await next_live(updates)
        assert market.opening == set(batch.orders)

    monkeypatch.setattr(desk.chain, "get_multiple_accounts", read)
    while market.opening:
        await next_live(updates)
    assert market.orders.keys() >= set(batch.orders)
    await assert_fresh(market, desk)
    await updates.aclose()


async def test_a_new_order_at_a_filled_tick_is_not_filled(desk: Desk, node: Node) -> None:
    market = await desk.load(desk.maker)
    await desk.swap(50 * TOKEN)
    updates = start(market, node)
    await next_live(updates)
    (old,) = (order for order in market.orders.values() if order.is_ask)
    assert any(fill.filled for fill in market.fills(old))

    await desk.swap(50 * TOKEN, swap_for_y=True)
    await node.publish()
    await next_live(updates)
    # The reads are ahead of what the node sends.
    batch = market.replace_orders(asks=quotes("1.005"), orders=[old])
    desk.chain.send(batch, desk.maker)
    while market.opening:
        await next_live(updates)
    (order,) = batch.orders
    assert not any(fill.filled for fill in market.fills(market.orders[order]))
    await assert_fresh(market, desk)
    await updates.aclose()


async def test_yields_while_the_node_keeps_sending(desk: Desk, node: Node) -> None:
    node.time_between_clocks = 0.005
    updates = start(await desk.load(desk.maker), node)
    for _ in range(3):
        await next_live(updates)
    await updates.aclose()


async def test_reads_the_mint_of_a_new_reward(desk: Desk, node: Node) -> None:
    chain = desk.chain
    pool = chain.create_pool(chain.create_mint(6), chain.create_mint(6), extensions=1)
    market = await Market.load(chain.rpc, pool, desk.maker.pubkey())
    updates = start(market, node)
    await next_live(updates)
    chain.initialize_reward(pool, chain.create_mint(6))
    market.apply(pool, bytes(chain.account(pool).data), market.slot + 1)
    assert market.has_new_reward
    await next_live(updates)
    assert not market.has_new_reward
    await updates.aclose()


async def drop(node: Node) -> None:
    node.drop()


async def refuse_subscriptions(node: Node) -> None:
    node.refused_subscriptions = 1
    node.drop()


async def change_meanwhile(desk: Desk) -> None:
    await desk.swap(50 * TOKEN)
    await desk.open_orders(desk.maker, ["0.99"], [])


@pytest.mark.parametrize(
    ("break_connection", "errors"),
    [
        (drop, [ConnectionClosed]),
        (refuse_subscriptions, [ConnectionClosed, SolanaJsonRpcError]),
    ],
)
async def test_reconnects(
    desk: Desk,
    node: Node,
    break_connection: Callable[[Node], Awaitable[None]],
    errors: list[type[Exception]],
) -> None:
    market = await desk.load(desk.maker)
    updates = start(market, node)
    await next_live(updates)

    await break_connection(node)
    await change_meanwhile(desk)
    for error in errors:
        await next_error(updates, error)
    await next_live(updates)

    assert len(market.orders) == 3
    assert node.subscribed() == market.accounts()
    await assert_fresh(market, desk)
    await updates.aclose()


async def test_is_not_live_before_the_reads_have_caught_up(
    desk: Desk, node: Node, monkeypatch: pytest.MonkeyPatch
) -> None:
    market = await desk.load(desk.maker)
    updates = start(market, node)
    await next_live(updates)
    swap = await desk.build_swap(50 * TOKEN)
    read = desk.chain.get_multiple_accounts
    hold_reads(monkeypatch, market, desk.chain)
    desk.chain.send(swap, desk.taker)
    node.drop()
    await next_error(updates, ConnectionClosed)

    live = asyncio.create_task(next_live(updates))
    await asyncio.sleep(0.2)
    assert not live.done()
    monkeypatch.setattr(desk.chain, "get_multiple_accounts", read)
    await live
    await assert_fresh(market, desk)
    await updates.aclose()


async def test_reconnects_when_the_node_keeps_a_subscription(desk: Desk, node: Node) -> None:
    market = await desk.load(desk.maker)
    updates = start(market, node)
    await next_live(updates)
    node.refuses_to_unsubscribe = True
    desk.chain.send(market.cancel_orders(), desk.maker)
    await node.publish()
    await next_error(updates, UnsubscribeError)
    await next_live(updates)
    await assert_fresh(market, desk)
    await updates.aclose()


async def test_retries_while_the_server_refuses(desk: Desk, node: Node) -> None:
    market = await desk.load(desk.maker)
    updates = start(market, node)
    await next_live(updates)

    await node.stop()
    await change_meanwhile(desk)
    await next_error(updates, ConnectionClosed)
    for _ in range(3):
        await next_error(updates, ConnectionRefusedError)
    await node.start()
    await next_live(updates)

    await assert_fresh(market, desk)
    await updates.aclose()


async def test_reconnects_after_silence(desk: Desk, node: Node) -> None:
    market = await desk.load(desk.maker)
    updates = start(market, node, max_silence=SILENCE)
    await next_live(updates)

    node.silent = True
    await change_meanwhile(desk)
    await next_error(updates, TimeoutError)
    node.silent = False
    await next_live(updates)

    assert len(node.connections) == 1
    await assert_fresh(market, desk)
    await updates.aclose()


READ_ERRORS = [
    SolanaRpcException(OSError("reset"), print, None, object()),
    SolanaJsonRpcError(-32005, "node is behind", request_id=1),
]


@pytest.mark.parametrize("error", READ_ERRORS, ids=["transport", "node"])
async def test_retries_a_failed_first_read(
    desk: Desk, node: Node, monkeypatch: pytest.MonkeyPatch, error: Exception
) -> None:
    market = await desk.load(desk.maker)
    await change_meanwhile(desk)
    fail_next_read(monkeypatch, desk.chain, error)
    updates = start(market, node)

    await next_error(updates, type(error))
    await next_live(updates)
    await assert_fresh(market, desk)
    await updates.aclose()


@pytest.mark.parametrize("error", READ_ERRORS, ids=["transport", "node"])
async def test_reconnects_after_a_failed_read_of_a_new_account(
    desk: Desk, node: Node, monkeypatch: pytest.MonkeyPatch, error: Exception
) -> None:
    market = await desk.load(desk.maker)
    updates = start(market, node)
    await next_live(updates)
    batch = market.open_orders(asks=quotes("1.01"))

    fail_next_read(monkeypatch, desk.chain, error)
    desk.chain.send(batch, desk.maker)
    await node.publish()
    await next_error(updates, type(error))
    await next_live(updates)

    assert batch.orders[0] in market.orders
    await assert_fresh(market, desk)
    await updates.aclose()


async def test_forgets_an_order_closed_while_disconnected(desk: Desk, node: Node) -> None:
    order = await desk.open_orders(desk.maker, ["0.99"], [])
    market = await desk.load(desk.maker)
    updates = start(market, node)
    await next_live(updates)

    node.drop()
    await desk.cancel(order)
    await next_error(updates, ConnectionClosed)
    await next_live(updates)

    assert order not in market.orders
    await updates.aclose()


async def test_reads_a_tick_array_that_is_followed_again(desk: Desk, node: Node) -> None:
    own = await desk.load(desk.maker)
    desk.chain.send(own.cancel_orders(), desk.maker)
    market = await desk.load(desk.taker, depth=1)
    updates = start(market, node)
    await next_live(updates)
    before = set(market.tick_arrays)

    nearer = await desk.open_orders(desk.maker, ["0.995"], [])
    await node.publish()
    await desk.cancel(nearer)
    await node.publish()
    await next_live(updates)

    assert set(market.tick_arrays) == before
    await updates.aclose()


async def leave_by_break(updates: Updates) -> None:
    async for _ in updates:
        break


async def leave_by_close(updates: Updates) -> None:
    await next_live(updates)
    await updates.aclose()


@pytest.mark.parametrize("leave", [leave_by_break, leave_by_close])
async def test_leaves_nothing_behind(
    desk: Desk, node: Node, leave: Callable[[Updates], Awaitable[None]]
) -> None:
    market = await desk.load(desk.maker)
    tasks = asyncio.all_tasks()

    # Only this call holds the generator, so a break is enough to have it finalized.
    await leave(start(market, node))

    await until(lambda: not node.connections and asyncio.all_tasks() == tasks)


async def test_can_be_closed_while_disconnected(desk: Desk, node: Node) -> None:
    market = await desk.load(desk.maker)
    await node.stop()
    tasks = asyncio.all_tasks()
    updates = start(market, node)

    await next_error(updates, ConnectionRefusedError)
    await updates.aclose()

    assert asyncio.all_tasks() == tasks


@pytest.mark.parametrize("url", ["http://127.0.0.1:8900", "127.0.0.1:8900"])
async def test_rejects_an_invalid_url(desk: Desk, url: str) -> None:
    market = await desk.load(desk.maker)
    with pytest.raises(InvalidURI):
        await anext(watch(market, desk.chain.rpc, url))
