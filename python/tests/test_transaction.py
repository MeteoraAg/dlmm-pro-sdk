from collections.abc import Sequence

import pytest
from solders.address_lookup_table_account import AddressLookupTableAccount
from solders.compute_budget import ID as COMPUTE_BUDGET_ID
from solders.hash import Hash
from solders.instruction import AccountMeta, Instruction
from solders.keypair import Keypair
from solders.message import MessageV0, MessageV1
from solders.pubkey import Pubkey

from dlmm_pro.errors import InvalidParameterError, TransactionTooLargeError
from dlmm_pro.transaction import (
    MAX_V0_SIZE,
    MAX_V1_SIZE,
    Batch,
    build_message,
    build_transaction,
)

BLOCKHASH = Hash.default()
PROGRAM = Pubkey.new_unique()
LIMIT = 200_000


def batch(size: int = 8, accounts: int = 0, addresses: list[Pubkey] | None = None) -> Batch:
    keys = addresses or [Pubkey.new_unique() for _ in range(accounts)]
    metas = [AccountMeta(key, is_signer=False, is_writable=True) for key in keys]
    return Batch((Instruction(PROGRAM, bytes(size), metas),))


def compile_message(
    of: Batch, version: int | None = None, lookup_tables: Sequence[AddressLookupTableAccount] = ()
) -> MessageV0 | MessageV1:
    return build_message(
        of,
        Pubkey.default(),
        BLOCKHASH,
        version=version,
        compute_unit_limit=LIMIT,
        lookup_tables=lookup_tables,
    )


def largest_data(version: int) -> int:
    """Returns the most instruction data with which a transaction of a version is built."""
    low, high = 0, MAX_V1_SIZE
    while low < high:
        middle = (low + high + 1) // 2
        try:
            compile_message(batch(middle), version=version)
        except TransactionTooLargeError:
            high = middle - 1
        else:
            low = middle
    return low


@pytest.mark.parametrize(("version", "limit"), [(0, MAX_V0_SIZE), (1, MAX_V1_SIZE)])
def test_the_largest_transaction_has_exactly_the_limit(version: int, limit: int) -> None:
    size = largest_data(version)
    transaction = build_transaction(
        batch(size), [Keypair()], BLOCKHASH, version=version, compute_unit_limit=LIMIT
    )
    assert len(bytes(transaction)) == limit


def test_a_transaction_is_version_0_while_it_fits() -> None:
    size = largest_data(0)
    assert isinstance(compile_message(batch(size)), MessageV0)
    assert isinstance(compile_message(batch(size + 1)), MessageV1)


@pytest.mark.parametrize(("version", "size"), [(0, MAX_V0_SIZE), (1, MAX_V1_SIZE), (None, 5_000)])
def test_too_large_a_batch_raises(version: int | None, size: int) -> None:
    with pytest.raises(TransactionTooLargeError):
        compile_message(batch(size), version)


def test_version_1_holds_64_addresses() -> None:
    # The payer and the program are the other two.
    compile_message(batch(accounts=62), version=1)
    with pytest.raises(TransactionTooLargeError):
        compile_message(batch(accounts=63), version=1)


def test_a_version_can_be_asked_for() -> None:
    assert isinstance(compile_message(batch(), version=0), MessageV0)
    assert isinstance(compile_message(batch(), version=1), MessageV1)


def test_an_unknown_version_raises() -> None:
    with pytest.raises(InvalidParameterError, match="version 2"):
        compile_message(batch(), version=2)


@pytest.mark.parametrize("version", [None, 0, 1])
def test_a_priority_fee_needs_a_compute_unit_limit(version: int | None) -> None:
    with pytest.raises(InvalidParameterError, match="compute unit limit"):
        build_message(batch(), Pubkey.default(), BLOCKHASH, version=version, priority_fee=1)


def test_version_1_needs_a_compute_unit_limit() -> None:
    with pytest.raises(InvalidParameterError, match="compute unit limit"):
        build_message(batch(), Pubkey.default(), BLOCKHASH, version=1)


def budget_values(message: MessageV0 | MessageV1) -> dict[int, int]:
    """Returns the value of each compute budget instruction, by its kind."""
    return {
        item.data[0]: int.from_bytes(item.data[1:], "little")
        for item in message.instructions
        if message.account_keys[item.program_id_index] == COMPUTE_BUDGET_ID
    }


@pytest.mark.parametrize(
    ("fee", "limit", "price"),
    [(1, 200_000, 5), (7, 300_000, 24), (5_000, 1_400_000, 3_572), (1, 1_400_000, 1)],
)
def test_the_compute_unit_price_pays_at_least_the_fee(fee: int, limit: int, price: int) -> None:
    message = build_message(
        batch(), Pubkey.default(), BLOCKHASH, compute_unit_limit=limit, priority_fee=fee
    )
    assert budget_values(message) == {2: limit, 3: price}
    assert price * limit >= fee * 1_000_000


def test_without_a_limit_there_is_no_compute_budget() -> None:
    assert not budget_values(build_message(batch(), Pubkey.default(), BLOCKHASH))


def test_version_1_carries_its_limits_and_the_fee_in_its_config() -> None:
    message = build_message(
        batch(), Pubkey.default(), BLOCKHASH, version=1, compute_unit_limit=300_000, priority_fee=7
    )
    assert isinstance(message, MessageV1)
    assert message.config.compute_unit_limit == 300_000
    assert message.config.loaded_accounts_data_size_limit == 64 * 1024 * 1024
    assert message.config.priority_fee == 7
    assert len(message.instructions) == 1


def test_lookup_tables_keep_a_transaction_in_version_0() -> None:
    addresses = [Pubkey.new_unique() for _ in range(40)]
    large = batch(addresses=addresses)
    table = AddressLookupTableAccount(Pubkey.new_unique(), addresses)
    assert isinstance(compile_message(large), MessageV1)
    message = compile_message(large, lookup_tables=[table])
    assert isinstance(message, MessageV0)
    assert len(message.address_table_lookups) == 1


@pytest.mark.parametrize("version", [0, 1])
def test_the_keypairs_of_a_batch_sign_too(version: int) -> None:
    payer, extra = Keypair(), Keypair()
    signed = Batch(
        (Instruction(PROGRAM, b"", [AccountMeta(extra.pubkey(), True, False)]),), (extra,)
    )
    transaction = build_transaction(
        signed, [payer], BLOCKHASH, version=version, compute_unit_limit=LIMIT
    )
    assert transaction.message.account_keys[:2] == [payer.pubkey(), extra.pubkey()]
    assert transaction.verify_with_results() == [True, True]


def test_batches_add_up() -> None:
    first = Batch(batch().instructions, (Keypair(),), (Pubkey.new_unique(),), (), 1, 2)
    second = Batch(batch().instructions, (Keypair(),), (), (Pubkey.new_unique(),), 10, 20)
    assert first + second == Batch(
        first.instructions + second.instructions,
        first.signers + second.signers,
        first.orders,
        second.positions,
        11,
        22,
    )
