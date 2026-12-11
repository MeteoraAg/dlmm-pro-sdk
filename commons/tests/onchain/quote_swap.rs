//! Quote-vs-execution parity: set up a pool in LiteSVM with the real program
//! binary, quote with `quote_exact_in` or `quote_partial_fill`, execute `swap`
//! or `swap_partial_fill`, and assert the quote matches what the program did.

use crate::common::*;
use anchor_lang::solana_program::pubkey::Pubkey;
use dlmm_pro_commons::dlmm_pro::types;
use dlmm_pro_commons::*;

const EXTENSION_TICK: i32 = 65536;
const EXTENSION_SEED_DEPOSITS: [(usize, u64, u64); 2] =
    [(0, 10_000_000, 10_000_000), (1, 0, 200_000_000)];

fn seeded_extension_pool() -> (Market, Pubkey) {
    let mut market = create_funded_market();
    let pool = initialize_static_pool(
        &mut market,
        None,
        get_sqrt_price_from_tick_id(EXTENSION_TICK),
    );
    // Pool init creates the bitmap extension: the initial tick overflows the
    // pool's internal bitmap.
    seed_liquidity(
        &mut market,
        pool,
        &seed_ranges(EXTENSION_TICK),
        Some(derive_tick_array_bitmap_extension(pool)),
        &EXTENSION_SEED_DEPOSITS,
    );
    (market, pool)
}

#[test]
fn quote_exact_in_matches_onchain_swap_across_tick_arrays() {
    let mut market = create_funded_market();
    let pool = initialize_static_pool(&mut market, None, SQRT_PRICE_ONE);
    seed_liquidity(&mut market, pool, &seed_ranges(0), None, &SEED_DEPOSITS);

    assert_quote_matches_execution(&mut market, pool, 50_000, true);
    assert_quote_matches_execution(&mut market, pool, 30_000, false);
    assert_quote_matches_execution(&mut market, pool, 1_234, true);
}

#[test]
fn quote_exact_in_matches_onchain_swap_with_liquidity_mining() {
    let mut market = create_funded_market();
    let pool = initialize_mining_pool(&mut market);
    seed_liquidity(&mut market, pool, &seed_ranges(0), None, &SEED_DEPOSITS);

    assert_quote_matches_execution(&mut market, pool, 50_000, true);
    assert_quote_matches_execution(&mut market, pool, 30_000, false);
}

#[test]
fn quote_exact_in_matches_onchain_swap_across_dynamic_fee_regimes() {
    const FILTER_PERIOD: u16 = 30;
    const DECAY_PERIOD: u16 = 600;
    let mut market = create_funded_market();
    let pool = initialize_static_pool(
        &mut market,
        Some(types::DynamicFeeParameters {
            max_volatility_accumulator: 350_000,
            variable_fee_control: 2_000_000,
            filter_period: FILTER_PERIOD,
            decay_period: DECAY_PERIOD,
            reduction_factor: 5_000,
            min_delta_tick_for_significant_swap: 4,
        }),
        SQRT_PRICE_ONE,
    );
    seed_liquidity(&mut market, pool, &seed_ranges(0), None, &SEED_DEPOSITS);
    let variable_fee = |market: &Market| load_pool(market, pool).pool.variable_fee;

    // Same second: the first swap anchors the reference, the second is high
    // frequency and leaves it alone.
    assert_quote_matches_execution(&mut market, pool, 50_000, true);
    let anchored = variable_fee(&market);
    assert_quote_matches_execution(&mut market, pool, 20_000, true);
    let high = variable_fee(&market);
    assert!(high.volatility_accumulator > 0);
    assert_eq!(high.sqrt_price_reference, anchored.sqrt_price_reference);
    assert_eq!(
        high.last_reference_timestamp,
        anchored.last_reference_timestamp
    );

    // filter_period <= elapsed < decay_period: the reference decays by
    // reduction_factor (50%).
    advance_unix_timestamp(&mut market.svm, u64::from(FILTER_PERIOD) + 1);
    assert_quote_matches_execution(&mut market, pool, 40_000, false);
    let medium = variable_fee(&market);
    assert_eq!(medium.volatility_reference, high.volatility_accumulator / 2);
    assert_eq!(medium.last_reference_timestamp, unix_timestamp(&market.svm));

    // elapsed >= decay_period: the reference resets.
    advance_unix_timestamp(&mut market.svm, u64::from(DECAY_PERIOD) + 1);
    assert_quote_matches_execution(&mut market, pool, 30_000, true);
    let low = variable_fee(&market);
    assert_eq!(low.volatility_reference, 0);
    assert_eq!(low.last_reference_timestamp, unix_timestamp(&market.svm));

    // Older than MAX_REFERENCE_AGE: the reference re-anchors to the pre-swap price.
    advance_unix_timestamp(&mut market.svm, MAX_REFERENCE_AGE + 1);
    let pre_swap_sqrt_price = load_pool(&market, pool).pool.sqrt_price;
    assert_quote_matches_execution(&mut market, pool, 30_000, false);
    let reset = variable_fee(&market);
    assert_eq!(reset.sqrt_price_reference, pre_swap_sqrt_price);
    assert_eq!(reset.volatility_reference, 0);
    assert_eq!(reset.last_reference_timestamp, unix_timestamp(&market.svm));
}

