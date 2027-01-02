"""Reads of accounts through solana-py."""

import asyncio
from collections.abc import Collection
from typing import NamedTuple

from solana.rpc.async_api import AsyncClient
from solana.rpc.commitment import Commitment
from solana.rpc.models import TokenAccountOpts
from solders.pubkey import Pubkey

from .idl.constants import TOKEN_2022_PROGRAM_ID
from .mint import token_amount

_MAX_ACCOUNTS = 100


class RawAccount(NamedTuple):
    address: Pubkey
    data: bytes
    """Empty if the account does not exist."""
    owner: Pubkey
    slot: int


async def read_accounts(
    rpc: AsyncClient, addresses: Collection[Pubkey], commitment: Commitment
) -> list[RawAccount]:
    ordered = list(addresses)
    chunks = [ordered[i : i + _MAX_ACCOUNTS] for i in range(0, len(ordered), _MAX_ACCOUNTS)]
    responses = await asyncio.gather(
        *(rpc.get_multiple_accounts(chunk, commitment) for chunk in chunks)
    )
    return [
        RawAccount(
            address,
            account.data if account else b"",
            account.owner if account else Pubkey.default(),
            response.context.slot,
        )
        for chunk, response in zip(chunks, responses, strict=True)
        for address, account in zip(chunk, response.value, strict=True)
    ]


async def read_nft_mints(rpc: AsyncClient, owner: Pubkey, commitment: Commitment) -> list[Pubkey]:
    """Returns the mints of which an owner holds one token."""
    response = await rpc.get_token_accounts_by_owner(
        owner, TokenAccountOpts(program_id=TOKEN_2022_PROGRAM_ID), commitment
    )
    return [
        Pubkey.from_bytes(keyed.account.data[:32])
        for keyed in response.value
        if token_amount(keyed.account.data) == 1
    ]
