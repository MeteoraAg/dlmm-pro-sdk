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
        state::Mint,
    },
};
use cpi_example::dlmm_pro::{
    self,
    accounts::Pool,
    client::{accounts, args},
    constants::{FEE_DENOMINATOR, MAX_TICKS_PER_ARRAY_U64},
    types::{
        AccountsType, AddLiquidityParameters, BaseFeeConfigParameters, DynamicConfigParameters,
        InitializePoolWithDynamicParameters, OpenPositionParameters, PoolFeeParameters,
        RemainingAccountsInfo, RemainingAccountsSlice, RemoveLiquidityByBpsParameters,
        StaticConfigParameters, SwapExactInParameters, TickRange,
    },
};
use litesvm::{
    types::{FailedTransactionMetadata, TransactionMetadata},
    LiteSVM,
};
use litesvm_token::{CreateAssociatedTokenAccount, CreateMint, MintTo};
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

/// A pair of mints and, unless made with [Market::mints], a pool of them with a price of 1 and a 1%
/// fee. Token X is a Token 2022 mint, token Y an SPL Token mint.
pub struct Market {
    pub svm: LiteSVM,
    pub pool: Pubkey,
    pub token_x: Token,
    pub token_y: Token,
    pub minter: Keypair,
    operator: Keypair,
    configs: u64,
}

#[derive(Clone, Copy)]
pub struct Token {
    pub mint: Pubkey,
    pub program: Pubkey,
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
            nft_account: nft_account(&nft_mint, owner),
            address: dlmm_pro_pda(&[b"position", nft_mint.as_ref()]),
        }
    }
}

impl Market {
    /// The mints and an operator, without a pool.
    pub fn mints(has_transfer_hook: bool) -> Self {
        let mut svm = LiteSVM::new();
        let example = env!("CARGO_MANIFEST_DIR");
        svm.add_program_from_file(
            cpi_example::ID,
            format!("{example}/target/deploy/cpi_example.so"),
        )
        .expect("run `cargo build-sbf --arch v3` first");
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
        let operator = Keypair::new();
        for wallet in [&minter, &operator] {
            svm.airdrop(&wallet.pubkey(), 10_000_000_000).unwrap();
        }
        let mint_x = if has_transfer_hook {
            create_transfer_hook_mint(&mut svm, &minter)
        } else {
            create_mint(&mut svm, &minter, spl_token_2022::ID)
        };
        let mint_y = create_mint(&mut svm, &minter, spl_token::ID);

        let mut market = Self {
            svm,
            pool: Pubkey::default(),
            token_x: Token {
                mint: mint_x,
                program: spl_token_2022::ID,
                has_transfer_hook,
            },
            token_y: Token {
                mint: mint_y,
                program: spl_token::ID,
                has_transfer_hook: false,
            },
            minter,
            operator,
            configs: 0,
        };

        // The test build of DLMM Pro lets any wallet create an operator.
        let operator = market.operator.pubkey();
        let create_operator = instruction(
            dlmm_pro::ID,
            accounts::CreateOperatorAccount {
                operator: market.operator_account(),
                whitelisted_address: operator,
                signer: operator,
                payer: operator,
                system_program: System::id(),
            },
            args::CreateOperatorAccount { permission: 1 },
        );
        market.send_as_operator(create_operator);
        market
    }

    /// A pool with liquidity of another wallet.
    pub fn new() -> Self {
        Self::seeded(false)
    }

    /// Token X has a transfer hook.
    pub fn with_transfer_hook() -> Self {
        Self::seeded(true)
    }

    fn seeded(has_transfer_hook: bool) -> Self {
        let mut market = Self::mints(has_transfer_hook);
        let lp = market.funded_wallet(1_000_000 * TOKENS);
        market.create_pool(0, &lp.pubkey());
        let position = market.open_position(&lp);
        let add = market.add_liquidity(&position, &lp.pubkey(), 100_000 * TOKENS, u64::MAX);
        market.send(add, &[&lp]).unwrap();
        market
    }

    /// Creates a static config and a pool of it that anyone may create.
    pub fn create_pool(&mut self, extensions: u8, creator: &Pubkey) {
        let config = self.create_static_config(extensions, Pubkey::default());
        let payer = self.funded_wallet(0);
        let initialize = self.initialize_static_pool(config, &payer.pubkey(), creator);
        self.send(initialize, &[&payer]).unwrap();
    }

