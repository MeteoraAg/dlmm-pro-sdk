"""Quotes a ladder of limit orders around a price, and replaces it when the price moves.

It cancels every limit order that the wallet has in the pool, also those it did not open.

RPC_URL=... WS_URL=... POOL=... KEYPAIR=~/wallet.json python examples/order_ladder.py
"""

import asyncio
from contextlib import suppress
from decimal import Decimal

from common import OutcomeUnknownError, Settings, TransactionFailedError, fair_price, send
from solana.rpc.async_api import AsyncClient

from dlmm_pro import Batch, Market, Quote, watch

LEVELS = 5
# How far the first level is from the price, and each level from the one before.
STEP = Decimal("0.001")
# How far the price moves before the quotes are replaced.
REQUOTE_AT = Decimal("0.0005")
# How much of each token to quote, over all levels.
SHARE = Decimal("0.5")
# The least to quote at a level, in whole tokens X.
MIN_SIZE = Decimal("0.001")


def ladder(market: Market, price: Decimal) -> tuple[list[Quote], list[Quote]]:
    """Returns bids and asks that share what the owner has of each token."""
    inventory = market.inventory()
    available = inventory.wallet.plus(inventory.orders)
    size_x = market.mint_x.from_atoms(available.x) * SHARE / LEVELS
    size_y = market.mint_y.from_atoms(available.y) * SHARE / LEVELS
    bids, asks = [], []
    for level in range(1, LEVELS + 1):
        bid = min(price * (1 - STEP * level), market.highest_bid)
        ask = max(price * (1 + STEP * level), market.lowest_ask)
        bids.append(Quote(bid, size_y / bid))
        asks.append(Quote(ask, size_x))
    return _large_enough(bids), _large_enough(asks)


def _large_enough(quotes: list[Quote]) -> list[Quote]:
    return [quote for quote in quotes if quote.size >= MIN_SIZE]


async def quote(rpc: AsyncClient, market: Market, settings: Settings) -> None:
    quoted_at: Decimal | None = None
    sent = Batch()
    async for update in watch(market, rpc, settings.ws_url):
        if update.error:
            print(f"disconnected: {update.error!r}")
            # Nobody knows where the price is now, so take the quotes down.
            await cancel(rpc, market, settings)
            quoted_at = None
            continue
        # An order can only be replaced once it has arrived.
        if not market.opening.isdisjoint(sent.orders):
            continue
        price = fair_price(market)
        if quoted_at is not None and abs(price / quoted_at - 1) < REQUOTE_AT:
            continue
        sent = market.replace_orders(*ladder(market, price))
        try:
            await send(rpc, sent, settings.owner)
        except TransactionFailedError as error:
            print(f"not quoted: {error}")
            sent = Batch()
            continue
        except OutcomeUnknownError as error:
            print(f"maybe quoted: {error}")
            continue
        quoted_at = price
        print(f"quoting around {price:.6f}")


async def cancel(rpc: AsyncClient, market: Market, settings: Settings) -> None:
    """Cancels each order in its own transaction, so that one that fails does not stop others."""
    results = await asyncio.gather(
        *(
            send(rpc, market.cancel_orders([order]), settings.owner)
            for order in market.orders.values()
        ),
        return_exceptions=True,
    )
    for result in results:
        if result is not None:
            print(f"not canceled: {result!r}")


async def main() -> None:
    settings = Settings.from_environment()
    async with settings.connect() as rpc:
        market = await Market.load(rpc, settings.pool, settings.owner.pubkey())
        await send(rpc, market.setup_token_accounts(), settings.owner)
        # A transaction has no room to replace many orders that an earlier run left.
        await cancel(rpc, market, settings)
        await market.refresh(rpc)
        try:
            await quote(rpc, market, settings)
        finally:
            await market.refresh(rpc)
            await cancel(rpc, market, settings)


if __name__ == "__main__":
    with suppress(KeyboardInterrupt):
        asyncio.run(main())
