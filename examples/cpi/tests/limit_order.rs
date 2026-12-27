mod common;

use anchor_lang::prelude::*;
use anchor_spl::{associated_token, token_2022};
use common::*;
use cpi_example::dlmm_pro::{
    self,
    accounts::LimitOrder,
    types::{CancelLimitOrderParameters, OpenLimitOrderParameters, TickLimitOrderAmount},
};
use solana_keypair::Keypair;
use solana_signer::Signer;

/// The price of the pool is at tick 0, so an order to sell token X rests above it.
const TICK_ID: i32 = 10;

#[test]
fn places_cancels_and_closes_a_limit_order() {
    let mut market = Market::new();
    let owner = market.funded_wallet(100 * TOKENS);
    let nft_mint = Keypair::new();
    let nft_account = nft_account(&nft_mint.pubkey(), &owner.pubkey());
    let limit_order = dlmm_pro_pda(&[b"limit_order", nft_mint.pubkey().as_ref()]);
    let (token_x, token_y) = (market.token_x, market.token_y);
    let amount = 10 * TOKENS;

    let mut open = instruction(
        cpi_example::ID,
        cpi_example::accounts::OpenLimitOrder {
            pool: market.pool,
            pool_authority: pool_authority(),
            nft_mint: nft_mint.pubkey(),
            nft_account,
            tick_array_bitmap_extension: None,
            reserve: market.reserve(&token_x),
            token_mint: token_x.mint,
            limit_order,
            user_token: token_x.account(&owner.pubkey()),
            referral: None,
            payer: owner.pubkey(),
            owner: owner.pubkey(),
            token_program: token_x.program,
            token2022_program: token_2022::ID,
            system_program: System::id(),
            associated_token_program: associated_token::ID,
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::OpenLimitOrder {
            parameters: OpenLimitOrderParameters {
                is_ask_side: true,
                max_amount: amount,
                relative_tick: None,
                ticks: vec![TickLimitOrderAmount {
                    id: TICK_ID,
                    amount,
                }],
            },
            remaining_account_info: market.transfer_hooks().0,
        },
    );
    open.accounts.push(market.tick_array(TICK_ID));
    market.send(open, &[&owner, &nft_mint]).unwrap();
    assert_eq!(market.balance(&token_x, &owner.pubkey()), 90 * TOKENS);
    assert_eq!(market.token_amount(&nft_account), 1);
    let order: LimitOrder = market.read(&limit_order);
    assert_eq!(order.nft_mint, nft_mint.pubkey());

    let update = instruction(
        cpi_example::ID,
        cpi_example::accounts::UpdateLimitOrderDelegatePermission {
            pool_authority: pool_authority(),
            limit_order,
            nft_account,
            owner: owner.pubkey(),
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::UpdateLimitOrderDelegatePermission { permission: 1 },
    );
    market.send(update, &[&owner]).unwrap();
    let order: LimitOrder = market.read(&limit_order);
    assert_eq!(order.delegate_permission, 1);

    let mut cancel = instruction(
        cpi_example::ID,
        cpi_example::accounts::CancelLimitOrder {
            pool: market.pool,
            pool_authority: pool_authority(),
            tick_array_bitmap_extension: None,
            reserve_x: market.reserve(&token_x),
            reserve_y: market.reserve(&token_y),
            token_x_mint: token_x.mint,
            token_y_mint: token_y.mint,
            limit_order,
            nft_account,
            user_token_x: token_x.account(&owner.pubkey()),
            user_token_y: token_y.account(&owner.pubkey()),
            referral_token: None,
            signer: owner.pubkey(),
            token_x_program: token_x.program,
            token_y_program: token_y.program,
            memo_program: MEMO_PROGRAM_ID,
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::CancelLimitOrder {
            parameters: CancelLimitOrderParameters {
                tick_ids: vec![TICK_ID],
                min_amount_x: amount,
                min_amount_y: 0,
            },
            remaining_account_info: market.transfer_hooks().0,
        },
    );
    cancel.accounts.push(market.tick_array(TICK_ID));
    market.send(cancel, &[&owner]).unwrap();
    assert_eq!(market.balance(&token_x, &owner.pubkey()), 100 * TOKENS);

    let mut close = instruction(
        cpi_example::ID,
        cpi_example::accounts::CloseLimitOrder {
            pool: market.pool,
            pool_authority: pool_authority(),
            limit_order,
            nft_mint: nft_mint.pubkey(),
            nft_account,
            owner: owner.pubkey(),
            rent_receiver: owner.pubkey(),
            token_program: token_2022::ID,
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::CloseLimitOrder {},
    );
    close.accounts.push(market.tick_array(TICK_ID));
    let lamports = market.svm.get_balance(&owner.pubkey()).unwrap();
    market.send(close, &[&owner]).unwrap();

    assert!(!market.exists(&limit_order));
    assert!(!market.exists(&nft_mint.pubkey()));
    assert!(!market.exists(&nft_account));
    assert!(market.svm.get_balance(&owner.pubkey()).unwrap() > lamports);
}
