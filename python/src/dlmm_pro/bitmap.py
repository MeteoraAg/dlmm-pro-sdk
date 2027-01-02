"""The bitmaps that tell which tick arrays hold liquidity or limit orders."""

from collections.abc import Sequence

from .accounts import Pool
from .errors import InvalidParameterError
from .idl.constants import BITMAP_SIZE
from .idl.types import TickArrayBitmapExtension
from .tick import tick_array_index


def tick_arrays_ahead(
    pool: Pool, extension: TickArrayBitmapExtension | None, *, swap_for_y: bool
) -> list[int]:
    """Returns the tick arrays with liquidity or orders, in the order a swap crosses them.

    `extension` is None for a pool without one.
    """
    start = tick_array_index(pool.data.tick_current_id, pool.data.tick_spacing)
    indexes = [bit - BITMAP_SIZE for bit in _set_bits(pool.data.tick_array_bitmap)]
    if pool.data.is_bitmap_extension_initialized:
        if extension is None:
            raise InvalidParameterError(f"pool {pool.address} needs its bitmap extension")
        # The negative bitmaps count down from -513.
        for row, words in enumerate(extension.negative_bitmap, 1):
            indexes += [-row * BITMAP_SIZE - 1 - bit for bit in _set_bits(words)]
        for row, words in enumerate(extension.positive_bitmap, 1):
            indexes += [row * BITMAP_SIZE + bit for bit in _set_bits(words)]
    if swap_for_y:
        return sorted((index for index in indexes if index <= start), reverse=True)
    return sorted(index for index in indexes if index >= start)


def _set_bits(words: Sequence[int]) -> list[int]:
    return [
        64 * position + bit
        for position, word in enumerate(words)
        if word
        for bit in range(64)
        if word >> bit & 1
    ]
