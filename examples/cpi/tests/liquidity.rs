mod common;

use anchor_lang::solana_program::instruction::Instruction;
use common::*;
use cpi_example::dlmm_pro::{
    self,
    error::DlmmProError,
    types::{
        AddLiquidityByWeightParameters, AddLiquidityImbalanceParameters,
        AddLiquidityImbalanceSlippage, RemoveLiquidityParameters,
    },
};
use solana_keypair::Keypair;
use solana_signer::Signer;

struct Provider {
    market: Market,
    owner: Keypair,
    position: Position,
}

/// The accounts of `add_liquidity_by_weight` and `add_liquidity_imbalance`.
macro_rules! add_accounts {
    ($name:ident, $provider:ident) => {{
        let (market, position) = (&$provider.market, &$provider.position);
        let (token_x, token_y) = (market.token_x, market.token_y);
        cpi_example::accounts::$name {
            pool: market.pool,
            pool_authority: pool_authority(),
            position: position.address,
            nft_account: position.nft_account,
            tick_array_bitmap_extension: None,
            user_token_x: token_x.account(&$provider.owner.pubkey()),
            user_token_y: token_y.account(&$provider.owner.pubkey()),
            reserve_x: market.reserve(&token_x),
            reserve_y: market.reserve(&token_y),
            token_x_mint: token_x.mint,
            token_y_mint: token_y.mint,
            signer: $provider.owner.pubkey(),
            token_x_program: token_x.program,
            token_y_program: token_y.program,
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        }
    }};
}

impl Provider {
    fn new(mut market: Market) -> Self {
        let owner = market.funded_wallet(1_000 * TOKENS);
        let position = market.open_position(&owner);
        Self {
            market,
            owner,
            position,
        }
    }

    /// Sends it with the hook accounts and the tick arrays of `TICK_RANGE`.
    fn send(&mut self, mut instruction: Instruction) {
        instruction.accounts.extend(self.market.transfer_hooks().1);
        instruction
            .accounts
            .extend(self.market.tick_arrays(&[TICK_RANGE]));
        self.market.send(instruction, &[&self.owner]).unwrap();
    }

    fn balances(&self) -> [u64; 2] {
        self.market.balances(&self.owner.pubkey())
    }

    fn remove_liquidity(&self, amount: u64, minimum_amount: u64) -> Instruction {
        let (market, position) = (&self.market, &self.position);
        let (token_x, token_y) = (market.token_x, market.token_y);
        instruction(
            cpi_example::ID,
            cpi_example::accounts::RemoveLiquidity {
                pool: market.pool,
                pool_authority: pool_authority(),
                position: position.address,
                nft_account: position.nft_account,
                tick_array_bitmap_extension: None,
                user_token_x: token_x.account(&self.owner.pubkey()),
                user_token_y: token_y.account(&self.owner.pubkey()),
                reserve_x: market.reserve(&token_x),
                reserve_y: market.reserve(&token_y),
                token_x_mint: token_x.mint,
                token_y_mint: token_y.mint,
                signer: self.owner.pubkey(),
                token_x_program: token_x.program,
                token_y_program: token_y.program,
                memo_program: MEMO_PROGRAM_ID,
                dlmm_pro_event_authority: event_authority(),
                dlmm_pro_program: dlmm_pro::ID,
            },
            cpi_example::instruction::RemoveLiquidity {
                parameters: RemoveLiquidityParameters {
                    min_amount_x: minimum_amount,
                    min_amount_y: minimum_amount,
                    expected_layout_version: None,
                    bitmap: 1,
                    liquidities: vec![liquidity(amount)],
                },
                remaining_account_info: market.transfer_hooks().0,
            },
        )
    }
}

fn assert_between(before: [u64; 2], after: [u64; 2], amount: u64) {
    for (before, after) in before.into_iter().zip(after) {
        let changed = before.abs_diff(after);
        assert!(
            (amount - TOKENS..amount + TOKENS).contains(&changed),
            "{changed} instead of {amount}"
        );
    }
}

fn assert_adds_and_removes(provider: &mut Provider) {
    let start = provider.balances();
    let add = provider.market.add_liquidity(
        &provider.position,
        &provider.owner.pubkey(),
        100 * TOKENS,
        101 * TOKENS,
    );
    provider.market.send(add, &[&provider.owner]).unwrap();
    let added = provider.balances();
    assert_between(start, added, 100 * TOKENS);

    let add_by_weight = instruction(
        cpi_example::ID,
        add_accounts!(AddLiquidityByWeight, provider),
        cpi_example::instruction::AddLiquidityByWeight {
            parameters: AddLiquidityByWeightParameters {
                max_amount_x: 101 * TOKENS,
                max_amount_y: 101 * TOKENS,
                expected_layout_version: None,
                bitmap: 1,
                multiplier: liquidity(TOKENS),
                liquidities: vec![100],
            },
            remaining_account_info: provider.market.transfer_hooks().0,
        },
    );
    provider.send(add_by_weight);
    let weighted = provider.balances();
    assert_between(added, weighted, 100 * TOKENS);

    let add_imbalance = instruction(
        cpi_example::ID,
        add_accounts!(AddLiquidityImbalance, provider),
        cpi_example::instruction::AddLiquidityImbalance {
            parameters: AddLiquidityImbalanceParameters {
                max_amount_x: Some(100 * TOKENS),
                max_amount_y: Some(500 * TOKENS),
                slippage: AddLiquidityImbalanceSlippage {
                    sqrt_price_slippage: None,
                    min_liquidity: None,
                },
                expected_layout_version: None,
                index: 0,
            },
            remaining_account_info: provider.market.transfer_hooks().0,
        },
    );
    provider.send(add_imbalance);
    let imbalanced = provider.balances();
    assert_between(weighted, imbalanced, 100 * TOKENS);

    let remove = provider.remove_liquidity(100 * TOKENS, 99 * TOKENS);
    provider.send(remove);
    let removed = provider.balances();
    assert_between(imbalanced, removed, 100 * TOKENS);

    let remove_all = provider.market.remove_liquidity_by_bps(
        &provider.position,
        &provider.owner.pubkey(),
        10_000,
    );
    provider
        .market
        .send(remove_all, &[&provider.owner])
        .unwrap();
    assert_between(removed, provider.balances(), 200 * TOKENS);
}

#[test]
fn adds_and_removes_liquidity() {
    assert_adds_and_removes(&mut Provider::new(Market::new()));
}

#[test]
fn adds_and_removes_liquidity_of_a_transfer_hook_mint() {
    let mut provider = Provider::new(Market::with_transfer_hook());
    let token_x = provider.market.token_x;
    let transfers = provider.market.hook_count(&token_x);

    assert_adds_and_removes(&mut provider);

    assert_eq!(provider.market.hook_count(&token_x), transfers + 5);
}

#[test]
fn remove_liquidity_fails_below_the_minimum_amounts() {
    let mut provider = Provider::new(Market::new());
    let add = provider.market.add_liquidity(
        &provider.position,
        &provider.owner.pubkey(),
        100 * TOKENS,
        101 * TOKENS,
    );
    provider.market.send(add, &[&provider.owner]).unwrap();

    let mut remove = provider.remove_liquidity(100 * TOKENS, 110 * TOKENS);
    remove
        .accounts
        .extend(provider.market.tick_arrays(&[TICK_RANGE]));
    let failure = provider
        .market
        .send(remove, &[&provider.owner])
        .unwrap_err();

    assert_custom_error(failure, DlmmProError::ExceededSlippage);
}
