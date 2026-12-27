mod common;

use anchor_lang::prelude::*;
use anchor_spl::token::spl_token;
use common::*;
use cpi_example::dlmm_pro::{
    self,
    types::{RemainingAccountsInfo, SetRewardEmissionParameters},
};
use solana_signer::Signer;

/// One unit of the reward per second, as a Q64.64 number.
const EMISSION_PER_SECOND: u128 = 1 << 64;
const DURATION: u64 = 86_400;
const LIQUIDITY_MINING: u8 = 1;

#[test]
fn funds_and_pays_out_a_reward() {
    let mut market = Market::mints(false);
    let creator = market.funded_wallet(0);
    let authority = market.funded_wallet(0);
    let lp = market.funded_wallet(1_000 * TOKENS);
    market.create_pool(LIQUIDITY_MINING, &creator.pubkey());

    let reward_mint = create_mint(&mut market.svm, &market.minter, spl_token::ID);
    let reward_vault = dlmm_pro_pda(&[b"reward", market.pool.as_ref(), &[0]]);
    let [funder_account, authority_account, lp_account] = [
        (creator.pubkey(), DURATION),
        (authority.pubkey(), 0),
        (lp.pubkey(), 0),
    ]
    .map(|(owner, amount)| {
        market.create_token_account(&reward_mint, &spl_token::ID, &owner, amount)
    });
    let no_hooks = || RemainingAccountsInfo { slices: vec![] };

    let initialize = instruction(
        cpi_example::ID,
        cpi_example::accounts::InitializeReward {
            pool: market.pool,
            pool_authority: pool_authority(),
            reward_vault,
            reward_mint,
            token_badge: None,
            operator: None,
            signer: creator.pubkey(),
            payer: creator.pubkey(),
            reward_authority: creator.pubkey(),
            token_program: spl_token::ID,
            system_program: System::id(),
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::InitializeReward { index: 0 },
    );
    market.send(initialize, &[&creator]).unwrap();
    assert!(market.exists(&reward_vault));

    let set_emission = instruction(
        cpi_example::ID,
        cpi_example::accounts::SetRewardEmission {
            pool: market.pool,
            pool_authority: pool_authority(),
            reward_vault,
            reward_mint,
            funder_token_account: funder_account,
            funder: creator.pubkey(),
            authority: creator.pubkey(),
            token_program: spl_token::ID,
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::SetRewardEmission {
            parameters: SetRewardEmissionParameters {
                index: 0,
                open_time: None,
                end_time: market.now() + DURATION,
                emission_per_second: EMISSION_PER_SECOND,
                max_amount: DURATION,
            },
            remaining_accounts_info: no_hooks(),
        },
    );
    market.send(set_emission, &[&creator]).unwrap();
    assert_eq!(market.token_amount(&reward_vault), DURATION);

    let update_authority = instruction(
        cpi_example::ID,
        cpi_example::accounts::UpdateRewardAuthority {
            pool: market.pool,
            pool_authority: pool_authority(),
            signer: creator.pubkey(),
            new_authority: authority.pubkey(),
            operator: None,
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::UpdateRewardAuthority { index: 0 },
    );
    market.send(update_authority, &[&creator]).unwrap();

    // The pool has no liquidity for the first 1,000 seconds, then one position for 600.
    market.warp(1_000);
    let position = market.open_position(&lp);
    let add = market.add_liquidity(&position, &lp.pubkey(), 900 * TOKENS, u64::MAX);
    market.send(add, &[&lp]).unwrap();
    market.warp(600);

    let mut refresh = instruction(
        cpi_example::ID,
        cpi_example::accounts::RefreshFeesAndRewards {
            pool: market.pool,
            pool_authority: pool_authority(),
            position: position.address,
            nft_account: position.nft_account,
            signer: lp.pubkey(),
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::RefreshFeesAndRewards { bitmap: 1 },
    );
    refresh.accounts.extend(market.tick_arrays(&[TICK_RANGE]));
    market.send(refresh, &[&lp]).unwrap();

    let claim = instruction(
        cpi_example::ID,
        cpi_example::accounts::ClaimReward {
            pool: market.pool,
            pool_authority: pool_authority(),
            position: position.address,
            nft_account: position.nft_account,
            signer: lp.pubkey(),
            reward_vault,
            reward_mint,
            user_token_account: lp_account,
            token_program: spl_token::ID,
            memo_program: MEMO_PROGRAM_ID,
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::ClaimReward {
            reward_index: 0,
            min_amount: 1,
            remaining_account_info: no_hooks(),
        },
    );
    market.send(claim, &[&lp]).unwrap();
    // The program rounds down.
    assert!((599..=600).contains(&market.token_amount(&lp_account)));

    // Only the new authority gets back what the empty pool did not pay out, once the reward ended.
    market.warp(DURATION);
    let withdraw = instruction(
        cpi_example::ID,
        cpi_example::accounts::WithdrawIneligibleRewards {
            pool: market.pool,
            pool_authority: pool_authority(),
            reward_vault,
            reward_mint,
            receiver_token_account: authority_account,
            authority: authority.pubkey(),
            token_program: spl_token::ID,
            memo_program: MEMO_PROGRAM_ID,
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        },
        cpi_example::instruction::WithdrawIneligibleRewards {
            index: 0,
            min_amount: 1,
            remaining_accounts_info: no_hooks(),
        },
    );
    market.send(withdraw, &[&authority]).unwrap();
    assert!((999..=1_000).contains(&market.token_amount(&authority_account)));
}
