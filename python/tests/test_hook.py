from collections.abc import Sequence

import pytest
from solders.instruction import AccountMeta
from solders.pubkey import Pubkey
from spl.token.constants import TOKEN_2022_PROGRAM_ID

from dlmm_pro.errors import AccountNotFoundError, DecodeError, DlmmProError, InvalidParameterError
from dlmm_pro.hook import Transfer, hook_accounts
from dlmm_pro.idl.constants import POOL_AUTHORITY
from dlmm_pro.mint import Mint


def key(number: int) -> Pubkey:
    return Pubkey.from_bytes(bytes([number]) * 32)


HOOK, MINT, OWNER, OTHER, OTHER_PROGRAM = key(50), key(11), key(52), key(53), key(54)
WALLET, VAULT = key(60), key(61)
HOOK_PDA, ADDRESS_IN_DATA, EXTERNAL_PDA = 1, 2, 128
EXECUTE = bytes([105, 37, 101, 197, 75, 251, 102, 26])


def pda(program: Pubkey, *seeds: bytes) -> Pubkey:
    return Pubkey.find_program_address(list(seeds), program)[0]


LIST = pda(HOOK, b"extra-account-metas", bytes(MINT))


def meta(address: Pubkey, *, signer: bool = False, writable: bool = False) -> AccountMeta:
    return AccountMeta(address, is_signer=signer, is_writable=writable)


def entry(
    kind: int = 0, config: bytes = b"", *, signer: bool = False, writable: bool = False
) -> bytes:
    return bytes([kind]) + config.ljust(32, b"\0") + bytes([signer, writable])


def meta_list(*entries: bytes) -> bytes:
    return bytes(12) + len(entries).to_bytes(4, "little") + b"".join(entries)


def literal_seed(seed: bytes) -> bytes:
    return bytes([1, len(seed)]) + seed


def data_seed(offset: int, length: int) -> bytes:
    return bytes([2, offset, length])


def key_seed(index: int) -> bytes:
    return bytes([3, index])


def account_seed(index: int, offset: int, length: int) -> bytes:
    return bytes([4, index, offset, length])


def hook_mint(hook: Pubkey) -> Mint:
    """A Token 2022 mint with a transfer hook. A default hook is one that was taken off."""
    base = bytes(44) + bytes([6, 1]) + bytes(36)
    extension = (14).to_bytes(2, "little") + (64).to_bytes(2, "little") + bytes(32) + bytes(hook)
    return Mint.decode(MINT, TOKEN_2022_PROGRAM_ID, base.ljust(165, b"\0") + b"\x01" + extension)


class Accounts:
    def __init__(self, data: dict[Pubkey, bytes]) -> None:
        self.data = data
        self.reads: list[Pubkey] = []

    async def __call__(self, addresses: Sequence[Pubkey]) -> list[bytes | None]:
        self.reads += addresses
        return [self.data.get(address) for address in addresses]


def transfer(*, sell: bool = False, hook: Pubkey = HOOK) -> Transfer:
    """Selling sends the token to the vault, and buying receives it."""
    source, destination = (WALLET, VAULT) if sell else (VAULT, WALLET)
    authority = OWNER if sell else POOL_AUTHORITY
    return Transfer(hook_mint(hook), source, destination, authority, VAULT, OWNER)