#[test]
fn quote_exact_in_matches_onchain_swap_with_transfer_fee() {
    let mut market = create_funded_market_with_transfer_fee_x();
    let pool = initialize_static_pool(&mut market, None, SQRT_PRICE_ONE);
    seed_liquidity(&mut market, pool, &seed_ranges(0), None, &SEED_DEPOSITS);

    let quote = assert_quote_matches_execution(&mut market, pool, 50_000, true);
    assert!(quote.transfer_fee_in > 0 && quote.transfer_fee_out == 0);
    let quote = assert_quote_matches_execution(&mut market, pool, 30_000, false);
    assert!(quote.transfer_fee_in == 0 && quote.transfer_fee_out > 0);
}

#[test]
fn quote_fee_split_matches_onchain_with_partner_and_referral() {
    let mut market = create_funded_market_with_transfer_fee_x();
    let pool = initialize_partner_pool(&mut market, 2_500);
    seed_liquidity(&mut market, pool, &seed_ranges(0), None, &SEED_DEPOSITS);

    // Fees are collected in the output token, so the referral holds that mint.
    let (referral_y, referral_x) = (market.lp_token_y, market.lp_token_x);
    let quote = assert_quote_matches_execution_with_referral(
        &mut market,
        pool,
        100_000,
        true,
        Some(referral_y),
    );
    assert!(quote.partner_fee > 0);
    let quote = assert_quote_matches_execution_with_referral(
        &mut market,
        pool,
        60_000,
        false,
        Some(referral_x),
    );
    assert!(quote.partner_fee > 0);
}

#[test]
fn quote_exact_in_matches_onchain_swap_with_fees_on_input() {
    let mut market = create_funded_market();
    let pool = initialize_static_pool_with_options(
        &mut market,
        None,
        SQRT_PRICE_ONE,
        CollectFeeMode::OnlyY,
        0,
    );
    seed_liquidity(&mut market, pool, &seed_ranges(0), None, &SEED_DEPOSITS);

    // X -> Y takes the fee from the Y output, Y -> X from the Y input.
    assert_quote_matches_execution(&mut market, pool, 50_000, true);
    assert_quote_matches_execution(&mut market, pool, 30_000, false);
}

#[test]
fn quote_exact_in_matches_onchain_swap_with_limit_order() {
    let mut market = create_funded_market();
    let pool = initialize_static_pool(&mut market, None, SQRT_PRICE_ONE);
    seed_liquidity(&mut market, pool, &seed_ranges(0), None, &SEED_DEPOSITS);
    open_ask_limit_order(&mut market, pool, 2, 100_000);

    // Y -> X walks into the ask at tick 2.
    let quote = assert_quote_matches_execution(&mut market, pool, 50_000, false);
    assert!(
        quote.limit_order_fee > 0,
        "swap must consume in-tick limit-order liquidity"
    );
}

