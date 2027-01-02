import base64
import json
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from solders.instruction import Instruction
from solders.pubkey import Pubkey

from dlmm_pro._codec import Struct
from dlmm_pro.idl import constants, events, instructions, types
from dlmm_pro.idl.errors import ErrorCode

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parent
IDL = json.loads((REPO / "src/idl/dlmm-pro/dlmm_pro.json").read_text())


def key(seed: int) -> Pubkey:
    return Pubkey.from_bytes(bytes([seed]) * 32)


def generated() -> dict[str, bytes]:
    return {path.name: path.read_bytes() for path in (ROOT / "src/dlmm_pro/idl").glob("*.py")}


def test_the_generator_reproduces_the_files() -> None:
    before = generated()
    subprocess.run([sys.executable, str(ROOT / "generate.py")], check=True)
    assert generated() == before


def pool() -> types.Pool:
    return types.Pool(
        token_x_mint=key(1),
        token_y_mint=key(2),
        reserve_x=key(3),
        reserve_y=key(4),
        creator=key(5),
        fee_config=types.FeeConfig(
            base_fee=types.BaseFeeConfig(base_fee_mode=1, data=bytes(range(31))),
            dynamic_fee=types.DynamicFeeConfig(2, 3, 4, 5, 6, 7, 1),
        ),
        variable_fee=types.VariableFee(8, 9, 10, 11, 12),
        pool_partner=types.PoolPartner(key(6), 13, 14),
        liquidity=2**100,
        init_sqrt_price=15,
        sqrt_price=16,
        fee_growth_global_x=17,
        fee_growth_global_y=18,
        tick_array_bitmap=tuple(range(16)),
        activation_point=19,
        protocol_fee_x=20,
        protocol_fee_y=21,
        tick_current_id=-22,
        tick_spacing=23,
        pool_status=24,
        partner_fee_bps=25,
        pool_type=26,
        token_x_flag=27,
        token_y_flag=28,
        activation_type=29,
        collect_fee_mode=30,
        extensions=31,
        is_bitmap_extension_initialized=1,
    )


@pytest.mark.parametrize(
    "value",
    [
        pool(),
        types.PositionVesting(1, 2, 3, 4, 5, 1),
        types.TickArrayBitmapExtension(
            pool=key(1),
            positive_bitmap=tuple(tuple(range(row, row + 8)) for row in range(6)),
            negative_bitmap=tuple(tuple(range(row + 8, row + 16)) for row in range(6)),
        ),
        types.OpenLimitOrderParameters(
            is_ask_side=True,
            max_amount=1,
            relative_tick=None,
            ticks=(types.TickLimitOrderAmount(-1, 2),),
        ),
        types.OpenLimitOrderParameters(
            is_ask_side=False,
            max_amount=1,
            relative_tick=types.RelativeTick(-10, 10),
            ticks=(types.TickLimitOrderAmount(3, 4), types.TickLimitOrderAmount(5, 6)),
        ),
        types.RemainingAccountsInfo(
            slices=(types.RemainingAccountsSlice(types.AccountsType.TRANSFER_HOOK_Y, 3),)
        ),
    ],
)
def test_a_value_survives_encoding(value: Struct) -> None:
    assert type(value).decode(value.encode()) == value


def test_decode_event() -> None:
    event = events.EvtOpenLimitOrder(
        pool=key(1),
        owner=key(2),
        limit_order=key(3),
        nft_mint=key(4),
        is_ask_side=True,
        order_ages=(5, 6),
        referral=key(7),
        actual_tick_limit_order_amount=(types.TickLimitOrderAmount(-8, 9),),
    )
    tag = bytes.fromhex("e445a52e51cb9a1d")
    assert events.decode_event(tag + event.encode()) == event
    assert events.decode_event(event.encode()) is None
    assert events.decode_event(tag + bytes(8)) is None


