"""What the example bots share: their settings, and how they send a transaction."""

import os
from dataclasses import dataclass
from decimal import Decimal
from pathlib import Path

from solana.exceptions import SolanaRpcException
from solana.rpc.async_api import AsyncClient
from solana.rpc.commitment import Commitment
from solana.rpc.core import RPCException, TransactionExpiredBlockheightExceededError
from solders.keypair import Keypair
from solders.pubkey import Pubkey

from dlmm_pro import Batch, Market, build_transaction

COMPUTE_UNIT_LIMIT = 600_000
PRIORITY_FEE = 20_000


@dataclass(frozen=True)
class Settings:
    rpc_url: str
    ws_url: str
    pool: Pubkey
    owner: Keypair

    @classmethod
    def from_environment(cls) -> "Settings":
        return cls(
            rpc_url=os.environ["RPC_URL"],
            ws_url=os.environ["WS_URL"],
            pool=Pubkey.from_string(os.environ["POOL"]),
            owner=Keypair.from_json(Path(os.environ["KEYPAIR"]).expanduser().read_text()),
        )

    def connect(self) -> AsyncClient:
        return AsyncClient(self.rpc_url, commitment=Commitment.CONFIRMED)


class TransactionFailedError(Exception):
    """A transaction did not go through, and cannot any more."""


class OutcomeUnknownError(Exception):
    """A transaction may have landed, or may still."""


async def send(rpc: AsyncClient, batch: Batch, owner: Keypair) -> None:
    """Sends a transaction and waits until it is confirmed."""
    latest = (await rpc.get_latest_blockhash()).value
    transaction = build_transaction(
        batch,
        [owner],
        latest.blockhash,
        compute_unit_limit=COMPUTE_UNIT_LIMIT,
        priority_fee=PRIORITY_FEE,
    )
    try:
        signature = (await rpc.send_transaction(transaction)).value
    except RPCException as error:
        raise TransactionFailedError(str(error)) from error
    except SolanaRpcException as error:
        raise OutcomeUnknownError(str(error)) from error
    try:
        confirmed = await rpc.confirm_transaction(
            signature, last_valid_block_height=latest.last_valid_block_height
        )
    except TransactionExpiredBlockheightExceededError as error:
        raise TransactionFailedError(f"{signature} expired") from error
    except (SolanaRpcException, RPCException) as error:
        raise OutcomeUnknownError(f"{signature}: {error}") from error
    status = confirmed.value[0]
    if status is not None and status.err is not None:
        raise TransactionFailedError(f"{signature}: {status.err}")


def fair_price(market: Market) -> Decimal:
    """Returns the price to quote around. Put the price of your own model or feed here."""
    return market.price