    fn operator_account(&self) -> Pubkey {
        dlmm_pro_pda(&[b"operator", self.operator.pubkey().as_ref()])
    }

    fn send_as_operator(&mut self, instruction: Instruction) {
        let operator = self.operator.insecure_clone();
        self.send(instruction, &[&operator]).unwrap();
    }

    pub fn create_static_config(&mut self, extensions: u8, authority: Pubkey) -> Pubkey {
        let index = self.configs;
        self.configs += 1;
        let config = dlmm_pro_pda(&[b"s_config", &index.to_le_bytes()]);
        let operator = self.operator.pubkey();
        let create = instruction(
            dlmm_pro::ID,
            accounts::CreateStaticConfig {
                config,
                operator: self.operator_account(),
                signer: operator,
                payer: operator,
                system_program: System::id(),
                event_authority: event_authority(),
                program: dlmm_pro::ID,
            },
            args::CreateStaticConfig {
                index,
                config_parameters: StaticConfigParameters {
                    pool_fees: pool_fees(),
                    tick_spacing: TICK_SPACING,
                    collect_fee_mode: 0,
                    activation_type: 1,
                    extensions,
                    pool_creator_authority: Some(authority),
                },
            },
        );
        self.send_as_operator(create);
        config
    }

    /// The authority of a dynamic config is also the partner of its pools.
    pub fn create_dynamic_config(&mut self, authority: Pubkey) -> Pubkey {
        let index = 0u64;
        let config = dlmm_pro_pda(&[b"d_config", authority.as_ref(), &index.to_le_bytes()]);
        let operator = self.operator.pubkey();
        let create = instruction(
            dlmm_pro::ID,
            accounts::CreateDynamicConfig {
                config,
                operator: self.operator_account(),
                signer: operator,
                payer: operator,
                system_program: System::id(),
                pool_creator_authority: authority,
                event_authority: event_authority(),
                program: dlmm_pro::ID,
            },
            args::CreateDynamicConfig {
                index,
                config_parameters: DynamicConfigParameters {
                    permission: 0,
                    partner_fee_bps: 1_000,
                },
            },
        );
        self.send_as_operator(create);
        config
    }

    /// A badge of the access registry, which a transfer hook mint needs.
    pub fn token_badge(&mut self, token: &Token) -> Option<Pubkey> {
        if !token.has_transfer_hook {
            return None;
        }
        let operator = self.operator.pubkey();
        let operator_account =
            Pubkey::find_program_address(&[b"operator", operator.as_ref()], &access_registry::ID).0;
        let token_badge = Pubkey::find_program_address(
            &[b"token_badge", token.mint.as_ref()],
            &access_registry::ID,
        )
        .0;
        // The test build of the registry lets any wallet create an operator.
        let create_operator = instruction(
            access_registry::ID,
            access_registry::client::accounts::CreateOperatorAccount {
                operator: operator_account,
                whitelisted_address: operator,
                signer: operator,
                payer: operator,
                system_program: System::id(),
            },
            access_registry::client::args::CreateOperatorAccount { permission: 1 },
        );
        self.send_as_operator(create_operator);
        let create_badge = instruction(
            access_registry::ID,
            access_registry::client::accounts::CreateTokenBadge {
                token_badge,
                token_mint: token.mint,
                operator: operator_account,
                signer: operator,
                payer: operator,
                system_program: System::id(),
            },
            access_registry::client::args::CreateTokenBadge { mint_score: 0 },
        );
        self.send_as_operator(create_badge);
        Some(token_badge)
    }

    /// The address of a pool of a config. Sets it as the market's pool.
    pub fn use_config_pool(&mut self, config: Pubkey) -> Pubkey {
        let (x, y) = (self.token_x.mint, self.token_y.mint);
        self.pool = dlmm_pro_pda(&[
            b"pool",
            config.as_ref(),
            x.max(y).as_ref(),
            x.min(y).as_ref(),
        ]);
        self.pool
    }

