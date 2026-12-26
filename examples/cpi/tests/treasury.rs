mod common;

use anchor_lang::{
    error::ErrorCode, prelude::*, solana_program::instruction::Instruction, InstructionData,
};
use anchor_spl::{associated_token, token_2022};
use common::*;
use cpi_example::{
    accounts,
    dlmm_pro::{
        self,
        error::DlmmProError,
        types::{AddLiquidityParameters, OpenPositionParameters, RemoveLiquidityParameters},
    },
    instruction, TREASURY_SEED,
};
use solana_keypair::Keypair;
use solana_signer::Signer;

struct Treasury {
    address: Pubkey,
    authority: Keypair,
    position: Position,
    market: Market,
}

impl Treasury {
    /// A treasury with an empty position and `amount` of each token.
    fn new(mut market: Market, amount: u64) -> Self {
        let authority = market.funded_wallet(0);
        let address = treasury_address(&authority.pubkey());
        market.fund(&address, amount);

        let nft_mint = Keypair::new();
        let position = Position::new(nft_mint.pubkey(), &address);
        let open_position = open_position(&market, &authority.pubkey(), &position);
        market
            .send(open_position, &[&authority, &nft_mint])
            .unwrap();

        Self {
            address,
            authority,
            position,
            market,
        }
    }

    /// The hook accounts come first, then the tick arrays.
    fn manage_liquidity(&self, args: impl InstructionData) -> Instruction {
        let (token_x, token_y) = (self.market.token_x, self.market.token_y);
        let mut instruction = Instruction {
            program_id: cpi_example::ID,
            accounts: accounts::ManageLiquidity {
                authority: self.authority.pubkey(),
                treasury: self.address,
                treasury_token_x: token_x.account(&self.address),
                treasury_token_y: token_y.account(&self.address),
                pool: self.market.pool,
                position: self.position.address,
                position_nft_account: self.position.nft_account,
                pool_authority: pool_authority(),
                tick_array_bitmap_extension: None,
                reserve_x: token_x.reserve,
                reserve_y: token_y.reserve,
                token_x_mint: token_x.mint,
                token_y_mint: token_y.mint,
                token_x_program: token_x.program,
                token_y_program: token_y.program,
                memo_program: MEMO_PROGRAM_ID,
                dlmm_pro_event_authority: event_authority(),
                dlmm_pro_program: dlmm_pro::ID,
            }
            .to_account_metas(None),
            data: args.data(),
        };
        instruction.accounts.extend(self.market.transfer_hooks().1);
        instruction.accounts.extend(self.market.tick_arrays());
        instruction
    }

    fn add_liquidity(&self, amount: u64, maximum_amount: u64) -> Instruction {
        self.manage_liquidity(instruction::AddLiquidity {
            parameters: AddLiquidityParameters {
                max_amount_x: maximum_amount,
                max_amount_y: maximum_amount,
                expected_layout_version: None,
                bitmap: 1,
                liquidities: vec![liquidity(amount)],
            },
            remaining_accounts_info: self.market.transfer_hooks().0,
        })
    }

    fn remove_liquidity(&self, amount: u64, minimum_amount: u64) -> Instruction {
        self.manage_liquidity(instruction::RemoveLiquidity {
            parameters: RemoveLiquidityParameters {
                min_amount_x: minimum_amount,
                min_amount_y: minimum_amount,
                expected_layout_version: None,
                bitmap: 1,
                liquidities: vec![liquidity(amount)],
            },
            remaining_accounts_info: self.market.transfer_hooks().0,
        })
    }

    fn claim_fee(&self, minimum_amount: u64) -> Instruction {
        self.manage_liquidity(instruction::ClaimFee {
            bitmap: 1,
            minimum_amount_x: minimum_amount,
            minimum_amount_y: minimum_amount,
            remaining_accounts_info: self.market.transfer_hooks().0,
        })
    }

