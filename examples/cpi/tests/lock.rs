mod common;

use common::*;
use cpi_example::dlmm_pro::{
    self,
    types::{LockPermanentPositionParameters, LockVestingPositionParameters},
};
use solana_signer::Signer;

#[test]
fn locked_liquidity_stays_until_its_release() {
    let mut market = Market::new();
    let owner = market.funded_wallet(1_000 * TOKENS);
    let position = market.open_position(&owner);
    let add = market.add_liquidity(&position, &owner.pubkey(), 800 * TOKENS, u64::MAX);
    market.send(add, &[&owner]).unwrap();

    let lock_vesting = instruction(
        cpi_example::ID,
        cpi_example::accounts::LockVestingPosition {
            pool: market.pool,
            pool_authority: pool_authority(),
            position: position.address,
            nft_account: position.nft_account,
            signer: owner.pubkey(),
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::LockVestingPosition {
            parameters: LockVestingPositionParameters {
                cliff_point: Some(market.now() + 1_000),
                cliff_unlock_bps: 10_000,
                bps_per_period: 0,
                period_frequency: 0,
                number_of_period: 0,
                bps: 5_000,
                expected_layout_version: None,
            },
        },
    );
    market.send(lock_vesting, &[&owner]).unwrap();

    // Half of the other 400 tokens of each side.
    let lock_permanent = instruction(
        cpi_example::ID,
        cpi_example::accounts::LockPermanentPosition {
            pool: market.pool,
            pool_authority: pool_authority(),
            position: position.address,
            nft_account: position.nft_account,
            signer: owner.pubkey(),
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::LockPermanentPosition {
            parameters: LockPermanentPositionParameters {
                bps: 5_000,
                expected_layout_version: None,
            },
        },
    );
    market.send(lock_permanent, &[&owner]).unwrap();

    let remove_all = market.remove_liquidity_by_bps(&position, &owner.pubkey(), 10_000);
    let before = market.balance(&market.token_x, &owner.pubkey());
    market.send(remove_all.clone(), &[&owner]).unwrap();
    let unlocked = market.balance(&market.token_x, &owner.pubkey()) - before;
    assert!((199 * TOKENS..=201 * TOKENS).contains(&unlocked));

    market.warp(1_000);
    market.send(remove_all, &[&owner]).unwrap();
    let released = market.balance(&market.token_x, &owner.pubkey()) - before - unlocked;
    assert!((399 * TOKENS..=401 * TOKENS).contains(&released));
}