    pub fn initialize_static_pool(
        &mut self,
        config: Pubkey,
        payer: &Pubkey,
        creator: &Pubkey,
    ) -> Instruction {
        self.use_config_pool(config);
        let token_badge_x = self.token_badge(&self.token_x.clone());
        let (token_x, token_y) = (self.token_x, self.token_y);
        instruction(
            cpi_example::ID,
            cpi_example::accounts::InitializePoolWithStaticConfig {
                pool: self.pool,
                token_x_mint: token_x.mint,
                token_y_mint: token_y.mint,
                config,
                tick_array_bitmap_extension: None,
                oracle: self.oracle(),
                pool_authority: pool_authority(),
                reserve_x: self.reserve(&token_x),
                reserve_y: self.reserve(&token_y),
                token_badge_x,
                token_badge_y: None,
                creator: *creator,
                payer: *payer,
                pool_creator_authority: Pubkey::default(),
                token_x_program: token_x.program,
                token_y_program: token_y.program,
                system_program: System::id(),
                dlmm_pro_event_authority: event_authority(),
                dlmm_pro_program: dlmm_pro::ID,
            },
            cpi_example::instruction::InitializePoolWithStaticConfig {
                initial_sqrt_price: SQRT_PRICE_ONE,
            },
        )
    }

    /// Opens a position over `TICK_RANGE` that the owner pays for.
    pub fn open_position(&mut self, owner: &Keypair) -> Position {
        let nft_mint = Keypair::new();
        let position = Position::new(nft_mint.pubkey(), &owner.pubkey());
        let mut open = instruction(
            cpi_example::ID,
            cpi_example::accounts::OpenPosition {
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
                dlmm_pro_event_authority: event_authority(),
                dlmm_pro_program: dlmm_pro::ID,
            },
            cpi_example::instruction::OpenPosition {
                parameters: OpenPositionParameters {
                    tick_ranges: vec![TICK_RANGE],
                },
            },
        );
        open.accounts.extend(self.tick_arrays(&[TICK_RANGE]));
        self.send(open, &[owner, &nft_mint]).unwrap();
        position
    }

    /// Adds liquidity to the first range of the position.
    pub fn add_liquidity(
        &self,
        position: &Position,
        owner: &Pubkey,
        amount: u64,
        maximum_amount: u64,
    ) -> Instruction {
        let (token_x, token_y) = (self.token_x, self.token_y);
        let (remaining_account_info, hook_accounts) = self.transfer_hooks();
        let mut add = instruction(
            cpi_example::ID,
            cpi_example::accounts::AddLiquidity {
                pool: self.pool,
                pool_authority: pool_authority(),
                position: position.address,
                nft_account: position.nft_account,
                tick_array_bitmap_extension: None,
                user_token_x: token_x.account(owner),
                user_token_y: token_y.account(owner),
                reserve_x: self.reserve(&token_x),
                reserve_y: self.reserve(&token_y),
                token_x_mint: token_x.mint,
                token_y_mint: token_y.mint,
                signer: *owner,
                token_x_program: token_x.program,
                token_y_program: token_y.program,
                dlmm_pro_event_authority: event_authority(),
                dlmm_pro_program: dlmm_pro::ID,
            },
            cpi_example::instruction::AddLiquidity {
                parameters: AddLiquidityParameters {
                    max_amount_x: maximum_amount,
                    max_amount_y: maximum_amount,
                    expected_layout_version: None,
                    bitmap: 1,
                    liquidities: vec![liquidity(amount)],
                },
                remaining_account_info,
            },
        );
        add.accounts.extend(hook_accounts);
        add.accounts.extend(self.tick_arrays(&[TICK_RANGE]));
        add
    }

    /// Removes a share of the liquidity of the position, which has the one range `TICK_RANGE`.
    pub fn remove_liquidity_by_bps(
        &self,
        position: &Position,
        owner: &Pubkey,
        bps: u16,
    ) -> Instruction {
        let (token_x, token_y) = (self.token_x, self.token_y);
        let (remaining_account_info, hook_accounts) = self.transfer_hooks();
        let mut remove = instruction(
            cpi_example::ID,
            cpi_example::accounts::RemoveLiquidityByBps {
                pool: self.pool,
                pool_authority: pool_authority(),
                position: position.address,
                nft_account: position.nft_account,
                tick_array_bitmap_extension: None,
                user_token_x: token_x.account(owner),
                user_token_y: token_y.account(owner),
                reserve_x: self.reserve(&token_x),
                reserve_y: self.reserve(&token_y),
                token_x_mint: token_x.mint,
                token_y_mint: token_y.mint,
                signer: *owner,
                token_x_program: token_x.program,
                token_y_program: token_y.program,
                memo_program: MEMO_PROGRAM_ID,
                dlmm_pro_event_authority: event_authority(),
                dlmm_pro_program: dlmm_pro::ID,
            },
            cpi_example::instruction::RemoveLiquidityByBps {
                parameters: RemoveLiquidityByBpsParameters {
                    min_amount_x: 0,
                    min_amount_y: 0,
                    expected_layout_version: None,
                    bps,
                    bitmap: None,
                },
                remaining_account_info,
            },
        );
        remove.accounts.extend(hook_accounts);
        remove.accounts.extend(self.tick_arrays(&[TICK_RANGE]));
        remove
    }