    fn close_position(&self) -> Instruction {
        let mut instruction = Instruction {
            program_id: cpi_example::ID,
            accounts: accounts::ClosePosition {
                authority: self.authority.pubkey(),
                treasury: self.address,
                pool: self.market.pool,
                position: self.position.address,
                position_nft_mint: self.position.nft_mint,
                position_nft_account: self.position.nft_account,
                pool_authority: pool_authority(),
                token_2022_program: token_2022::ID,
                dlmm_pro_event_authority: event_authority(),
                dlmm_pro_program: dlmm_pro::ID,
            }
            .to_account_metas(None),
            data: instruction::ClosePosition {}.data(),
        };
        instruction.accounts.extend(self.market.tick_arrays());
        instruction
    }

    fn withdraw(&self, token: &Token, amount: u64) -> Instruction {
        let mut instruction = Instruction {
            program_id: cpi_example::ID,
            accounts: accounts::Withdraw {
                authority: self.authority.pubkey(),
                treasury: self.address,
                treasury_token_account: token.account(&self.address),
                authority_token_account: token.account(&self.authority.pubkey()),
                mint: token.mint,
                token_program: token.program,
            }
            .to_account_metas(None),
            data: instruction::Withdraw { amount }.data(),
        };
        instruction.accounts.extend(token.hook_accounts());
        instruction
    }

    fn send(&mut self, instruction: Instruction) {
        self.market.send(instruction, &[&self.authority]).unwrap();
    }

    fn fail(&mut self, instruction: Instruction, error: impl Into<u32>) {
        let failure = self
            .market
            .send(instruction, &[&self.authority])
            .unwrap_err();
        assert_custom_error(failure, error);
    }

    /// Swaps in both directions, so that the position earns fees in both tokens.
    fn earn_fees(&mut self) {
        let trader = self.market.funded_wallet(100 * TOKENS);
        let (token_x, token_y) = (self.market.token_x, self.market.token_y);
        for tokens in [(&token_x, &token_y), (&token_y, &token_x)] {
            let swap = self.market.swap(&trader.pubkey(), tokens, 50 * TOKENS, 0);
            self.market.send(swap, &[&trader]).unwrap();
        }
    }

    fn balances(&self) -> [u64; 2] {
        [self.market.token_x, self.market.token_y]
            .map(|token| self.market.balance(&token, &self.address))
    }
}

fn treasury_address(authority: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[TREASURY_SEED, authority.as_ref()], &cpi_example::ID).0
}

fn open_position(market: &Market, authority: &Pubkey, position: &Position) -> Instruction {
    let mut instruction = Instruction {
        program_id: cpi_example::ID,
        accounts: accounts::OpenPosition {
            authority: *authority,
            treasury: treasury_address(authority),
            pool: market.pool,
            position_nft_mint: position.nft_mint,
            position_nft_account: position.nft_account,
            position: position.address,
            pool_authority: pool_authority(),
            token_2022_program: token_2022::ID,
            system_program: System::id(),
            associated_token_program: associated_token::ID,
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        }
        .to_account_metas(None),
        data: instruction::OpenPosition {
            parameters: OpenPositionParameters {
                tick_ranges: vec![TICK_RANGE],
            },
        }
        .data(),
    };
    instruction.accounts.extend(market.tick_arrays());
    instruction
}

fn assert_position_lifecycle(mut treasury: Treasury) {
    treasury.send(treasury.add_liquidity(900 * TOKENS, 901 * TOKENS));
    let added = treasury.balances();
    assert!(added
        .iter()
        .all(|amount| (99 * TOKENS..101 * TOKENS).contains(amount)));

    treasury.earn_fees();
    treasury.send(treasury.claim_fee(1));
    let claimed = treasury.balances();
    assert!(claimed[0] > added[0] && claimed[1] > added[1]);

    treasury.send(treasury.remove_liquidity(900 * TOKENS, 890 * TOKENS));
    let removed = treasury.balances();
    assert!(removed[0] >= claimed[0] + 890 * TOKENS && removed[1] >= claimed[1] + 890 * TOKENS);

    let authority = treasury.authority.pubkey();
    let lamports = treasury.market.svm.get_balance(&authority).unwrap();
    treasury.send(treasury.close_position());
    assert!(treasury.market.svm.get_balance(&authority).unwrap() > lamports);

    for (token, amount) in [treasury.market.token_x, treasury.market.token_y]
        .into_iter()
        .zip(removed)
    {
        treasury.send(treasury.withdraw(&token, amount));
        assert_eq!(treasury.market.balance(&token, &authority), amount);
    }
    assert_eq!(treasury.balances(), [0, 0]);
}

