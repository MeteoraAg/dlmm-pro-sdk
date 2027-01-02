"""Integer math with the limits of the program."""

from .errors import InvalidParameterError, MathOverflowError

U64_MAX = 2**64 - 1
U128_MAX = 2**128 - 1
I128_MAX = 2**127 - 1
Q64 = 2**64
Q128 = 2**128


def div_up(numerator: int, denominator: int) -> int:
    return -(-numerator // denominator)


def u64(value: int) -> int:
    """Returns a result that has to fit in a u64."""
    if not 0 <= value <= U64_MAX:
        raise MathOverflowError(f"{value} does not fit in a u64")
    return value


def check_amount(name: str, value: int) -> None:
    if not 0 <= value <= U64_MAX:
        raise InvalidParameterError(f"{name} of {value} is not a u64")
