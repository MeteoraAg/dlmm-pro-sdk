mod common;

use anchor_lang::{prelude::*, solana_program::instruction::AccountMeta};
use common::*;
use cpi_example::dlmm_pro;
use solana_keypair::Keypair;
use solana_signer::Signer;

#[test]
fn creates_a_pool_of_a_static_config_with_an_authority() {
    let mut market = Market::mints(false);
    let authority = Keypair::new();
    let payer = market.funded_wallet(0);
    let config = market.create_static_config(0, authority.pubkey());

    let mut initialize = market.initialize_static_pool(config, &payer.pubkey(), &payer.pubkey());
    // `pool_creator_authority` is the 14th account, and the config names it, so it has to sign.
    initialize.accounts[13] = AccountMeta::new_readonly(authority.pubkey(), true);
    market.send(initialize, &[&payer, &authority]).unwrap();

    let pool = market.pool_state();
    assert_eq!(pool.creator, payer.pubkey());
    assert_eq!(pool.token_x_mint, market.token_x.mint);
    assert!(market.exists(&market.oracle()));
    assert!(market.exists(&market.reserve(&market.token_x)));
}

#[test]
fn creates_a_pool_of_a_dynamic_config() {
    let mut market = Market::mints(false);
    let authority = market.funded_wallet(0);
    let creator = Pubkey::new_unique();
    let config = market.create_dynamic_config(authority.pubkey());
    market.use_config_pool(config);
    let (token_x, token_y) = (market.token_x, market.token_y);

    let initialize = instruction(
        cpi_example::ID,
        cpi_example::accounts::InitializePoolWithDynamicConfig {
            pool: market.pool,
            token_x_mint: token_x.mint,
            token_y_mint: token_y.mint,
            config,
            tick_array_bitmap_extension: Some(market.bitmap_extension()),
            oracle: market.oracle(),
            pool_authority: pool_authority(),
            reserve_x: market.reserve(&token_x),
            reserve_y: market.reserve(&token_y),
            token_badge_x: None,
            token_badge_y: None,
            creator,
            payer: authority.pubkey(),
            pool_creator_authority: authority.pubkey(),
            token_x_program: token_x.program,
            token_y_program: token_y.program,
            system_program: System::id(),
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::InitializePoolWithDynamicConfig {
            parameters: pool_parameters(),
        },
    );
    market.send(initialize, &[&authority]).unwrap();

    let pool = market.pool_state();
    assert_eq!(pool.creator, creator);
    assert_eq!(pool.pool_partner.partner, authority.pubkey());
    assert!(market.exists(&market.bitmap_extension()));
}

#[test]
fn creates_a_launch_pool() {
    let mut market = Market::mints(false);
    let payer = market.funded_wallet(TOKENS);
    let (token_x, token_y) = (market.token_x, market.token_y);
    let (x, y) = (token_x.mint, token_y.mint);
    market.pool = dlmm_pro_pda(&[b"l_pool", x.max(y).as_ref(), x.min(y).as_ref()]);

    let initialize = instruction(
        cpi_example::ID,
        cpi_example::accounts::InitializeLaunchPool {
            pool: market.pool,
            token_x_mint: x,
            token_y_mint: y,
            tick_array_bitmap_extension: None,
            oracle: market.oracle(),
            pool_authority: pool_authority(),
            reserve_x: market.reserve(&token_x),
            reserve_y: market.reserve(&token_y),
            token_badge_x: None,
            token_badge_y: None,
            creator: payer.pubkey(),
            payer: payer.pubkey(),
            token_x_program: token_x.program,
            token_y_program: token_y.program,
            system_program: System::id(),
            user_token_x: token_x.account(&payer.pubkey()),
            user_token_y: token_y.account(&payer.pubkey()),
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::InitializeLaunchPool {
            parameters: pool_parameters(),
        },
    );
    market.send(initialize, &[&payer]).unwrap();

    assert_eq!(market.pool_state().creator, payer.pubkey());
}

#[test]
fn creates_the_accounts_a_pool_grows_into() {
    let mut market = Market::new();
    let payer = market.funded_wallet(0);

    let initialize_tick_array = instruction(
        cpi_example::ID,
        cpi_example::accounts::InitializeTickArray {
            pool: market.pool,
            pool_authority: pool_authority(),
            tick_array: market.tick_array_address(5),
            funder: payer.pubkey(),
            system_program: System::id(),
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::InitializeTickArray { index: 5 },
    );
    assert!(!market.exists(&market.tick_array_address(5)));
    market.send(initialize_tick_array, &[&payer]).unwrap();
    assert!(market.exists(&market.tick_array_address(5)));

    let initialize_bitmap = instruction(
        cpi_example::ID,
        cpi_example::accounts::InitializeTickBitmapExtension {
            pool: market.pool,
            pool_authority: pool_authority(),
            tick_array_bitmap_extension: market.bitmap_extension(),
            funder: payer.pubkey(),
            system_program: System::id(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::InitializeTickBitmapExtension {},
    );
    market.send(initialize_bitmap, &[&payer]).unwrap();
    assert!(market.exists(&market.bitmap_extension()));
    assert_eq!(market.pool_state().is_bitmap_extension_initialized, 1);

    let increase_oracle = instruction(
        cpi_example::ID,
        cpi_example::accounts::IncreaseOracleLength {
            pool_authority: pool_authority(),
            oracle: market.oracle(),
            payer: payer.pubkey(),
            system_program: System::id(),
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::IncreaseOracleLength { length_to_add: 10 },
    );
    let length = market.data_len(&market.oracle());
    market.send(increase_oracle, &[&payer]).unwrap();
    assert!(market.data_len(&market.oracle()) > length);
}
