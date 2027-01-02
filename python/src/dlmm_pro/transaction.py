"""Transactions of the instructions that a market builds."""

from collections.abc import Sequence
from dataclasses import dataclass

from solders.address_lookup_table_account import AddressLookupTableAccount
from solders.compute_budget import set_compute_unit_limit, set_compute_unit_price
from solders.hash import Hash
from solders.instruction import Instruction
from solders.keypair import Keypair
from solders.message import MessageV0, MessageV1, TransactionConfig, to_bytes_versioned
from solders.pubkey import Pubkey
from solders.transaction import VersionedTransaction

from ._math import div_up
from .errors import InvalidParameterError, TransactionTooLargeError

MAX_V0_SIZE = 1_232
MAX_V1_SIZE = 4_096
MAX_V1_ADDRESSES = 64

_SIGNATURE_SIZE = 64
# What version 0 allows by default. In version 1 the default is 0.
_LOADED_ACCOUNTS_DATA_SIZE = 64 * 1024 * 1024


@dataclass(frozen=True, slots=True)
class Batch:
    """Instructions for one transaction. Batches of a market can be added to each other."""

    instructions: tuple[Instruction, ...] = ()
    signers: tuple[Keypair, ...] = ()
    """New keypairs that have to sign next to the owner."""
    orders: tuple[Pubkey, ...] = ()
    """The limit orders that the batch opens."""
    positions: tuple[Pubkey, ...] = ()
    """The positions that the batch opens."""
    max_spent_x: int = 0
    """The most that the instructions take out of the wallet, transfer fees included.

    What earlier instructions of the batch pay into it is not taken off.
    """
    max_spent_y: int = 0

    def __add__(self, other: "Batch") -> "Batch":
        return Batch(
            self.instructions + other.instructions,
            self.signers + other.signers,
            self.orders + other.orders,
            self.positions + other.positions,
            self.max_spent_x + other.max_spent_x,
            self.max_spent_y + other.max_spent_y,
        )


def build_message(
    batch: Batch,
    payer: Pubkey,
    blockhash: Hash,
    *,
    version: int | None = None,
    compute_unit_limit: int | None = None,
    priority_fee: int = 0,
    lookup_tables: Sequence[AddressLookupTableAccount] = (),
) -> MessageV0 | MessageV1:
    """Returns the message of a transaction, for a signer that is not a `Keypair`.

    `version` is 0 or 1. Without it the message is version 0 if it fits, and else version 1, which
    can be larger but takes no lookup tables. `priority_fee` is in lamports for the whole
    transaction. It needs a compute unit limit, and so does version 1.
    """
    if version not in {None, 0, 1}:
        raise InvalidParameterError(f"transaction version {version}")
    if priority_fee and not compute_unit_limit:
        raise InvalidParameterError("a priority fee needs a compute unit limit")
    if version != 1:
        message = _message_v0(
            batch, payer, blockhash, compute_unit_limit, priority_fee, lookup_tables
        )
        if (size := _transaction_size(message)) <= MAX_V0_SIZE:
            return message
        if version == 0:
            raise TransactionTooLargeError(f"{size} bytes do not fit in version 0")
    if not compute_unit_limit:
        raise InvalidParameterError("version 1 needs a compute unit limit")
    config = TransactionConfig(
        priority_fee=priority_fee or None,
        compute_unit_limit=compute_unit_limit,
        loaded_accounts_data_size_limit=_LOADED_ACCOUNTS_DATA_SIZE,
    )
    message_v1 = MessageV1.try_compile(payer, batch.instructions, blockhash, config)
    if (size := _transaction_size(message_v1)) > MAX_V1_SIZE:
        raise TransactionTooLargeError(f"{size} bytes do not fit in version 1")
    if (count := len(message_v1.account_keys)) > MAX_V1_ADDRESSES:
        raise TransactionTooLargeError(f"{count} addresses do not fit in version 1")
    return message_v1


def build_transaction(
    batch: Batch,
    signers: Sequence[Keypair],
    blockhash: Hash,
    *,
    version: int | None = None,
    compute_unit_limit: int | None = None,
    priority_fee: int = 0,
    lookup_tables: Sequence[AddressLookupTableAccount] = (),
) -> VersionedTransaction:
    """Returns a signed transaction. The first of the signers pays its fees.

    The keypairs in the batch sign too. See `build_message` for the options.
    """
    message = build_message(
        batch,
        signers[0].pubkey(),
        blockhash,
        version=version,
        compute_unit_limit=compute_unit_limit,
        priority_fee=priority_fee,
        lookup_tables=lookup_tables,
    )
    return VersionedTransaction(message, [*signers, *batch.signers])


def _message_v0(
    batch: Batch,
    payer: Pubkey,
    blockhash: Hash,
    compute_unit_limit: int | None,
    priority_fee: int,
    lookup_tables: Sequence[AddressLookupTableAccount],
) -> MessageV0:
    budget: list[Instruction] = []
    if compute_unit_limit:
        budget.append(set_compute_unit_limit(compute_unit_limit))
    if compute_unit_limit and priority_fee:
        # The price is in millionths of a lamport for each compute unit.
        budget.append(set_compute_unit_price(div_up(priority_fee * 1_000_000, compute_unit_limit)))
    return MessageV0.try_compile(payer, [*budget, *batch.instructions], lookup_tables, blockhash)


def _transaction_size(message: MessageV0 | MessageV1) -> int:
    signatures = message.header.num_required_signatures * _SIGNATURE_SIZE
    # Version 0 also has the count of the signatures.
    return isinstance(message, MessageV0) + signatures + len(to_bytes_versioned(message))
