"""Mints, their transfer fees and token accounts."""

from collections.abc import Iterator
from dataclasses import dataclass
from decimal import Decimal
from typing import NamedTuple, Self

from solders.pubkey import Pubkey
from spl.token.constants import TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID

from ._codec import Reader
from ._math import U64_MAX, div_up, u64
from .errors import DecodeError, InvalidParameterError, MathOverflowError
from .idl.constants import MAX_BASIS_POINT

_DECIMALS_OFFSET = 44
_MINT_SIZE = 82
_EXTENSIONS_OFFSET = 166
_TRANSFER_FEE_EXTENSION = 1
_TRANSFER_HOOK_EXTENSION = 14
_ACCOUNT_AMOUNT_OFFSET = 64


class TransferFee(NamedTuple):
    """The fee that a Token 2022 mint keeps of every transfer."""

    basis_points: int = 0
    maximum: int = 0

    def charged(self, amount: int) -> int:
        """Returns the fee on a transfer."""
        return min(div_up(amount * self.basis_points, MAX_BASIS_POINT), self.maximum)

    def received(self, amount: int) -> int:
        """Returns what arrives of a transfer."""
        return amount - self.charged(amount)

    def sent(self, amount: int) -> int:
        """Returns what has to be sent for an amount to arrive."""
        if self.basis_points == 0 or amount == 0:
            return amount
        before_fee = amount + self.maximum
        if self.basis_points < MAX_BASIS_POINT:
            uncapped = div_up(amount * MAX_BASIS_POINT, MAX_BASIS_POINT - self.basis_points)
            before_fee = min(before_fee, uncapped)
        fee = self.charged(u64(before_fee))
        if self.charged(u64(amount + fee)) != fee:
            raise MathOverflowError(f"no transfer delivers exactly {amount}")
        return amount + fee


NO_TRANSFER_FEE = TransferFee()


@dataclass(frozen=True, slots=True)
class Mint:
    address: Pubkey
    program: Pubkey
    decimals: int
    data: bytes
    older_fee: TransferFee = NO_TRANSFER_FEE
    newer_fee: TransferFee = NO_TRANSFER_FEE
    newer_fee_epoch: int = 0
    hook_program: Pubkey | None = None

    @classmethod
    def decode(cls, address: Pubkey, owner: Pubkey, data: bytes) -> Self:
        if owner not in {TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID} or len(data) < _MINT_SIZE:
            raise DecodeError(f"{address} is not a mint")
        extensions = dict(_extensions(data))
        older = newer = NO_TRANSFER_FEE
        newer_epoch, hook_program = 0, None
        if fee := extensions.get(_TRANSFER_FEE_EXTENSION):
            reader = Reader(fee)
            # Two authorities and the fees that were not collected yet.
            reader.take(32 + 32 + 8)
            _, older = reader.u64(), _read_fee(reader)
            newer_epoch, newer = reader.u64(), _read_fee(reader)
        if hook := extensions.get(_TRANSFER_HOOK_EXTENSION):
            program = Pubkey.from_bytes(hook[32:64])
            hook_program = None if program == Pubkey.default() else program
        decimals = data[_DECIMALS_OFFSET]
        return cls(address, owner, decimals, data, older, newer, newer_epoch, hook_program)

    def transfer_fee(self, epoch: int) -> TransferFee:
        return self.newer_fee if epoch >= self.newer_fee_epoch else self.older_fee

    def to_atoms(self, amount: Decimal) -> int:
        """Returns an amount of whole tokens in the smallest unit, rounded down."""
        atoms = int(amount.scaleb(self.decimals))
        if amount < 0 or atoms > U64_MAX:
            raise InvalidParameterError(f"{amount} is not an amount of {self.address}")
        return atoms

    def from_atoms(self, atoms: int) -> Decimal:
        """Returns an amount of the smallest unit in whole tokens."""
        return Decimal(atoms).scaleb(-self.decimals)


def _read_fee(reader: Reader) -> TransferFee:
    maximum = reader.u64()
    return TransferFee(reader.u16(), maximum)


def _extensions(data: bytes) -> Iterator[tuple[int, bytes]]:
    reader = Reader(data[_EXTENSIONS_OFFSET:])
    while len(reader.rest()) >= 4 and (kind := reader.u16()):
        yield kind, reader.take(reader.u16())


def token_program(flag: int) -> Pubkey:
    """Returns the token program that a pool names with a flag."""
    return TOKEN_2022_PROGRAM_ID if flag else TOKEN_PROGRAM_ID


def token_amount(data: bytes) -> int:
    """Returns the balance in the data of a token account."""
    reader = Reader(data)
    reader.take(_ACCOUNT_AMOUNT_OFFSET)
    return reader.u64()
