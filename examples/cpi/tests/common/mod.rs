// Each test file compiles this module and uses its own part of it.
#![allow(dead_code)]

use anchor_lang::{
    prelude::*,
    solana_program::instruction::{AccountMeta, Instruction},
    InstructionData,
};
use anchor_spl::{
    associated_token::{self, get_associated_token_address_with_program_id},
    token::spl_token,
    token_2022::spl_token_2022::{
        self,
        extension::{transfer_hook, ExtensionType},
        instruction::initialize_mint2,
        state::{Account as TokenAccount, Mint},
    },
};
use cpi_example::dlmm_pro::{
    self,
    client::{accounts, args},
    constants::{FEE_DENOMINATOR, MAX_TICKS_PER_ARRAY_U64},
    types::{
        AccountsType, AddLiquidityParameters, BaseFeeConfigParameters, OpenPositionParameters,
        PoolFeeParameters, RemainingAccountsInfo, RemainingAccountsSlice, StaticConfigParameters,
        TickRange,
    },
};
use litesvm::{
    types::{FailedTransactionMetadata, TransactionMetadata},
    LiteSVM,
};
use litesvm_token::{get_spl_account, CreateAssociatedTokenAccount, CreateMint, MintTo};
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_system_interface::instruction::create_account;
use solana_transaction::{InstructionError, Transaction, TransactionError};

declare_program!(access_registry);

