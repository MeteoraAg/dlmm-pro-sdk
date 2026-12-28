mod common;

use anchor_lang::error::ErrorCode;
use common::*;
use cpi_example::dlmm_pro::{
    self,
    error::DlmmProError,
    types::{FeeLimit, SwapPartialFillParameters},
};
use solana_signer::Signer;

fn assert_swaps_in_both_directions(market: &mut Market) {
    let user = market.funded_wallet(100 * TOKENS);
    let (token_x, token_y) = (market.token_x, market.token_y);

    for (input, output) in [(token_x, token_y), (token_y, token_x)] {
        let input_before = market.balance(&input, &user.pubkey());
        let output_before = market.balance(&output, &user.pubkey());

        let swap = market.swap(&user.pubkey(), (&input, &output), 10 * TOKENS, 9 * TOKENS);
        let metadata = market.send(swap, &[&user]).unwrap();

        let received = market.balance(&output, &user.pubkey()) - output_before;
        assert!(received >= 9 * TOKENS);
        assert_eq!(
            market.balance(&input, &user.pubkey()),
            input_before - 10 * TOKENS
        );
        assert_eq!(metadata.return_data.data, received.to_le_bytes());
    }
}

#[test]
fn swaps_and_returns_the_amount_received() {
    assert_swaps_in_both_directions(&mut Market::new());
}

#[test]
fn swaps_a_transfer_hook_mint() {
    let mut market = Market::with_transfer_hook();
    let token_x = market.token_x;
    let transfers = market.hook_count(&token_x);

    assert_swaps_in_both_directions(&mut market);

    assert_eq!(market.hook_count(&token_x), transfers + 2);
}

#[test]
fn partial_fill_stops_at_the_tick_limit() {
    let mut market = Market::new();
    let amount = 100_000 * TOKENS;
    let user = market.funded_wallet(amount);
    let (token_x, token_y) = (market.token_x, market.token_y);
    let (remaining_accounts_info, _) = market.transfer_hooks();

    let accounts = market.swap_accounts(&user.pubkey(), (&token_x, &token_y));
    let mut swap = instruction(
        cpi_example::ID,
        cpi_example::accounts::SwapPartialFill {
            pool: accounts.pool,
            pool_authority: accounts.pool_authority,
            tick_array_bitmap_extension: None,
            reserve_x: accounts.reserve_x,
            reserve_y: accounts.reserve_y,
            user_token_in: accounts.user_token_in,
            user_token_out: accounts.user_token_out,
            referral: None,
            token_x_mint: accounts.token_x_mint,
            token_y_mint: accounts.token_y_mint,
            oracle: accounts.oracle,
            user: accounts.user,
            token_x_program: accounts.token_x_program,
            token_y_program: accounts.token_y_program,
            memo_program: accounts.memo_program,
            dlmm_pro_event_authority: accounts.dlmm_pro_event_authority,
            dlmm_pro_program: accounts.dlmm_pro_program,
        },
        cpi_example::instruction::SwapPartialFill {
            parameters: SwapPartialFillParameters {
                input_amount: amount,
                minimum_output_amount: 0,
                tick_id_limit: Some(-100),
                fee_limit: FeeLimit {
                    max_transfer_fee_input_mint_bps: None,
                    max_transfer_fee_output_mint_bps: None,
                    max_trading_fee_numerator: None,
                },
            },
            remaining_accounts_info,
        },
    );
    swap.accounts.extend(market.swap_tick_arrays(&token_x));
    let metadata = market.send(swap, &[&user]).unwrap();

    let spent = amount - market.balance(&token_x, &user.pubkey());
    let received = market.balance(&token_y, &user.pubkey()) - amount;
    assert!(spent > 0 && spent < amount);
    assert!(received > 0);
    assert_eq!(metadata.return_data.data, received.to_le_bytes());
    assert!((-101..=-99).contains(&{ market.pool_state().tick_current_id }));
}

#[test]
fn swap_fails_below_the_minimum_amount_out() {
    let mut market = Market::new();
    let user = market.funded_wallet(100 * TOKENS);
    let (token_x, token_y) = (market.token_x, market.token_y);

    let swap = market.swap(
        &user.pubkey(),
        (&token_x, &token_y),
        10 * TOKENS,
        10 * TOKENS,
    );
    let failure = market.send(swap, &[&user]).unwrap_err();

    assert_custom_error(failure, DlmmProError::ExceededSlippage);
}

#[test]
fn swap_rejects_another_program_in_place_of_dlmm_pro() {
    let mut market = Market::new();
    let user = market.funded_wallet(100 * TOKENS);
    let (token_x, token_y) = (market.token_x, market.token_y);

    let mut swap = market.swap(&user.pubkey(), (&token_x, &token_y), 10 * TOKENS, 0);
    replace_account(&mut swap, dlmm_pro::ID, cpi_example::ID);
    let failure = market.send(swap, &[&user]).unwrap_err();

    assert_custom_error(failure, ErrorCode::InvalidProgramId);
}