def check_instruction(name: str, built: Instruction, given: dict[str, Pubkey]) -> None:
    (expected,) = [node for node in IDL["instructions"] if node["name"] == name]
    implied = {"event_authority": constants.EVENT_AUTHORITY, "program": constants.PROGRAM_ID}
    assert built.program_id == constants.PROGRAM_ID
    assert built.data[:8] == bytes(expected["discriminator"])
    for account, meta in zip(expected["accounts"], built.accounts, strict=True):
        account_name = account["name"]
        left_out = account.get("optional", False) and account_name not in given
        if "address" in account:
            pubkey = Pubkey.from_string(account["address"])
        elif left_out:
            pubkey = constants.PROGRAM_ID
        else:
            pubkey = implied.get(account_name) or given[account_name]
        assert meta.pubkey == pubkey, account_name
        assert meta.is_signer == (not left_out and account.get("signer", False)), account_name
        assert meta.is_writable == (not left_out and account.get("writable", False)), account_name


def required_accounts(name: str) -> dict[str, Pubkey]:
    (node,) = [node for node in IDL["instructions"] if node["name"] == name]
    return {
        account["name"]: key(index)
        for index, account in enumerate(node["accounts"], start=1)
        if not (
            "address" in account
            or account.get("optional")
            or account["name"] in ("event_authority", "program")
        )
    }


NO_HOOKS = types.RemainingAccountsInfo(slices=())


@pytest.mark.parametrize("with_optional", [False, True])
def test_open_limit_order(with_optional: bool) -> None:
    given: dict[str, Any] = required_accounts("open_limit_order")
    if with_optional:
        given |= {"tick_array_bitmap_extension": key(100), "referral": key(101)}
    parameters = types.OpenLimitOrderParameters(True, 5, None, [types.TickLimitOrderAmount(1, 5)])
    built = instructions.open_limit_order(
        **given, parameters=parameters, remaining_account_info=NO_HOOKS
    )
    check_instruction("open_limit_order", built, given)
    assert built.data[8:] == parameters.encode() + NO_HOOKS.encode()


@pytest.mark.parametrize("with_optional", [False, True])
def test_cancel_limit_order(with_optional: bool) -> None:
    given: dict[str, Any] = required_accounts("cancel_limit_order")
    if with_optional:
        given |= {"tick_array_bitmap_extension": key(100), "referral_token": key(101)}
    parameters = types.CancelLimitOrderParameters(tick_ids=[-1, 1], min_amount_x=2, min_amount_y=3)
    built = instructions.cancel_limit_order(
        **given, parameters=parameters, remaining_account_info=NO_HOOKS
    )
    check_instruction("cancel_limit_order", built, given)
    assert built.data[8:] == parameters.encode() + NO_HOOKS.encode()


def test_operator_instructions_are_left_out() -> None:
    for name in (
        "claim_protocol_fee2",
        "close_config",
        "close_operator_account",
        "create_dynamic_config",
        "create_operator_account",
        "create_static_config",
        "for_idl_type_generation_do_not_call",
        "initialize_circuit_breaker",
        "set_circuit_breaker",
        "set_pool_status",
        "update_partner_fee",
    ):
        assert not hasattr(instructions, name)


def test_a_pool_from_the_chain() -> None:
    quotes = json.loads((REPO / "go/dlmmpro/testdata/quotes.json").read_text())
    data = base64.b64decode(quotes["markets"][0]["pool"])
    decoded = types.Pool.decode(data)
    assert 0 < decoded.tick_spacing <= constants.MAX_TICK_SPACING
    assert abs(decoded.tick_current_id) < 1_000_000

    encoded = decoded.encode()
    padding = len(encoded) - 71
    assert encoded[:padding] == data[:padding]


def test_error_messages() -> None:
    assert [(code.value, code.message) for code in ErrorCode] == [
        (error["code"], error["msg"]) for error in IDL["errors"]
    ]
