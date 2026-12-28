mod common;

use anchor_lang::prelude::*;
use common::*;
use cpi_example::dlmm_pro::{self, types::ClaimPartnerFeeParameters};
use solana_signer::Signer;

fn assert_credits_and_claims_fees(market: &mut Market) {
    let owner = market.funded_wallet(1_000 * TOKENS);
    let position = market.open_position(&owner);
    let add = market.add_liquidity(&position, &owner.pubkey(), 900 * TOKENS, u64::MAX);
    market.send(add, &[&owner]).unwrap();
    market.earn_fees();
    let (token_x, token_y) = (market.token_x, market.token_y);

    let mut refresh = instruction(
        cpi_example::ID,
        cpi_example::accounts::RefreshFeesAndRewards {
            pool: market.pool,
            pool_authority: pool_authority(),
            position: position.address,
            nft_account: position.nft_account,
            signer: owner.pubkey(),
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::RefreshFeesAndRewards { bitmap: 1 },
    );
    refresh.accounts.extend(market.tick_arrays(&[TICK_RANGE]));
    let (remaining_account_info, hook_accounts) = market.transfer_hooks();
    let mut claim = instruction(
        cpi_example::ID,
        cpi_example::accounts::ClaimFee {
            pool: market.pool,
            pool_authority: pool_authority(),
            position: position.address,
            nft_account: position.nft_account,
            signer: owner.pubkey(),
            reserve_x: market.reserve(&token_x),
            reserve_y: market.reserve(&token_y),
            user_token_x: token_x.account(&owner.pubkey()),
            user_token_y: token_y.account(&owner.pubkey()),
            token_x_mint: token_x.mint,
            token_y_mint: token_y.mint,
            token_x_program: token_x.program,
            token_y_program: token_y.program,
            memo_program: MEMO_PROGRAM_ID,
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::ClaimFee {
            min_amount_x: 0,
            min_amount_y: 0,
            remaining_account_info,
        },
    );
    claim.accounts.extend(hook_accounts);
    let before = market.balances(&owner.pubkey());

    market.send(claim.clone(), &[&owner]).unwrap();
    assert_eq!(market.balances(&owner.pubkey()), before);

    market.send(refresh, &[&owner]).unwrap();
    market.send(claim, &[&owner]).unwrap();
    let after = market.balances(&owner.pubkey());
    assert!(after[0] > before[0] && after[1] > before[1]);
}

#[test]
fn credits_and_claims_the_fees_of_a_position() {
    assert_credits_and_claims_fees(&mut Market::new());
}

#[test]
fn claims_the_fees_of_a_transfer_hook_mint() {
    let mut market = Market::with_transfer_hook();
    let token_x = market.token_x;
    let transfers = market.hook_count(&token_x);

    assert_credits_and_claims_fees(&mut market);

    // One deposit, two swaps and one paid claim.
    assert_eq!(market.hook_count(&token_x), transfers + 4);
}

#[test]
fn claims_the_partner_fee() {
    let mut market = Market::mints(false);
    let partner = market.funded_wallet(0);
    let lp = market.funded_wallet(1_000 * TOKENS);
    let config = market.create_dynamic_config(partner.pubkey());
    market.use_config_pool(config);
    let (token_x, token_y) = (market.token_x, market.token_y);

    let initialize = instruction(
        cpi_example::ID,
        cpi_example::accounts::InitializePoolWithDynamicConfig {
            pool: market.pool,
            token_x_mint: token_x.mint,
            token_y_mint: token_y.mint,
            config,
            tick_array_bitmap_extension: None,
            oracle: market.oracle(),
            pool_authority: pool_authority(),
            reserve_x: market.reserve(&token_x),
            reserve_y: market.reserve(&token_y),
            token_badge_x: None,
            token_badge_y: None,
            creator: lp.pubkey(),
            payer: partner.pubkey(),
            pool_creator_authority: partner.pubkey(),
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
    market.send(initialize, &[&partner]).unwrap();
    let position = market.open_position(&lp);
    let add = market.add_liquidity(&position, &lp.pubkey(), 900 * TOKENS, u64::MAX);
    market.send(add, &[&lp]).unwrap();
    market.earn_fees();
    let pending = market.pool_state().pool_partner;
    assert!(pending.pending_fee_x > 0 && pending.pending_fee_y > 0);

    let claim = instruction(
        cpi_example::ID,
        cpi_example::accounts::ClaimPartnerFee {
            pool: market.pool,
            reserve_x: market.reserve(&token_x),
            reserve_y: market.reserve(&token_y),
            token_x_mint: token_x.mint,
            token_y_mint: token_y.mint,
            receiver_token_x: token_x.account(&partner.pubkey()),
            receiver_token_y: token_y.account(&partner.pubkey()),
            signer: partner.pubkey(),
            pool_authority: pool_authority(),
            token_x_program: token_x.program,
            token_y_program: token_y.program,
            memo_program: MEMO_PROGRAM_ID,
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::ClaimPartnerFee {
            parameters: ClaimPartnerFeeParameters {
                max_amount_x: u64::MAX,
                max_amount_y: u64::MAX,
                min_amount_x: 0,
                min_amount_y: 0,
            },
            remaining_accounts_info: market.transfer_hooks().0,
        },
    );
    market.send(claim, &[&partner]).unwrap();

    let claimed = market.balances(&partner.pubkey());
    assert_eq!(claimed, [pending.pending_fee_x, pending.pending_fee_y]);
}
