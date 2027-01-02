"""Keeps liquidity on both sides of a price, and moves it when the price leaves its middle.

It only moves and closes the position that it opens, so one that a killed run left stays open.

RPC_URL=... WS_URL=... POOL=... KEYPAIR=~/wallet.json python examples/liquidity_ranges.py
"""

import asyncio
from contextlib import suppress
from decimal import Decimal

from common import OutcomeUnknownError, Settings, TransactionFailedError, fair_price, send
from solana.rpc.async_api import AsyncClient
from solders.pubkey import Pubkey

from dlmm_pro import Batch, LiquidityRange, Market, Position, watch

RANGES_PER_SIDE = 3
# How wide each range is, as a share of the price.
WIDTH = Decimal("0.005")
# How far the price moves before the liquidity follows.
MOVE_AT = Decimal("0.005")
# How much of each token to provide, over all ranges.
SHARE = Decimal("0.5")
# The least to provide in a range, in the smallest units of the token.
MIN_AMOUNT = 1_000


def ranges(market: Market, price: Decimal, position: Position | None) -> list[LiquidityRange]:
    """Returns ranges of token Y below the price and of token X above it.

    They share what is in the wallet and in the position that moves.
    """
    available = market.balances
    if position:
        available = available.plus(market.position_amounts(position))
    amount_x = int(available.x * SHARE / RANGES_PER_SIDE)
    amount_y = int(available.y * SHARE / RANGES_PER_SIDE)
    # A range with one token cannot reach over the price of the pool.
    below, above = min(price, market.price), max(price, market.price)
    result = []
    for number in range(RANGES_PER_SIDE):
        near, far = WIDTH * number, WIDTH * (number + 1)
        if amount_y >= MIN_AMOUNT:
            lower, upper = below * (1 - far), below * (1 - near)
            result.append(LiquidityRange(lower, upper, amount_y=amount_y))
        if amount_x >= MIN_AMOUNT:
            lower, upper = above * (1 + near), above * (1 + far)
            result.append(LiquidityRange(lower, upper, amount_x=amount_x))
    return result


async def provide(
    rpc: AsyncClient, market: Market, settings: Settings, opened: set[Pubkey]
) -> None:
    """Adds the positions that it opens to `opened`."""
    provided_at: Decimal | None = None
    sent = Batch()
    async for update in watch(market, rpc, settings.ws_url):
        if update.error:
            print(f"disconnected: {update.error!r}")
            continue
        # A position can only be moved once it has arrived.
        if not market.opening.isdisjoint(sent.positions):
            continue
        price = fair_price(market)
        if provided_at is not None and abs(price / provided_at - 1) < MOVE_AT:
            continue
        position = next((market.positions[key] for key in opened & market.positions.keys()), None)
        wanted = ranges(market, price, position)
        sent = market.move_position(position, wanted) if position else market.open_position(wanted)
        opened.update(sent.positions)
        try:
            await send(rpc, sent, settings.owner)
        except TransactionFailedError as error:
            print(f"not moved: {error}")
            sent = Batch()
            continue
        except OutcomeUnknownError as error:
            print(f"maybe moved: {error}")
            continue
        provided_at = price
        print(f"providing liquidity around {price:.6f}")


async def main() -> None:
    settings = Settings.from_environment()
    async with settings.connect() as rpc:
        market = await Market.load(rpc, settings.pool, settings.owner.pubkey())
        await send(rpc, market.setup_token_accounts(), settings.owner)
        opened: set[Pubkey] = set()
        try:
            await provide(rpc, market, settings, opened)
        finally:
            await market.refresh(rpc)
            for address in opened & market.positions.keys():
                position = market.positions[address]
                await send(rpc, market.close_position(position), settings.owner)


if __name__ == "__main__":
    with suppress(KeyboardInterrupt):
        asyncio.run(main())