#[test]
fn quote_exact_in_matches_onchain_swap_down_with_bitmap_extension() {
    let (mut market, pool) = seeded_extension_pool();
    let quoted = quote(&market, pool, 1_000, true);
    assert!(
        quoted.bitmap_extension.is_some(),
        "swap at an extension tick must pass the bitmap extension account"
    );
    assert_quote_matches_execution(&mut market, pool, 1_000, true);
}

#[test]
fn quote_exact_in_matches_onchain_swap_up_with_bitmap_extension() {
    let (mut market, pool) = seeded_extension_pool();
    // Price is ~700 Y per X at tick 65536, so the Y input must be large
    // enough that X out rounds to a non-zero amount.
    let quoted = quote(&market, pool, 1_000_000, false);
    assert!(quoted.bitmap_extension.is_some());
    assert_quote_matches_execution(&mut market, pool, 1_000_000, false);
}

#[test]
fn quote_exact_in_reports_amount_left_where_the_program_rejects_the_swap() {
    let mut market = create_funded_market();
    let pool = initialize_static_pool(&mut market, None, SQRT_PRICE_ONE);
    seed_liquidity(&mut market, pool, &seed_ranges(0), None, &SEED_DEPOSITS);

    // More X than the seeded Y liquidity can absorb: the quote reports the
    // leftover, the program refuses to partially fill.
    let quoted = quote(&market, pool, 100_000_000, true);
    assert!(quoted.quote.amount_left > 0);

    let logs = execute_swap_expect_failure(
        &mut market,
        pool,
        100_000_000,
        true,
        &quoted.tick_arrays,
        quoted.bitmap_extension,
    );
    assert!(
        logs.iter()
            .any(|log| log.contains("NotConsumingFullAmountIn")),
        "expected NotConsumingFullAmountIn, got {logs:#?}"
    );
}

#[test]
fn quote_exact_in_respects_time_based_activation() {
    let mut market = create_funded_market();
    let now = unix_timestamp(&market.svm);
    let swap_point = now + 60;
    let pool = initialize_time_gated_pool(&mut market, swap_point);
    seed_liquidity(&mut market, pool, &seed_ranges(0), None, &SEED_DEPOSITS);

    let err = quote_result(&market, pool, 1_000, true).unwrap_err();
    assert_eq!(err, PoolError::InvalidActivationAccess.into());

    set_unix_timestamp(&mut market.svm, swap_point as i64);
    assert_quote_matches_execution(&mut market, pool, 1_000, true);
}

#[test]
fn quote_exact_in_rejects_accounts_of_another_pool() {
    let mut market = create_funded_market();
    let pool_a = initialize_static_pool(&mut market, None, SQRT_PRICE_ONE);
    let pool_b = initialize_static_pool(&mut market, None, SQRT_PRICE_ONE);
    for pool in [pool_a, pool_b] {
        seed_liquidity(&mut market, pool, &seed_ranges(0), None, &SEED_DEPOSITS);
    }

    let state_a = load_pool(&market, pool_a);
    let state_b = load_pool(&market, pool_b);
    let arrays_of = |pool, state: &DynamicPool| -> Vec<DynamicTickArray> {
        tick_arrays_for_swap(pool, &state.pool, None, true, 3, None)
            .unwrap()
            .iter()
            .map(|address| {
                DynamicTickArray::deserialize(
                    &market.svm.get_account(address).unwrap().data,
                    &state.pool,
                )
                .unwrap()
            })
            .collect()
    };
    let arrays_a = arrays_of(pool_a, &state_a);
    let arrays_b = arrays_of(pool_b, &state_b);
    let extension = TickArrayBitmapExtension {
        pool: pool_b,
        ..Default::default()
    };

    let try_quote = |tick_arrays: &[DynamicTickArray], bitmap_extension| {
        quote_exact_in(QuoteExactInParams {
            pool_address: pool_a,
            pool: &state_a,
            tick_arrays,
            bitmap_extension,
            input_amount: 1_000,
            swap_for_y: true,
            has_referral: false,
            swapper: None,
            clock: &market.svm.get_sysvar(),
            input_mint_data: &market.svm.get_account(&market.token_x_mint).unwrap().data,
            output_mint_data: &market.svm.get_account(&market.token_y_mint).unwrap().data,
        })
    };

    assert!(try_quote(&arrays_a, None).is_ok());
    assert_eq!(
        try_quote(&arrays_b, None).unwrap_err(),
        PoolError::InvalidTickArray.into()
    );
    assert_eq!(
        try_quote(&arrays_a, Some(&extension)).unwrap_err(),
        PoolError::InvalidAccount.into()
    );
}

