# DLMM Pro Python SDK

Python SDK to make markets on Meteora's DLMM Pro program, built on
[solana-py](https://github.com/michaelhly/solana-py) and
[solders](https://github.com/kevinheavey/solders).

```bash
pip install dlmm-pro-sdk
```

It needs Python 3.11 or newer, and has type hints throughout.

A `Market` is a pool with the limit orders, positions and balances that your
wallet has in it. It reads the chain once and is then kept up to date over a
websocket, so quoting, pricing and building a transaction take no RPC calls and
less than a millisecond.

```python
import asyncio
from decimal import Decimal
from pathlib import Path

from dlmm_pro import Market, Quote, build_transaction
from solana.rpc.async_api import AsyncClient
from solana.rpc.commitment import Commitment
from solders.keypair import Keypair
from solders.pubkey import Pubkey

owner = Keypair.from_json(Path("wallet.json").read_text())
pool = Pubkey.from_string("...")


async def send(rpc, batch):
    latest = (await rpc.get_latest_blockhash()).value
    transaction = build_transaction(
        batch, [owner], latest.blockhash, compute_unit_limit=600_000, priority_fee=20_000
    )
    signature = (await rpc.send_transaction(transaction)).value
    confirmed = await rpc.confirm_transaction(
        signature, last_valid_block_height=latest.last_valid_block_height
    )
    status = confirmed.value[0]
    if status is not None and status.err is not None:
        raise RuntimeError(f"{signature} failed: {status.err}")


async def main():
    async with AsyncClient("https://...", commitment=Commitment.CONFIRMED) as rpc:
        market = await Market.load(rpc, pool, owner.pubkey())
        await send(rpc, market.setup_token_accounts())

        price = market.price
        bids = [
            Quote(price * Decimal("0.999"), Decimal(2)),
            Quote(price * Decimal("0.998"), Decimal(4)),
        ]
        asks = [
            Quote(price * Decimal("1.001"), Decimal(2)),
            Quote(price * Decimal("1.002"), Decimal(4)),
        ]
        await send(rpc, market.replace_orders(bids, asks))


asyncio.run(main())
```

The examples below use `rpc`, `market` and `send` from here.

Two bots that run are in
[examples](https://github.com/MeteoraAg/dlmm-pro-sdk/tree/main/python/examples):
`order_ladder.py` quotes with limit orders and `liquidity_ranges.py` with
liquidity. Both take a price from you, and have no strategy of their own.

## Units

- A price is a `Decimal`, in whole tokens Y for a whole token X.
- The size of a `Quote` is a `Decimal`, in whole tokens X for bids and asks.
- Every amount is an `int` in the smallest unit of its token. `Amounts` has one
  of each token. `market.mint_x.to_atoms(Decimal("1.5"))` and
  `market.mint_x.from_atoms(1_500_000)` convert.

## Live data

```python
from dlmm_pro import watch

async for update in watch(market, rpc, "wss://..."):
    if update.error:
        ...  # The connection broke, and the market is out of date.
        continue
    print(market.slot, market.price, market.balances)
```

`watch` subscribes to the pool, its tick arrays next to the price, and your
orders, positions and balances, and follows new ones. It yields after each
change and at least once a slot. What arrives while your code is busy is taken
in before the next yield, so you never work through old updates. After
the first change it waits until nothing has come for 20 ms, because a node sends
the accounts that a transaction changed one by one.

When the connection breaks or goes silent, it yields once with the error. That
is the moment to cancel your quotes if you price from the pool. It then
reconnects by itself and reads everything again.

With your own feed, such as Geyser, pass the updates to the market instead:

```python
market.apply(address, data, slot)
if market.missing():
    await market.fetch(rpc, market.accounts())
```

Pass all accounts that a transaction changed before you read the market.
`market.accounts()` returns what to subscribe to. It changes when the price
moves to other tick arrays and when you open something. `missing` returns the
accounts among them that were not read yet. Then fetch all of them: an order and
its tick array only fit together when they are from the same slot.

Call `await market.refresh(rpc)` now and then, for example once an epoch. It
also reads the mints, whose transfer fees can change, and finds orders and
positions that another program of yours opened.

## Limit orders

```python
batch = market.replace_orders(bids, asks)
```

This cancels your orders, closes them and opens new ones in one transaction, so
you are never without quotes. `open_orders` and `cancel_orders` do one of the
two. To replace or cancel only some of `market.orders`, pass them as `orders`.

It cancels the orders that have arrived in the market. Wait for those of your
last batch before you replace them, or both sets stay:

```python
if market.opening.isdisjoint(batch.orders):
    batch = market.replace_orders(bids, asks)
```

`market.opening` has what you built and has not arrived. An order that never
lands leaves it after about 2 minutes, when it no longer can. You do not have to
wait for one whose transaction failed.

- Bids are rounded down and asks up to the next tick of the pool, so a quote is
  never more aggressive than asked.
- Orders only rest. A bid above `market.highest_bid` or an ask below
  `market.lowest_ask` makes the transaction fail instead of trading. The same
  happens when the price reaches a quote before the transaction lands.
- With `max_drift=5` the quotes move along with the price by up to 5 tick
  spacings until the transaction lands.
- Each side becomes one order with up to 25 prices. For more, build a second
  transaction with `open_orders`.

What filled, and what it earned:

```python
for order in market.orders.values():
    for fill in market.fills(order):
        side = "ask" if fill.is_ask else "bid"
        print(
            side,
            market.tick_price(fill.tick_id),
            fill.filled,
            fill.unfilled,
            fill.received,
            fill.fees,
        )
```

Makers earn part of the trading fee. The proceeds stay in the order until it is
canceled, and `fill.payout` is what the cancel pays. An order that filled does
not turn into one on the other side.

## Liquidity in ranges

```python
from dlmm_pro import LiquidityRange

price = market.price
bid = LiquidityRange(price * Decimal("0.99"), price, amount_y=500_000_000)
ask = LiquidityRange(price, price * Decimal("1.01"), amount_x=3_000_000_000)
await send(rpc, market.open_position([bid, ask]))
```

A range below the price takes token Y and works like a bid, and one above it
takes token X and works like an ask. Liquidity trades both ways: what it bought
it sells again when the price comes back.

```python
position = next(iter(market.positions.values()))
await send(rpc, market.move_position(position, [bid, ask]))
await send(rpc, market.withdraw_liquidity(position, share_bps=5_000))
await send(rpc, market.claim(position))
await send(rpc, market.close_position(position))
```

`move_position` withdraws, claims and deposits into the new ranges in one
transaction. It costs less than replacing limit orders. If the price moves
before it lands, a deposit takes at most `slippage_bps` more of a token than
planned, and fails beyond that.

## Inventory

```python
inventory = market.inventory()
print(inventory.total, inventory.wallet, inventory.orders, inventory.positions)
```

It counts filled and unfilled parts of orders, liquidity at the current price,
and all fees that were not claimed yet. `market.position_amounts(position)` is
the part of one position.

## Swaps

```python
quote = market.quote_swap(1_000_000_000, swap_for_y=True, slippage_bps=10)
print(quote.amount_out, quote.min_amount_out)
await send(rpc, market.swap(quote))

quote = market.quote_partial_fill(
    1_000_000_000, swap_for_y=True, price_limit=market.price * Decimal("0.998"), slippage_bps=10_000
)
```

Quotes are exact to the smallest unit for the state that the market has.
`swap_for_y=True` sells token X. A partial fill stops at the price limit and
leaves the rest of the input in your wallet. Quotes reach as far as the tick
arrays that the market follows, 3 on each side. Pass `depth` to `Market.load`
for more.

`market.fee_rate` is the trading fee of a swap now, which can change with
volatility.

## Transactions

Builders return a `Batch` of instructions. Batches add up, to do several things
in one transaction:

```python
batch = market.swap(quote) + market.replace_orders(bids, asks)
```

`batch.orders` and `batch.positions` are the addresses of what it opens, and
`batch.max_spent_x` and `batch.max_spent_y` the most that it takes from your
wallet.

`build_transaction` signs it. It uses a version 0 transaction if that fits, and
else version 1, which can have 4,096 bytes and needs a `compute_unit_limit`.
`priority_fee` is in lamports for the whole transaction.

| Transaction                           | Compute units | Version |
| ------------------------------------- | ------------- | ------- |
| Replace both sides, 1 price on each   | 230,000       | 1       |
| Replace both sides, 10 prices on each | 290,000       | 1       |
| Replace both sides, 25 prices on each | 390,000       | 1       |
| Move a position with 4 ranges         | 120,000       | 0       |

A transaction can also run no more than 64 instructions, with those that the
program calls. Replacing both sides takes 50 to 60. When your prices are spread
over many tick arrays it takes more, and fails with
`MaxInstructionTraceLengthExceeded`. Then replace each side on its own:

```python
orders = market.orders.values()
market.replace_orders(bids, orders=[order for order in orders if not order.is_ask])
market.replace_orders(asks=asks, orders=[order for order in orders if order.is_ask])
```

For a signer that is not a solders `Keypair`, such as a custody service, sign
what `build_message` returns. The keypairs in `batch.signers` have to sign too.

Nothing is simulated or checked against the state of the pool first. The
program rejects what is not possible, and `dlmm_pro.idl.errors.ErrorCode` names
the error.

## Stop quoting

```python
await send(rpc, market.cancel_orders())
```

A transaction has room to cancel about six orders. With more, send one for each,
which also keeps one that fails from holding up the others:

```python
batches = [market.cancel_orders([order]) for order in market.orders.values()]
```

A second wallet can cancel your orders without holding the key to your funds.
Name it when you open them, and let another process sign with it. The tokens
always go to the owner:

```python
market.open_orders(bids, asks, cancel_delegate=watchdog.pubkey())
market.cancel_orders(delegate=watchdog.pubkey())
```

`market.is_enabled(ActionGroup.OPEN_LIMIT_ORDER)` tells if the program and the
pool accept new orders now. It works for every `ActionGroup`.

## Token accounts and SOL

`market.setup_token_accounts()` creates your token accounts for the pool, once.
The other builders expect them, which keeps transactions small.

For a pool with SOL, keep an amount wrapped. It is not wrapped and unwrapped in
each transaction:

```python
await send(rpc, market.setup_token_accounts() + market.wrap_sol(5_000_000_000))
```

`market.unwrap_sol()` turns all of it back and closes the account.

Accounts for the rewards of a pool are created when you claim.

Token 2022 tokens with a transfer fee or a transfer hook work. The amounts of
swaps and liquidity ranges include the transfer fee. For a limit order it comes
on top of the size, and `batch.max_spent_x` and `batch.max_spent_y` include it.

## Single instructions

`dlmm_pro.idl` is generated from the program's IDL. It has each instruction that
a user can sign, the accounts, the events with `decode_event`, and the errors,
for what the market has no method for, such as creating a pool:

```python
from dlmm_pro import Batch
from dlmm_pro.idl import instructions

batch = Batch((instructions.lock_permanent_position(...),))
```

## Development

```bash
uv sync
uv run pytest
uv run ruff check . && uv run ruff format --check . && uv run mypy
uv run generate.py
```

The tests run the program in LiteSVM, from `tests/fixtures` of the repository.
`generate.py` writes `src/dlmm_pro/idl` from the IDL of the TypeScript SDK.