#[test]
fn manages_a_position_from_creation_to_close() {
    assert_position_lifecycle(Treasury::new(Market::new(), 1_000 * TOKENS));
}

#[test]
fn manages_a_position_with_a_transfer_hook_mint() {
    assert_position_lifecycle(Treasury::new(Market::with_transfer_hook(), 1_000 * TOKENS));
}

#[test]
fn liquidity_changes_and_claims_fail_outside_the_amount_limits() {
    let mut treasury = Treasury::new(Market::new(), 1_000 * TOKENS);
    let add = treasury.add_liquidity(900 * TOKENS, 890 * TOKENS);
    treasury.fail(add, DlmmProError::ExceededSlippage);

    treasury.send(treasury.add_liquidity(900 * TOKENS, 901 * TOKENS));
    treasury.earn_fees();
    let claim = treasury.claim_fee(TOKENS);
    treasury.fail(claim, DlmmProError::ExceededSlippage);

    let remove = treasury.remove_liquidity(900 * TOKENS, 910 * TOKENS);
    treasury.fail(remove, DlmmProError::ExceededSlippage);
}

#[test]
fn only_the_authority_can_use_its_treasury() {
    let mut treasury = Treasury::new(Market::new(), 1_000 * TOKENS);
    let intruder = treasury.market.funded_wallet(0);
    let nft_mint = Keypair::new();
    let position = Position::new(nft_mint.pubkey(), &treasury.address);

    let mut open = open_position(&treasury.market, &treasury.authority.pubkey(), &position);
    replace_account(&mut open, treasury.authority.pubkey(), intruder.pubkey());
    let failure = treasury
        .market
        .send(open, &[&intruder, &nft_mint])
        .unwrap_err();
    assert_custom_error(failure, ErrorCode::ConstraintSeeds);

    for mut instruction in [
        treasury.add_liquidity(900 * TOKENS, 901 * TOKENS),
        treasury.claim_fee(0),
        treasury.remove_liquidity(900 * TOKENS, 0),
        treasury.close_position(),
        treasury.withdraw(&treasury.market.token_x, TOKENS),
    ] {
        replace_account(
            &mut instruction,
            treasury.authority.pubkey(),
            intruder.pubkey(),
        );
        let failure = treasury.market.send(instruction, &[&intruder]).unwrap_err();
        assert_custom_error(failure, ErrorCode::ConstraintSeeds);
    }
}

#[test]
fn fees_go_only_to_the_treasury() {
    let mut treasury = Treasury::new(Market::new(), 1_000 * TOKENS);
    let other_wallet = treasury.market.funded_wallet(0).pubkey();
    let token_x = treasury.market.token_x;

    let mut claim = treasury.claim_fee(0);
    replace_account(
        &mut claim,
        token_x.account(&treasury.address),
        token_x.account(&other_wallet),
    );

    treasury.fail(claim, ErrorCode::ConstraintTokenOwner);
}

#[test]
fn liquidity_goes_only_into_a_position_the_treasury_owns() {
    let other = Treasury::new(Market::new(), 0);
    let mut treasury = Treasury::new(other.market, 1_000 * TOKENS);
    treasury.position = other.position;

    let add = treasury.add_liquidity(900 * TOKENS, 901 * TOKENS);

    treasury.fail(add, ErrorCode::ConstraintTokenOwner);
}
