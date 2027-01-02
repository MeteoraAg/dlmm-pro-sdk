import base64
import json
from functools import cache
from pathlib import Path
from typing import Any

from solders.clock import Clock
from solders.pubkey import Pubkey

from dlmm_pro.accounts import Pool
from dlmm_pro.errors import (
    InsufficientLiquidityError,
    InvalidParameterError,
    MathOverflowError,
    NothingFilledError,
    SwapDisabledError,
)
from dlmm_pro.idl import types

TESTDATA = Path(__file__).resolve().parents[2] / "go/dlmmpro/testdata"

ERRORS: dict[str, type[Exception]] = {
    "parameter": InvalidParameterError,
    "overflow": MathOverflowError,
    "liquidity": InsufficientLiquidityError,
    "disabled": SwapDisabledError,
    "nothing": NothingFilledError,
}


@cache
def load(name: str) -> Any:
    return json.loads((TESTDATA / name).read_text())


def b64(text: str) -> bytes:
    return base64.b64decode(text)


def key(seed: int) -> Pubkey:
    return Pubkey.from_bytes(bytes([seed]) * 32)


def clock(slot: int = 0, timestamp: int = 0, epoch: int = 0) -> Clock:
    return Clock(slot, 0, epoch, 0, timestamp)


def blank_pool() -> Pool:
    """A pool whose fields are all zero, to set the ones a case uses."""
    return Pool.decode(key(10), types.Pool.DISCRIMINATOR + bytes(2048))
