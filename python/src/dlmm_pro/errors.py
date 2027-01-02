"""What the SDK raises."""


class DlmmProError(Exception):
    """The base of the errors of this SDK."""


class InvalidParameterError(DlmmProError, ValueError):
    """An argument that the program would reject."""


class AccountNotFoundError(DlmmProError, LookupError):
    """An account that does not exist or was not read."""


class DecodeError(DlmmProError, ValueError):
    """Account data that is not what it was read as."""


class SwapDisabledError(DlmmProError):
    """The pool does not take swaps from this wallet now."""


class InsufficientLiquidityError(DlmmProError):
    """The tick arrays that were read cannot fill the swap."""


class NothingFilledError(DlmmProError):
    """A partial fill that would use none of its input."""


class MathOverflowError(DlmmProError, ArithmeticError):
    """A result that the program could not hold."""


class TransactionTooLargeError(DlmmProError, ValueError):
    """Instructions that do not fit in one transaction."""