# The accounts before the extra ones: 0 source, 1 mint, 2 destination, 3 authority, 4 the list.
@pytest.mark.parametrize(
    ("sell", "exists", "entries", "want"),
    [
        pytest.param(False, False, [], [], id="no entries"),
        pytest.param(
            False,
            False,
            [
                entry(config=bytes(OTHER), writable=True),
                entry(config=bytes(OTHER_PROGRAM), signer=True),
            ],
            [meta(OTHER, writable=True), meta(OTHER_PROGRAM, signer=True)],
            id="literal addresses",
        ),
        pytest.param(
            False,
            False,
            [entry(HOOK_PDA, literal_seed(b"counter") + key_seed(1), writable=True)],
            [meta(pda(HOOK, b"counter", bytes(MINT)), writable=True)],
            id="PDA of the hook",
        ),
        pytest.param(
            False,
            False,
            [entry(HOOK_PDA, data_seed(0, 8))],
            [meta(pda(HOOK, EXECUTE))],
            id="PDA from the instruction",
        ),
        pytest.param(
            False,
            False,
            [entry(config=bytes(OTHER_PROGRAM)), entry(EXTERNAL_PDA + 5, key_seed(5))],
            [meta(OTHER_PROGRAM), meta(pda(OTHER_PROGRAM, bytes(OTHER_PROGRAM)))],
            id="PDA of another program, from an entry before it",
        ),
        pytest.param(
            True,
            True,
            [entry(HOOK_PDA, account_seed(0, 32, 32))],
            [meta(pda(HOOK, bytes(OWNER)))],
            id="owner of the source",
        ),
        pytest.param(
            True,
            False,
            [entry(HOOK_PDA, account_seed(0, 32, 32))],
            [meta(pda(HOOK, bytes(OWNER)))],
            id="owner of a source that does not exist",
        ),
        pytest.param(
            False,
            False,
            [entry(HOOK_PDA, account_seed(2, 32, 32))],
            [meta(pda(HOOK, bytes(OWNER)))],
            id="owner of a destination that does not exist",
        ),
        pytest.param(
            True,
            False,
            [entry(HOOK_PDA, account_seed(2, 32, 32))],
            [meta(pda(HOOK, bytes(POOL_AUTHORITY)))],
            id="owner of a vault that does not exist",
        ),
        pytest.param(
            False,
            False,
            [entry(HOOK_PDA, account_seed(2, 0, 32) + account_seed(2, 108, 1))],
            [meta(pda(HOOK, bytes(MINT), b"\x01"))],
            id="mint and state of a made up account",
        ),
        pytest.param(
            True,
            True,
            [entry(ADDRESS_IN_DATA, bytes([2, 0, 32]))],
            [meta(OWNER)],
            id="address in an account",
        ),
        pytest.param(
            False,
            False,
            [entry(config=bytes(MINT), signer=True, writable=True)],
            [meta(MINT)],
            id="mint as writable and signer",
        ),
        pytest.param(
            False,
            False,
            [entry(config=bytes(OTHER), writable=True), entry(config=bytes(OTHER), signer=True)],
            [meta(OTHER, writable=True), meta(OTHER)],
            id="an earlier entry limits a later one",
        ),
    ],
)
async def test_hook_accounts(
    sell: bool, exists: bool, entries: list[bytes], want: list[AccountMeta]
) -> None:
    data = {LIST: meta_list(*entries)}
    if exists:
        data[WALLET] = (bytes(MINT) + bytes(OWNER)).ljust(165, b"\0")
    got = await hook_accounts(Accounts(data), transfer(sell=sell))
    assert got == (*want, meta(HOOK), meta(LIST))


async def test_address_in_instruction_data_is_refused() -> None:
    read = Accounts({LIST: meta_list(entry(ADDRESS_IN_DATA, bytes([1, 0])))})
    with pytest.raises(InvalidParameterError, match="transferred amount"):
        await hook_accounts(read, transfer())


async def test_an_account_is_read_once() -> None:
    seeds = account_seed(0, 32, 32)
    read = Accounts({LIST: meta_list(entry(HOOK_PDA, seeds), entry(HOOK_PDA, seeds))})
    await hook_accounts(read, transfer(sell=True))
    assert read.reads == [LIST, WALLET]


async def test_without_hook() -> None:
    read = Accounts({})
    assert await hook_accounts(read, transfer(hook=Pubkey.default())) == ()
    assert read.reads == []


async def test_without_list() -> None:
    assert await hook_accounts(Accounts({}), transfer()) == (meta(HOOK),)


@pytest.mark.parametrize(
    ("data", "error", "message"),
    [
        pytest.param(
            meta_list(entry(HOOK_PDA, data_seed(8, 8))),
            InvalidParameterError,
            "transferred amount",
            id="seed from the amount",
        ),
        pytest.param(
            meta_list(entry(HOOK_PDA, key_seed(5))),
            DecodeError,
            "no account 5",
            id="address from a later entry",
        ),
        pytest.param(
            meta_list(entry(EXTERNAL_PDA + 5)),
            DecodeError,
            "no account 5",
            id="program from a later entry",
        ),
        pytest.param(
            meta_list(entry(HOOK_PDA, bytes([9]))), DecodeError, "seed 9", id="unknown seed"
        ),
        pytest.param(
            meta_list(entry(ADDRESS_IN_DATA, bytes([3]))),
            DecodeError,
            "source 3",
            id="unknown source",
        ),
        pytest.param(meta_list(entry(3)), DecodeError, "account 3", id="unknown entry"),
        pytest.param(bytes(15), DecodeError, "too few", id="short header"),
        pytest.param(meta_list(entry())[:40], DecodeError, "too few", id="short list"),
        pytest.param(
            meta_list(entry(HOOK_PDA, literal_seed(bytes(28)) + bytes([1, 1]))),
            DecodeError,
            "too few",
            id="seed past the configuration",
        ),
        pytest.param(
            meta_list(entry(HOOK_PDA, account_seed(1, 250, 32))),
            DecodeError,
            "too few",
            id="past the end of an account",
        ),
        pytest.param(
            meta_list(entry(HOOK_PDA, account_seed(1, 0, 33))),
            DecodeError,
            "too long",
            id="seed too long",
        ),
        pytest.param(
            meta_list(entry(HOOK_PDA, key_seed(0) * 16)), DecodeError, "too many", id="many seeds"
        ),
        pytest.param(
            meta_list(entry(config=bytes(key(57))), entry(HOOK_PDA, account_seed(5, 0, 32))),
            AccountNotFoundError,
            str(key(57)),
            id="data of an account that is not there",
        ),
    ],
)
async def test_refused(data: bytes, error: type[DlmmProError], message: str) -> None:
    with pytest.raises(error, match=message):
        await hook_accounts(Accounts({LIST: data}), transfer())