// seed_ranges(0) initializes ticks -256, -128, -120 and 120. Liquidity covers
// [-120, 120) and [-256, -128), leaving [-128, -120) empty.
fn partial_fill_pool(market: &mut Market, initial_tick: i32) -> Pubkey {
    let pool = initialize_static_pool(market, None, get_sqrt_price_from_tick_id(initial_tick));
    seed_liquidity(market, pool, &seed_ranges(0), None, &SEED_DEPOSITS);
    pool
}

#[test]
fn quote_partial_fill_stops_at_an_initialized_tick_limit() {
    let mut market = create_funded_market();
    let pool = partial_fill_pool(&mut market, 0);

    let (quote, event) =
        assert_partial_fill_matches_execution(&mut market, pool, 30_000, true, Some(-120));
    let PartialFillEvent::Swap(event) = event else {
        panic!("expected EvtSwap");
    };
    assert!(event.amount_left > 0);
    assert_eq!(quote.next_sqrt_price, get_sqrt_price_from_tick_id(-120));
}

#[test]
fn quote_partial_fill_steps_to_a_limit_between_initialized_ticks() {
    let mut market = create_funded_market();
    let pool = partial_fill_pool(&mut market, 0);

    for (swap_for_y, limit) in [(true, -60), (false, 60)] {
        let (quote, event) = assert_partial_fill_matches_execution(
            &mut market,
            pool,
            30_000,
            swap_for_y,
            Some(limit),
        );
        let PartialFillEvent::Swap(event) = event else {
            panic!("expected EvtSwap");
        };
        assert!(event.amount_left > 0);
        assert_eq!(quote.next_sqrt_price, get_sqrt_price_from_tick_id(limit));
    }
}

#[test]
fn quote_partial_fill_moves_the_price_through_a_range_without_liquidity() {
    let mut market = create_funded_market();
    let pool = partial_fill_pool(&mut market, -125);

    for (swap_for_y, limit) in [(true, -126), (false, -122)] {
        let (quote, event) = assert_partial_fill_matches_execution(
            &mut market,
            pool,
            1_000,
            swap_for_y,
            Some(limit),
        );
        assert!(matches!(event, PartialFillEvent::PoolUpdate));
        assert_eq!(quote.amount_left, 1_000);
        assert_eq!(quote.next_sqrt_price, get_sqrt_price_from_tick_id(limit));
    }
}

#[test]
fn quote_partial_fill_without_limit_refunds_what_the_liquidity_cannot_fill() {
    let mut market = create_funded_market();
    let pool = partial_fill_pool(&mut market, 0);

    let (quote, event) =
        assert_partial_fill_matches_execution(&mut market, pool, 100_000_000, true, None);
    let PartialFillEvent::Swap(event) = event else {
        panic!("expected EvtSwap");
    };
    assert!(event.amount_left > 0 && event.amount_in > 0);
    assert_eq!(quote.next_liquidity, 0);
}