    pub fn swap_accounts(
        &self,
        user: &Pubkey,
        (input, output): (&Token, &Token),
    ) -> cpi_example::accounts::Swap {
        cpi_example::accounts::Swap {
            pool: self.pool,
            pool_authority: pool_authority(),
            tick_array_bitmap_extension: None,
            reserve_x: self.reserve(&self.token_x),
            reserve_y: self.reserve(&self.token_y),
            user_token_in: input.account(user),
            user_token_out: output.account(user),
            referral: None,
            token_x_mint: self.token_x.mint,
            token_y_mint: self.token_y.mint,
            oracle: self.oracle(),
            user: *user,
            token_x_program: self.token_x.program,
            token_y_program: self.token_y.program,
            memo_program: MEMO_PROGRAM_ID,
            dlmm_pro_event_authority: event_authority(),
            dlmm_pro_program: dlmm_pro::ID,
        }
    }

    /// The tick arrays that a swap of the input token can cross within `TICK_RANGE`, in swap
    /// direction.
    pub fn swap_tick_arrays(&self, input: &Token) -> Vec<AccountMeta> {
        // Selling X moves the price down to the lower tick, selling Y up to the upper tick.
        let next_tick = if input.mint == self.token_x.mint {
            TICK_RANGE.tick_lower_id
        } else {
            TICK_RANGE.tick_upper_id
        };
        vec![self.tick_array(next_tick)]
    }

    pub fn swap(
        &self,
        user: &Pubkey,
        (input, output): (&Token, &Token),
        input_amount: u64,
        minimum_output_amount: u64,
    ) -> Instruction {
        let (remaining_accounts_info, hook_accounts) = self.transfer_hooks();
        let mut swap = instruction(
            cpi_example::ID,
            self.swap_accounts(user, (input, output)),
            cpi_example::instruction::Swap {
                parameters: SwapExactInParameters {
                    input_amount,
                    minimum_output_amount,
                },
                remaining_accounts_info,
            },
        );
        swap.accounts.extend(hook_accounts);
        swap.accounts.extend(self.swap_tick_arrays(input));
        swap
    }

    /// Swaps in both directions, so that positions earn fees in both tokens.
    pub fn earn_fees(&mut self) {
        let trader = self.funded_wallet(100 * TOKENS);
        let (token_x, token_y) = (self.token_x, self.token_y);
        for tokens in [(&token_x, &token_y), (&token_y, &token_x)] {
            let swap = self.swap(&trader.pubkey(), tokens, 50 * TOKENS, 0);
            self.send(swap, &[&trader]).unwrap();
        }
    }

    pub fn oracle(&self) -> Pubkey {
        dlmm_pro_pda(&[b"oracle", self.pool.as_ref()])
    }

    pub fn reserve(&self, token: &Token) -> Pubkey {
        dlmm_pro_pda(&[b"reserve", token.mint.as_ref(), self.pool.as_ref()])
    }

    pub fn bitmap_extension(&self) -> Pubkey {
        dlmm_pro_pda(&[b"bitmap", self.pool.as_ref()])
    }

    pub fn tick_array_address(&self, index: i32) -> Pubkey {
        dlmm_pro_pda(&[b"tick_array", self.pool.as_ref(), &index.to_le_bytes()])
    }

    pub fn tick_array(&self, tick_id: i32) -> AccountMeta {
        AccountMeta::new(self.tick_array_address(tick_array_index(tick_id)), false)
    }

    /// The tick arrays of both ends of the ranges, in ascending order.
    pub fn tick_arrays(&self, ranges: &[TickRange]) -> Vec<AccountMeta> {
        let mut indexes: Vec<i32> = ranges
            .iter()
            .flat_map(|range| [range.tick_lower_id, range.tick_upper_id])
            .map(tick_array_index)
            .collect();
        indexes.sort();
        indexes.dedup();
        indexes
            .into_iter()
            .map(|index| AccountMeta::new(self.tick_array_address(index), false))
            .collect()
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
        self.svm.airdrop(&wallet.pubkey(), 10_000_000_000).unwrap();
        for token in [self.token_x, self.token_y] {
            self.create_token_account(&token.mint, &token.program, &wallet.pubkey(), amount);
        }
        wallet
    }

