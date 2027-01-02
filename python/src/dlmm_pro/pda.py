"""Addresses of the program's accounts."""

from functools import lru_cache

from solders.pubkey import Pubkey

from .idl.constants import ASSOCIATED_TOKEN_PROGRAM_ID, PROGRAM_ID, TOKEN_2022_PROGRAM_ID


def find_tick_array_address(pool: Pubkey, index: int) -> Pubkey:
    """Returns the address of a pool's tick array. See `tick_array_index`."""
    return _find(b"tick_array", bytes(pool), index.to_bytes(4, "little", signed=True))


def find_bitmap_extension_address(pool: Pubkey) -> Pubkey:
    """Returns the address of the bitmap of a pool's outer tick arrays."""
    return _find(b"bitmap", bytes(pool))


def find_oracle_address(pool: Pubkey) -> Pubkey:
    return _find(b"oracle", bytes(pool))


def find_position_address(nft_mint: Pubkey) -> Pubkey:
    return _find(b"position", bytes(nft_mint))


def find_limit_order_address(nft_mint: Pubkey) -> Pubkey:
    return _find(b"limit_order", bytes(nft_mint))


def find_nft_account(owner: Pubkey, nft_mint: Pubkey) -> Pubkey:
    """Returns the token account in which an owner holds the NFT of a position or an order.

    The owner can have moved it to another one.
    """
    return find_token_account(owner, nft_mint, TOKEN_2022_PROGRAM_ID)


@lru_cache(maxsize=4096)
def find_token_account(owner: Pubkey, mint: Pubkey, token_program: Pubkey) -> Pubkey:
    """Returns the associated token account of an owner."""
    seeds = [bytes(owner), bytes(token_program), bytes(mint)]
    return Pubkey.find_program_address(seeds, ASSOCIATED_TOKEN_PROGRAM_ID)[0]


@lru_cache(maxsize=4096)
def _find(*seeds: bytes) -> Pubkey:
    return Pubkey.find_program_address(list(seeds), PROGRAM_ID)[0]
