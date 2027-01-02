"""The accounts that a Token 2022 transfer hook needs."""

from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from typing import TypeAlias

from solders.instruction import AccountMeta
from solders.pubkey import Pubkey

from ._codec import Reader
from .errors import AccountNotFoundError, DecodeError, InvalidParameterError
from .idl.constants import POOL_AUTHORITY
from .mint import Mint

ReadAccounts: TypeAlias = Callable[[Sequence[Pubkey]], Awaitable[Sequence[bytes | None]]]
"""Reads the data of accounts. It is None for one that does not exist."""

_EXECUTE_DISCRIMINATOR = bytes([105, 37, 101, 197, 75, 251, 102, 26])
_EXTERNAL_PDA = 128
# The 16 of a program address, less the bump.
_MAX_SEEDS = 15
_MAX_SEED_SIZE = 32


@dataclass(frozen=True, slots=True)
class Transfer:
    """A transfer between a wallet and the pool."""

    mint: Mint
    source: Pubkey
    destination: Pubkey
    authority: Pubkey
    vault: Pubkey
    """The pool's account, which is the source or the destination."""
    user: Pubkey
    """The owner of the other account. Either account can be missing until the transaction
    creates it."""


async def hook_accounts(read: ReadAccounts, transfer: Transfer) -> tuple[AccountMeta, ...]:
    """Returns the accounts that the mint's transfer hook needs, in order. Empty without a hook."""
    program = transfer.mint.hook_program
    if program is None:
        return ()
    seeds = [b"extra-account-metas", bytes(transfer.mint.address)]
    list_address = Pubkey.find_program_address(seeds, program)[0]
    (list_data,) = await read([list_address])
    if not list_data:
        return (_readonly(program),)
    resolver = _Resolver(read, transfer, program, list_address, list_data)
    extra = [await resolver.resolve(*entry) for entry in _entries(list_data)]
    return (*extra, _readonly(program), _readonly(list_address))


def _readonly(address: Pubkey) -> AccountMeta:
    return AccountMeta(address, is_signer=False, is_writable=False)


def _entries(data: bytes) -> tuple[tuple[int, bytes, bool, bool], ...]:
    """Returns the kind, configuration, signer and writable flags of each entry of the list."""
    reader = Reader(data)
    # The discriminator of the hook instruction and the length of the list.
    reader.take(8 + 4)
    return reader.vec(lambda: (reader.u8(), reader.take(32), reader.bool(), reader.bool()))


def _slice(data: bytes, offset: int, length: int) -> bytes:
    reader = Reader(data)
    reader.take(offset)
    return reader.take(length)


def _instruction_data(offset: int, length: int) -> bytes:
    # Only the discriminator is known, because the program works out the amount.
    if offset + length > len(_EXECUTE_DISCRIMINATOR):
        raise InvalidParameterError("an address depends on the transferred amount")
    return _slice(_EXECUTE_DISCRIMINATOR, offset, length)


def _new_token_account(mint: Pubkey, owner: Pubkey) -> bytes:
    """Returns the data of a token account that is yet to be created."""
    initialized = b"\x01"
    return (bytes(mint) + bytes(owner)).ljust(108, b"\0") + initialized.ljust(165 - 108, b"\0")


class _Resolver:
    """Works out the extra accounts of one transfer. Each can depend on those before it."""

    def __init__(
        self,
        read: ReadAccounts,
        transfer: Transfer,
        program: Pubkey,
        list_address: Pubkey,
        list_data: bytes,
    ) -> None:
        self._read = read
        self._transfer = transfer
        self._program = program
        mint = transfer.mint.address
        keys = (transfer.source, mint, transfer.destination, transfer.authority, list_address)
        self._metas = [_readonly(key) for key in keys]
        self._data = {mint: transfer.mint.data, list_address: list_data}

    async def resolve(self, kind: int, config: bytes, signer: bool, writable: bool) -> AccountMeta:
        address = await self._address(kind, config)
        # The hook cannot get more rights on an account than it already has.
        same = [meta for meta in self._metas if meta.pubkey == address]
        meta = AccountMeta(
            address,
            is_signer=signer and all(other.is_signer for other in same),
            is_writable=writable and all(other.is_writable for other in same),
        )
        self._metas.append(meta)
        return meta

    async def _address(self, kind: int, config: bytes) -> Pubkey:
        match kind:
            case 0:
                return Pubkey.from_bytes(config)
            case 1:
                return await self._pda(self._program, config)
            case 2:
                return Pubkey.from_bytes(await self._stored_address(config))
            case _ if kind >= _EXTERNAL_PDA:
                return await self._pda(self._key(kind - _EXTERNAL_PDA), config)
        raise DecodeError(f"unknown kind of account {kind}")

    async def _stored_address(self, config: bytes) -> bytes:
        match config[0]:
            case 1:
                return _instruction_data(config[1], 32)
            case 2:
                return await self._account_data(config[1], config[2], 32)
        raise DecodeError(f"unknown address source {config[0]}")

    async def _pda(self, program: Pubkey, config: bytes) -> Pubkey:
        seeds = await self._seeds(config)
        # solders panics on seeds that no address can have.
        if len(seeds) > _MAX_SEEDS or any(len(seed) > _MAX_SEED_SIZE for seed in seeds):
            raise DecodeError("the seeds are too many or too long for a program address")
        return Pubkey.find_program_address(seeds, program)[0]

    async def _seeds(self, config: bytes) -> list[bytes]:
        reader = Reader(config)
        seeds: list[bytes] = []
        while reader.rest() and (kind := reader.u8()):
            match kind:
                case 1:
                    seeds.append(reader.take(reader.u8()))
                case 2:
                    seeds.append(_instruction_data(reader.u8(), reader.u8()))
                case 3:
                    seeds.append(bytes(self._key(reader.u8())))
                case 4:
                    seeds.append(await self._account_data(reader.u8(), reader.u8(), reader.u8()))
                case _:
                    raise DecodeError(f"unknown kind of seed {kind}")
        return seeds

    def _key(self, index: int) -> Pubkey:
        if index >= len(self._metas):
            raise DecodeError(f"there is no account {index} before it")
        return self._metas[index].pubkey

    async def _account_data(self, index: int, offset: int, length: int) -> bytes:
        key = self._key(index)
        if key not in self._data:
            self._data[key] = await self._fetch(key)
        return _slice(self._data[key], offset, length)

    async def _fetch(self, key: Pubkey) -> bytes:
        (data,) = await self._read([key])
        if data:
            return data
        transfer = self._transfer
        if key == transfer.vault:
            return _new_token_account(transfer.mint.address, POOL_AUTHORITY)
        if key in (transfer.source, transfer.destination):
            return _new_token_account(transfer.mint.address, transfer.user)
        raise AccountNotFoundError(f"account {key} was not found")