pub const MEMO_PROGRAM_ID: Pubkey = pubkey!("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

/// The program of `tests/fixtures/transfer_hook_counter.so`, which counts the transfers of a mint.
const HOOK_PROGRAM_ID: Pubkey = pubkey!("abcSyangMHdGzUGKhBhKoQzSFdJKUdkPGf5cbXVHpEw");
const INITIALIZE_EXTRA_ACCOUNT_META_LIST: [u8; 8] = [92, 197, 174, 197, 41, 124, 19, 3];

pub const TOKENS: u64 = 1_000_000;

/// Every position in the tests covers the prices from about 1/4 to 4.
pub const TICK_RANGE: TickRange = TickRange {
    tick_lower_id: -13_864,
    tick_upper_id: 13_864,
};
const TICK_SPACING: u16 = 1;
const SQRT_PRICE_ONE: u128 = 1 << 64;
const ONE_PERCENT: u64 = FEE_DENOMINATOR / 100;

/// A pool with a price of 1 and a 1% fee. Token X is a Token 2022 mint, token Y an SPL Token mint.
pub struct Market {
    pub svm: LiteSVM,
    pub pool: Pubkey,
    pub token_x: Token,
    pub token_y: Token,
    minter: Keypair,
}

#[derive(Clone, Copy)]
pub struct Token {
    pub mint: Pubkey,
    pub program: Pubkey,
    pub reserve: Pubkey,
    pub has_transfer_hook: bool,
}

impl Token {
    /// The owner's associated token account.
    pub fn account(&self, owner: &Pubkey) -> Pubkey {
        get_associated_token_address_with_program_id(owner, &self.mint, &self.program)
    }

    /// The accounts that a transfer of this token needs for its transfer hook.
    pub fn hook_accounts(&self) -> Vec<AccountMeta> {
        if !self.has_transfer_hook {
            return vec![];
        }
        vec![
            AccountMeta::new_readonly(extra_account_meta_list(&self.mint), false),
            AccountMeta::new(hook_counter(&self.mint), false),
            AccountMeta::new_readonly(HOOK_PROGRAM_ID, false),
        ]
    }
}

pub struct Position {
    pub nft_mint: Pubkey,
    pub nft_account: Pubkey,
    pub address: Pubkey,
}

impl Position {
    pub fn new(nft_mint: Pubkey, owner: &Pubkey) -> Self {
        Self {
            nft_mint,
            nft_account: get_associated_token_address_with_program_id(
                owner,
                &nft_mint,
                &spl_token_2022::ID,
            ),
            address: dlmm_pro_pda(&[b"position", nft_mint.as_ref()]),
        }
    }
}

impl Market {
    pub fn new() -> Self {
        Self::create(false)
    }

    /// Token X has a transfer hook.
    pub fn with_transfer_hook() -> Self {
        Self::create(true)
    }

    fn create(has_transfer_hook: bool) -> Self {
        let mut svm = LiteSVM::new();
        let example = env!("CARGO_MANIFEST_DIR");
        svm.add_program_from_file(
            cpi_example::ID,
            format!("{example}/target/deploy/cpi_example.so"),
        )
        .expect("run `cargo build-sbf` first");
        for (program_id, path) in [
            (dlmm_pro::ID, "../../tests/fixtures/dlmm_pro.so"),
            (
                access_registry::ID,
                "../../tests/fixtures/access_registry.so",
            ),
            (HOOK_PROGRAM_ID, "tests/fixtures/transfer_hook_counter.so"),
        ] {
            svm.add_program_from_file(program_id, format!("{example}/{path}"))
                .unwrap();
        }
        // The program reads the time, and a new LiteSVM starts at 0.
        let mut clock: Clock = svm.get_sysvar();
        clock.unix_timestamp = 1_750_000_000;
        svm.set_sysvar(&clock);

        let minter = Keypair::new();
        svm.airdrop(&minter.pubkey(), 10_000_000_000).unwrap();
        let mut create_mint = |program: Pubkey| {
            CreateMint::new(&mut svm, &minter)
                .decimals(6)
                .token_program_id(&program)
                .send()
                .unwrap()
        };
        let mint_y = create_mint(spl_token::ID);
        let mint_x = if has_transfer_hook {
            create_transfer_hook_mint(&mut svm, &minter)
        } else {
            create_mint(spl_token_2022::ID)
        };

        let config = dlmm_pro_pda(&[b"s_config", &0u64.to_le_bytes()]);
        let pool = dlmm_pro_pda(&[
            b"pool",
            config.as_ref(),
            mint_x.max(mint_y).as_ref(),
            mint_x.min(mint_y).as_ref(),
        ]);
        let token = |mint: Pubkey, program: Pubkey, has_transfer_hook| Token {
            mint,
            program,
            reserve: dlmm_pro_pda(&[b"reserve", mint.as_ref(), pool.as_ref()]),
            has_transfer_hook,
        };

        let mut market = Self {
            svm,
            pool,
            token_x: token(mint_x, spl_token_2022::ID, has_transfer_hook),
            token_y: token(mint_y, spl_token::ID, false),
            minter,
        };
        // A transfer hook mint needs a token badge from the access registry.
        let token_badge_x = has_transfer_hook.then(|| market.create_token_badge(mint_x));
        market.initialize_pool(config, token_badge_x);
        market.add_initial_liquidity();
        market
    }

    fn create_token_badge(&mut self, mint: Pubkey) -> Pubkey {
        let operator = self.funded_wallet(0);
        let operator_account = Pubkey::find_program_address(
            &[b"operator", operator.pubkey().as_ref()],
            &access_registry::ID,
        )
        .0;
        let token_badge =
            Pubkey::find_program_address(&[b"token_badge", mint.as_ref()], &access_registry::ID).0;

        // The test build of the registry lets any wallet create an operator.
        let create_operator = Instruction {
            program_id: access_registry::ID,
            accounts: access_registry::client::accounts::CreateOperatorAccount {
                operator: operator_account,
                whitelisted_address: operator.pubkey(),
                signer: operator.pubkey(),
                payer: operator.pubkey(),
                system_program: System::id(),
            }
            .to_account_metas(None),
            data: access_registry::client::args::CreateOperatorAccount { permission: 1 }.data(),
        };
        self.send(create_operator, &[&operator]).unwrap();

        let create_badge = Instruction {
            program_id: access_registry::ID,
            accounts: access_registry::client::accounts::CreateTokenBadge {
                token_badge,
                token_mint: mint,
                operator: operator_account,
                signer: operator.pubkey(),
                payer: operator.pubkey(),
                system_program: System::id(),
            }
            .to_account_metas(None),
            data: access_registry::client::args::CreateTokenBadge { mint_score: 0 }.data(),
        };
        self.send(create_badge, &[&operator]).unwrap();
        token_badge
    }

    fn initialize_pool(&mut self, config: Pubkey, token_badge_x: Option<Pubkey>) {
        let operator = self.funded_wallet(0);
        let operator_account = dlmm_pro_pda(&[b"operator", operator.pubkey().as_ref()]);

        // The test build of DLMM Pro lets any wallet create an operator.
        let create_operator = Instruction {
            program_id: dlmm_pro::ID,
            accounts: accounts::CreateOperatorAccount {
                operator: operator_account,
                whitelisted_address: operator.pubkey(),
                signer: operator.pubkey(),
                payer: operator.pubkey(),
                system_program: System::id(),
            }
            .to_account_metas(None),
            data: args::CreateOperatorAccount { permission: 1 }.data(),
        };
        self.send(create_operator, &[&operator]).unwrap();

        let mut base_fee = [0; 31];
        base_fee[..8].copy_from_slice(&ONE_PERCENT.to_le_bytes());

        let create_config = Instruction {
            program_id: dlmm_pro::ID,
            accounts: accounts::CreateStaticConfig {
                config,
                operator: operator_account,
                signer: operator.pubkey(),
                payer: operator.pubkey(),
                system_program: System::id(),
                event_authority: event_authority(),
                program: dlmm_pro::ID,
            }
            .to_account_metas(None),
            data: args::CreateStaticConfig {
                index: 0,
                config_parameters: StaticConfigParameters {
                    pool_fees: PoolFeeParameters {
                        base_fee_parameter: BaseFeeConfigParameters {
                            base_fee_mode: 0,
                            data: base_fee,
                        },
                        dynamic_fee_parameter: None,
                    },
                    tick_spacing: TICK_SPACING,
                    collect_fee_mode: 0,
                    activation_type: 1,
                    extensions: 0,
                    pool_creator_authority: Some(Pubkey::default()),
                },
            }
            .data(),
        };
        self.send(create_config, &[&operator]).unwrap();

        let (token_x, token_y) = (self.token_x, self.token_y);
        let initialize_pool = Instruction {
            program_id: dlmm_pro::ID,
            accounts: accounts::InitializePoolWithStaticConfig {
                pool: self.pool,
                token_x_mint: token_x.mint,
                token_y_mint: token_y.mint,
                config,
                tick_array_bitmap_extension: None,
                oracle: self.oracle(),
                pool_authority: pool_authority(),
                reserve_x: token_x.reserve,
                reserve_y: token_y.reserve,
                token_badge_x,
                token_badge_y: None,
                creator: operator.pubkey(),
                payer: operator.pubkey(),
                pool_creator_authority: Pubkey::default(),
                token_x_program: token_x.program,
                token_y_program: token_y.program,
                system_program: System::id(),
                event_authority: event_authority(),
                program: dlmm_pro::ID,
            }
            .to_account_metas(None),
            data: args::InitializePoolWithStaticConfig {
                initial_sqrt_price: SQRT_PRICE_ONE,
            }
            .data(),
        };
        self.send(initialize_pool, &[&operator]).unwrap();
    }

    fn add_initial_liquidity(&mut self) {
        let owner = self.funded_wallet(1_000_000 * TOKENS);
        let nft_mint = Keypair::new();
        let position = Position::new(nft_mint.pubkey(), &owner.pubkey());
        let (token_x, token_y) = (self.token_x, self.token_y);

        let mut open_position = Instruction {
            program_id: dlmm_pro::ID,
            accounts: accounts::OpenPosition {
                pool: self.pool,
                pool_authority: pool_authority(),
                nft_mint: position.nft_mint,
                nft_account: position.nft_account,
                position: position.address,
                owner: owner.pubkey(),
                payer: owner.pubkey(),
                token_program: spl_token_2022::ID,
                system_program: System::id(),
                associated_token_program: associated_token::ID,
                event_authority: event_authority(),
                program: dlmm_pro::ID,
            }
            .to_account_metas(None),
            data: args::OpenPosition {
                parameters: OpenPositionParameters {
                    tick_ranges: vec![TICK_RANGE],
                },
            }
            .data(),
        };
        open_position.accounts.extend(self.tick_arrays());
        self.send(open_position, &[&owner, &nft_mint]).unwrap();

        let (remaining_account_info, hook_accounts) = self.transfer_hooks();
        let mut add_liquidity = Instruction {
            program_id: dlmm_pro::ID,
            accounts: accounts::AddLiquidity {
                pool: self.pool,
                pool_authority: pool_authority(),
                position: position.address,
                nft_account: position.nft_account,
                tick_array_bitmap_extension: None,
                user_token_x: token_x.account(&owner.pubkey()),
                user_token_y: token_y.account(&owner.pubkey()),
                reserve_x: token_x.reserve,
                reserve_y: token_y.reserve,
                token_x_mint: token_x.mint,
                token_y_mint: token_y.mint,
                signer: owner.pubkey(),
                token_x_program: token_x.program,
                token_y_program: token_y.program,
                event_authority: event_authority(),
                program: dlmm_pro::ID,
            }
            .to_account_metas(None),
            data: args::AddLiquidity {
                parameters: AddLiquidityParameters {
                    max_amount_x: u64::MAX,
                    max_amount_y: u64::MAX,
                    expected_layout_version: None,
                    bitmap: 1,
                    liquidities: vec![liquidity(100_000 * TOKENS)],
                },
                remaining_account_info,
            }
            .data(),
        };
        add_liquidity.accounts.extend(hook_accounts);
        add_liquidity.accounts.extend(self.tick_arrays());
        self.send(add_liquidity, &[&owner]).unwrap();
    }

    pub fn oracle(&self) -> Pubkey {
        dlmm_pro_pda(&[b"oracle", self.pool.as_ref()])
    }

    fn tick_array(&self, tick_id: i32) -> AccountMeta {
        let ticks_per_array = MAX_TICKS_PER_ARRAY_U64 as i32 * i32::from(TICK_SPACING);
        let index = tick_id.div_euclid(ticks_per_array);
        AccountMeta::new(
            dlmm_pro_pda(&[b"tick_array", self.pool.as_ref(), &index.to_le_bytes()]),
            false,
        )
    }

    /// The tick arrays of both ends of `TICK_RANGE`, in ascending order.
    pub fn tick_arrays(&self) -> [AccountMeta; 2] {
        [TICK_RANGE.tick_lower_id, TICK_RANGE.tick_upper_id].map(|tick| self.tick_array(tick))
    }

    /// The hook accounts of both tokens and the slices that describe them.
    pub fn transfer_hooks(&self) -> (RemainingAccountsInfo, Vec<AccountMeta>) {
        let mut slices = vec![];
        let mut hook_accounts = vec![];
        for (accounts_type, token) in [
            (AccountsType::TransferHookX, self.token_x),
            (AccountsType::TransferHookY, self.token_y),
        ] {
            let metas = token.hook_accounts();
            if !metas.is_empty() {
                slices.push(RemainingAccountsSlice {
                    accounts_type,
                    length: metas.len() as u8,
                });
                hook_accounts.extend(metas);
            }
        }
        (RemainingAccountsInfo { slices }, hook_accounts)
    }

    /// A wallet with SOL and `amount` of each token.
    pub fn funded_wallet(&mut self, amount: u64) -> Keypair {
        let wallet = Keypair::new();
        self.svm.airdrop(&wallet.pubkey(), 1_000_000_000).unwrap();
        self.fund(&wallet.pubkey(), amount);
        wallet
    }

    /// Creates the owner's token accounts with `amount` of each token.
    pub fn fund(&mut self, owner: &Pubkey, amount: u64) {
        for token in [self.token_x, self.token_y] {
            let account =
                CreateAssociatedTokenAccount::new(&mut self.svm, &self.minter, &token.mint)
                    .owner(owner)
                    .token_program_id(&token.program)
                    .send()
                    .unwrap();
            MintTo::new(&mut self.svm, &self.minter, &token.mint, &account, amount)
                .token_program_id(&token.program)
                .send()
                .unwrap();
        }
    }

    pub fn balance(&self, token: &Token, owner: &Pubkey) -> u64 {
        get_spl_account::<TokenAccount>(&self.svm, &token.account(owner))
            .unwrap()
            .amount
    }

    /// The number of transfers of the mint that its transfer hook has seen.
    pub fn hook_count(&self, token: &Token) -> u32 {
        let account = self.svm.get_account(&hook_counter(&token.mint)).unwrap();
        u32::from_le_bytes(account.data[8..12].try_into().unwrap())
    }

    pub fn swap(
        &self,
        user: &Pubkey,
        (input, output): (&Token, &Token),
        amount_in: u64,
        minimum_amount_out: u64,
    ) -> Instruction {
        let (remaining_accounts_info, hook_accounts) = self.transfer_hooks();
        // Selling X moves the price down to the lower tick, selling Y up to the upper tick.
        let next_tick = if input.mint == self.token_x.mint {
            TICK_RANGE.tick_lower_id
        } else {
            TICK_RANGE.tick_upper_id
        };
        let mut instruction = Instruction {
            program_id: cpi_example::ID,
            accounts: cpi_example::accounts::Swap {
                user: *user,
                input_token_account: input.account(user),
                output_token_account: output.account(user),
                pool: self.pool,
                pool_authority: pool_authority(),
                tick_array_bitmap_extension: None,
                reserve_x: self.token_x.reserve,
                reserve_y: self.token_y.reserve,
                token_x_mint: self.token_x.mint,
                token_y_mint: self.token_y.mint,
                oracle: self.oracle(),
                token_x_program: self.token_x.program,
                token_y_program: self.token_y.program,
                memo_program: MEMO_PROGRAM_ID,
                dlmm_pro_event_authority: event_authority(),
                dlmm_pro_program: dlmm_pro::ID,
            }
            .to_account_metas(None),
            data: cpi_example::instruction::Swap {
                amount_in,
                minimum_amount_out,
                remaining_accounts_info,
            }
            .data(),
        };
        instruction.accounts.extend(hook_accounts);
        instruction.accounts.push(self.tick_array(next_tick));
        instruction
    }

    /// Sends the instruction. The first signer pays the fee.
    pub fn send(
        &mut self,
        instruction: Instruction,
        signers: &[&Keypair],
    ) -> std::result::Result<TransactionMetadata, Box<FailedTransactionMetadata>> {
        self.svm.expire_blockhash();
        let transaction = Transaction::new_signed_with_payer(
            &[instruction],
            Some(&signers[0].pubkey()),
            signers,
            self.svm.latest_blockhash(),
        );
        self.svm.send_transaction(transaction).map_err(Box::new)
    }
}

/// A Token 2022 mint with the counter hook, ready for transfers.
fn create_transfer_hook_mint(svm: &mut LiteSVM, minter: &Keypair) -> Pubkey {
    let mint = Keypair::new();
    let space =
        ExtensionType::try_calculate_account_len::<Mint>(&[ExtensionType::TransferHook]).unwrap();
    let instructions = [
        create_account(
            &minter.pubkey(),
            &mint.pubkey(),
            svm.minimum_balance_for_rent_exemption(space),
            space as u64,
            &spl_token_2022::ID,
        ),
        transfer_hook::instruction::initialize(
            &spl_token_2022::ID,
            &mint.pubkey(),
            Some(minter.pubkey()),
            Some(HOOK_PROGRAM_ID),
        )
        .unwrap(),
        initialize_mint2(
            &spl_token_2022::ID,
            &mint.pubkey(),
            &minter.pubkey(),
            None,
            6,
        )
        .unwrap(),
        Instruction {
            program_id: HOOK_PROGRAM_ID,
            accounts: vec![
                AccountMeta::new(minter.pubkey(), true),
                AccountMeta::new(extra_account_meta_list(&mint.pubkey()), false),
                AccountMeta::new_readonly(mint.pubkey(), false),
                AccountMeta::new(hook_counter(&mint.pubkey()), false),
                AccountMeta::new_readonly(spl_token_2022::ID, false),
                AccountMeta::new_readonly(associated_token::ID, false),
                AccountMeta::new_readonly(System::id(), false),
            ],
            data: INITIALIZE_EXTRA_ACCOUNT_META_LIST.to_vec(),
        },
    ];
    let transaction = Transaction::new_signed_with_payer(
        &instructions,
        Some(&minter.pubkey()),
        &[minter, &mint],
        svm.latest_blockhash(),
    );
    svm.send_transaction(transaction).unwrap();
    mint.pubkey()
}

fn extra_account_meta_list(mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[b"extra-account-metas", mint.as_ref()], &HOOK_PROGRAM_ID).0
}

fn hook_counter(mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[b"counter", mint.as_ref()], &HOOK_PROGRAM_ID).0
}

/// Liquidity that takes about `amount` of each token over `TICK_RANGE` at a price of 1.
pub fn liquidity(amount: u64) -> u128 {
    u128::from(amount) * 2
}

pub fn pool_authority() -> Pubkey {
    dlmm_pro_pda(&[b"pool_auth"])
}

pub fn event_authority() -> Pubkey {
    dlmm_pro_pda(&[b"__event_authority"])
}

fn dlmm_pro_pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &dlmm_pro::ID).0
}

pub fn replace_account(instruction: &mut Instruction, from: Pubkey, to: Pubkey) {
    for account in &mut instruction.accounts {
        if account.pubkey == from {
            account.pubkey = to;
        }
    }
}

pub fn assert_custom_error(failure: Box<FailedTransactionMetadata>, error: impl Into<u32>) {
    assert_eq!(
        failure.err,
        TransactionError::InstructionError(0, InstructionError::Custom(error.into())),
        "{:#?}",
        failure.meta.logs,
    );
}