    /// Creates the owner's associated token account with `amount` of the mint.
    pub fn create_token_account(
        &mut self,
        mint: &Pubkey,
        program: &Pubkey,
        owner: &Pubkey,
        amount: u64,
    ) -> Pubkey {
        let account = CreateAssociatedTokenAccount::new(&mut self.svm, &self.minter, mint)
            .owner(owner)
            .token_program_id(program)
            .send()
            .unwrap();
        MintTo::new(&mut self.svm, &self.minter, mint, &account, amount)
            .token_program_id(program)
            .send()
            .unwrap();
        account
    }

    pub fn balance(&self, token: &Token, owner: &Pubkey) -> u64 {
        self.token_amount(&token.account(owner))
    }

    pub fn balances(&self, owner: &Pubkey) -> [u64; 2] {
        [self.token_x, self.token_y].map(|token| self.balance(&token, owner))
    }

    pub fn token_amount(&self, account: &Pubkey) -> u64 {
        // The fields of an SPL Token account, which a Token 2022 account starts with.
        let data = self.svm.get_account(account).unwrap().data;
        u64::from_le_bytes(data[64..72].try_into().unwrap())
    }

    /// The number of transfers of the mint that its transfer hook has seen.
    pub fn hook_count(&self, token: &Token) -> u32 {
        let account = self.svm.get_account(&hook_counter(&token.mint)).unwrap();
        u32::from_le_bytes(account.data[8..12].try_into().unwrap())
    }

    /// Whether the account holds data. A closed account does not.
    pub fn exists(&self, address: &Pubkey) -> bool {
        self.svm
            .get_account(address)
            .is_some_and(|account| !account.data.is_empty())
    }

    pub fn data_len(&self, address: &Pubkey) -> usize {
        self.svm.get_account(address).unwrap().data.len()
    }

    /// The fixed part of a program account.
    pub fn read<T: bytemuck::AnyBitPattern>(&self, address: &Pubkey) -> T {
        let data = self.svm.get_account(address).unwrap().data;
        bytemuck::pod_read_unaligned(&data[8..8 + std::mem::size_of::<T>()])
    }

    pub fn pool_state(&self) -> Pool {
        self.read(&self.pool)
    }

    pub fn now(&self) -> u64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp as u64
    }

    pub fn warp(&mut self, seconds: u64) {
        let mut clock: Clock = self.svm.get_sysvar();
        clock.unix_timestamp += seconds as i64;
        self.svm.set_sysvar(&clock);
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

pub fn instruction(
    program_id: Pubkey,
    accounts: impl ToAccountMetas,
    args: impl InstructionData,
) -> Instruction {
    Instruction {
        program_id,
        accounts: accounts.to_account_metas(None),
        data: args.data(),
    }
}

pub fn pool_fees() -> PoolFeeParameters {
    let mut base_fee = [0; 31];
    base_fee[..8].copy_from_slice(&ONE_PERCENT.to_le_bytes());
    PoolFeeParameters {
        base_fee_parameter: BaseFeeConfigParameters {
            base_fee_mode: 0,
            data: base_fee,
        },
        dynamic_fee_parameter: None,
    }
}

pub fn pool_parameters() -> InitializePoolWithDynamicParameters {
    InitializePoolWithDynamicParameters {
        pool_fees: pool_fees(),
        tick_spacing: TICK_SPACING,
        collect_fee_mode: 0,
        initial_sqrt_price: SQRT_PRICE_ONE,
        activation_type: 1,
        activation_point: None,
        extensions: 0,
        pool_activation: None,
    }
}

pub fn create_mint(svm: &mut LiteSVM, minter: &Keypair, program: Pubkey) -> Pubkey {
    CreateMint::new(svm, minter)
        .decimals(6)
        .token_program_id(&program)
        .send()
        .unwrap()
}

pub fn nft_account(nft_mint: &Pubkey, owner: &Pubkey) -> Pubkey {
    get_associated_token_address_with_program_id(owner, nft_mint, &spl_token_2022::ID)
}

fn tick_array_index(tick_id: i32) -> i32 {
    tick_id.div_euclid(MAX_TICKS_PER_ARRAY_U64 as i32 * i32::from(TICK_SPACING))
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

pub fn dlmm_pro_pda(seeds: &[&[u8]]) -> Pubkey {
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