#[test]
fn quote_partial_fill_is_a_no_op_once_the_limit_is_crossed() {
    let mut market = create_funded_market();
    let pool = partial_fill_pool(&mut market, 0);

    let (quote, event) =
        assert_partial_fill_matches_execution(&mut market, pool, 1_000, true, Some(1));
    assert!(matches!(event, PartialFillEvent::None));
    assert_eq!(quote.amount_left, 1_000);
    assert_eq!(quote.out_amount, 0);
}

#[test]
fn quote_partial_fill_without_limit_fails_when_nothing_is_filled() {
    let mut market = create_funded_market();
    let pool = partial_fill_pool(&mut market, -125);

    // Only the first tick array is supplied: the swap crosses the tick that
    // opens the liquidity but has no array left to fill from.
    let quoted = try_quote_partial_fill(&market, pool, 1_000, false, None, 1);
    assert_eq!(quoted.err().unwrap(), PoolError::NothingFilled.into());

    let arrays =
        tick_arrays_for_swap(pool, &load_pool(&market, pool).pool, None, false, 1, None).unwrap();
    let logs = try_execute_swap_partial_fill(&mut market, pool, 1_000, false, None, &arrays, None)
        .expect_err("swap was expected to fail")
        .meta
        .logs;
    assert!(
        logs.iter().any(|log| log.contains("NothingFilled")),
        "expected NothingFilled, got {logs:#?}"
    );
}

#[test]
fn quote_partial_fill_recomputes_the_transfer_fee_for_the_input_it_takes() {
    let mut market = create_funded_market_with_transfer_fee_x();
    let pool = partial_fill_pool(&mut market, 0);

    let (_, event) =
        assert_partial_fill_matches_execution(&mut market, pool, 30_000, true, Some(-120));
    let PartialFillEvent::Swap(event) = event else {
        panic!("expected EvtSwap");
    };
    assert!(event.amount_left > 0 && event.transfer_fee_in > 0);
}

#[test]
fn quote_partial_fill_takes_no_fee_from_the_input_for_a_move_that_fills_nothing() {
    let mut market = create_funded_market();
    let pool = initialize_static_pool_with_options(
        &mut market,
        None,
        SQRT_PRICE_ONE,
        CollectFeeMode::OnlyY,
        0,
    );
    seed_liquidity(&mut market, pool, &seed_ranges(0), None, &SEED_DEPOSITS);

    // Both moves send a single unit of Y: any fee on it would round up to all of it.

    // The price is on the limit's tick already, and only the tick id moves.
    assert_partial_fill_matches_execution(&mut market, pool, 30_000, true, Some(-50));
    let (flipped, _) =
        assert_partial_fill_matches_execution(&mut market, pool, 1, false, Some(-50));
    assert_eq!((flipped.amount_in, flipped.next_tick_id), (0, -50));

    // Past the last initialized tick the pool has no active liquidity.
    assert_partial_fill_matches_execution(&mut market, pool, 100_000_000, false, Some(300));
    let (moved, _) = assert_partial_fill_matches_execution(&mut market, pool, 1, false, Some(400));
    assert_eq!((moved.amount_in, moved.next_tick_id), (0, 400));
}

#[test]
fn quote_partial_fill_stops_short_of_a_limit_whose_tick_array_is_missing() {
    let mut market = create_funded_market();
    let pool = partial_fill_pool(&mut market, 0);

    // Tick -200 is in the third tick array, which holds liquidity.
    let QuoteInputs {
        quote, tick_arrays, ..
    } = try_quote_partial_fill(&market, pool, 100_000_000, true, Some(-200), 2).unwrap();
    try_execute_swap_partial_fill(
        &mut market,
        pool,
        100_000_000,
        true,
        Some(-200),
        &tick_arrays,
        None,
    )
    .expect("swap_partial_fill succeeds");

    let pool_after = load_pool(&market, pool).pool;
    assert_eq!(
        (pool_after.sqrt_price, pool_after.tick_current_id),
        (quote.next_sqrt_price, quote.next_tick_id)
    );
    assert_eq!(quote.next_sqrt_price, get_sqrt_price_from_tick_id(-128));
}
