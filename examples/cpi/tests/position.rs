mod common;

use anchor_lang::prelude::*;
use anchor_spl::token_2022;
use common::*;
use cpi_example::dlmm_pro::{
    self,
    accounts::PositionArray,
    types::{OpenPositionParameters, RemovePositionParameters, TickRange},
};
use solana_signer::Signer;

const SECOND_RANGE: TickRange = TickRange {
    tick_lower_id: -300,
    tick_upper_id: 300,
};

#[test]
fn opens_changes_and_closes_a_position() {
    let mut market = Market::new();
    let owner = market.funded_wallet(0);
    let position = market.open_position(&owner);
    assert_eq!(
        market.token_amount(&position.nft_account),
        1,
        "the owner holds the position NFT"
    );
    let account: PositionArray = market.read(&position.address);
    assert_eq!(account.nft_mint, position.nft_mint);
    let one_range = market.data_len(&position.address);

    let mut expand = instruction(
        cpi_example::ID,
        cpi_example::accounts::ExpandPosition {
            pool: market.pool,
            pool_authority: pool_authority(),
            position: position.address,
            nft_account: position.nft_account,
            signer: owner.pubkey(),
            payer: owner.pubkey(),
            system_program: System::id(),
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::ExpandPosition {
            parameters: OpenPositionParameters {
                tick_ranges: vec![SECOND_RANGE],
            },
        },
    );
    expand.accounts.extend(market.tick_arrays(&[SECOND_RANGE]));
    market.send(expand, &[&owner]).unwrap();
    assert!(market.data_len(&position.address) > one_range);

    let mut remove = instruction(
        cpi_example::ID,
        cpi_example::accounts::RemovePosition {
            pool: market.pool,
            pool_authority: pool_authority(),
            position: position.address,
            nft_account: position.nft_account,
            signer: owner.pubkey(),
            rent_receiver: owner.pubkey(),
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::RemovePosition {
            parameters: RemovePositionParameters {
                expected_layout_version: None,
                bitmap: 0b10,
            },
        },
    );
    remove.accounts.extend(market.tick_arrays(&[SECOND_RANGE]));
    market.send(remove, &[&owner]).unwrap();
    assert_eq!(market.data_len(&position.address), one_range);

    let update = instruction(
        cpi_example::ID,
        cpi_example::accounts::UpdatePositionDelegatePermission {
            pool_authority: pool_authority(),
            position: position.address,
            nft_account: position.nft_account,
            owner: owner.pubkey(),
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::UpdatePositionDelegatePermission { permission: 1 },
    );
    market.send(update, &[&owner]).unwrap();
    let account: PositionArray = market.read(&position.address);
    assert_eq!(account.delegate_permission, 1);

    let mut close = instruction(
        cpi_example::ID,
        cpi_example::accounts::ClosePosition {
            nft_mint: position.nft_mint,
            nft_account: position.nft_account,
            pool: market.pool,
            position: position.address,
            pool_authority: pool_authority(),
            rent_receiver: owner.pubkey(),
            owner: owner.pubkey(),
            token_program: token_2022::ID,
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::ClosePosition {},
    );
    close.accounts.extend(market.tick_arrays(&[TICK_RANGE]));
    let lamports = market.svm.get_balance(&owner.pubkey()).unwrap();
    market.send(close, &[&owner]).unwrap();

    assert!(!market.exists(&position.address));
    assert!(!market.exists(&position.nft_mint));
    assert!(!market.exists(&position.nft_account));
    assert!(market.svm.get_balance(&owner.pubkey()).unwrap() > lamports);
}
