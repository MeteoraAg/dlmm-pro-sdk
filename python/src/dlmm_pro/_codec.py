"""The byte layout of accounts, arguments and events."""

import builtins
from collections.abc import Callable, Sequence
from typing import ClassVar, Self, TypeVar

from solders.pubkey import Pubkey

from .errors import DecodeError, InvalidParameterError

T = TypeVar("T")


class Reader:
    """Reads values one after the other."""

    __slots__ = ("_data", "offset")

    def __init__(self, data: bytes) -> None:
        self._data = data
        self.offset = 0

    def take(self, size: int) -> bytes:
        end = self.offset + size
        if end > len(self._data):
            raise DecodeError(f"{len(self._data)} bytes are too few")
        value = self._data[self.offset : end]
        self.offset = end
        return value

    def rest(self) -> bytes:
        return self._data[self.offset :]

    def u8(self) -> int:
        return self.take(1)[0]

    def u16(self) -> int:
        return int.from_bytes(self.take(2), "little")

    def u32(self) -> int:
        return int.from_bytes(self.take(4), "little")

    def u64(self) -> int:
        return int.from_bytes(self.take(8), "little")

    def u128(self) -> int:
        return int.from_bytes(self.take(16), "little")

    def i32(self) -> int:
        return int.from_bytes(self.take(4), "little", signed=True)

    def bool(self) -> bool:
        return self.take(1) != b"\0"

    def pubkey(self) -> Pubkey:
        return Pubkey.from_bytes(self.take(32))

    def bytes(self) -> bytes:
        return self.take(self.u32())

    def option(self, read: Callable[[], T]) -> T | None:
        return read() if self.bool() else None

    def array(self, read: Callable[[], T], length: int) -> tuple[T, ...]:
        return tuple(read() for _ in range(length))

    def vec(self, read: Callable[[], T]) -> tuple[T, ...]:
        return self.array(read, self.u32())


class Writer:
    """Collects values one after the other."""

    __slots__ = ("data",)

    def __init__(self) -> None:
        self.data = bytearray()

    def _integer(self, value: int, size: int, *, signed: bool = False) -> None:
        try:
            self.data += value.to_bytes(size, "little", signed=signed)
        except OverflowError:
            kind = "i" if signed else "u"
            raise InvalidParameterError(f"{value} does not fit in a {kind}{8 * size}") from None

    def u8(self, value: int) -> None:
        self._integer(value, 1)

    def u16(self, value: int) -> None:
        self._integer(value, 2)

    def u32(self, value: int) -> None:
        self._integer(value, 4)

    def u64(self, value: int) -> None:
        self._integer(value, 8)

    def u128(self, value: int) -> None:
        self._integer(value, 16)

    def i32(self, value: int) -> None:
        self._integer(value, 4, signed=True)

    def bool(self, value: bool) -> None:
        self.data.append(value)

    def pubkey(self, value: Pubkey) -> None:
        self.data += bytes(value)

    def bytes(self, value: bytes) -> None:
        self.u32(len(value))
        self.data += value

    def fixed(self, value: builtins.bytes, size: int) -> None:
        if len(value) != size:
            raise InvalidParameterError(f"{len(value)} bytes where the layout has {size}")
        self.data += value

    def option(self, write: Callable[[T], None], value: T | None) -> None:
        self.bool(value is not None)
        if value is not None:
            write(value)

    def array(self, write: Callable[[T], None], values: Sequence[T], length: int) -> None:
        if len(values) != length:
            raise InvalidParameterError(f"{len(values)} values where the layout has {length}")
        for value in values:
            write(value)

    def vec(self, write: Callable[[T], None], values: Sequence[T]) -> None:
        self.u32(len(values))
        self.array(write, values, len(values))


class Struct:
    """A type of the program."""

    __slots__ = ()

    @classmethod
    def read(cls, reader: Reader) -> Self:
        raise NotImplementedError

    def write(self, writer: Writer) -> None:
        raise NotImplementedError

    @classmethod
    def decode(cls, data: bytes) -> Self:
        return cls.read(Reader(data))

    def encode(self) -> bytes:
        writer = Writer()
        self.write(writer)
        return bytes(writer.data)


class Tagged(Struct):
    """An account or an event, which starts with its discriminator."""

    __slots__ = ()

    DISCRIMINATOR: ClassVar[bytes]

    @classmethod
    def split(cls, data: bytes) -> tuple[Self, bytes]:
        """Decodes the fields, and returns them with the data after them."""
        reader = Reader(data)
        if reader.take(8) != cls.DISCRIMINATOR:
            raise DecodeError(f"the data is not of a {cls.__name__}")
        return cls.read(reader), reader.rest()

    @classmethod
    def decode(cls, data: bytes) -> Self:
        return cls.split(data)[0]

    def encode(self) -> bytes:
        return self.DISCRIMINATOR + super().encode()
