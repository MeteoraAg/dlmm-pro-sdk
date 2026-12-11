# dlmm-pro-commons

Off-chain math, quotes, account state, and PDA helpers for the DLMM Pro program. The crate is `publish = false`. Depend on it from git.

The `solana-v3` and `solana-v4` features select the Solana crates Anchor builds against, and `solana-v3` is the default. Anchor does not compile with both on, so a crate on Anchor's `solana-v4` feature depends on this one with `default-features = false, features = ["solana-v4"]`. The crate needs Anchor 1.2.1 or later.

`quote_exact_in` follows the on-chain swap loop, fees included, over the tick arrays `tick_arrays_for_swap` selects. It is a snapshot calculation: it returns the next price, tick and liquidity, but does not apply oracle, fee-growth, tick reward-growth, activation or post-swap variable-fee writes. Reparse account state before quoting another swap. Pass `swapper` to honor the pre-activation whitelist; `None` is conservative and does not bypass activation. `quote_partial_fill` does the same for `swap_partial_fill`: pass its `tick_id_limit` to `tick_arrays_for_swap` as well, which then ends at the tick array holding it. `claimable_fees` and `claimable_rewards` preview what a claim transfers once every position slot holding liquidity is refreshed.

`dlmm_pro::client::{accounts, args}` from `declare_program!` give each instruction's accounts and arguments. There is no RPC client and no higher-level instruction builder.

The `declare_program!` account types read the whole account after the discriminator as their header, so their `AccountDeserialize` panics on `Pool` accounts with extensions and on `TickArray`, `PositionArray`, `LimitOrder` and `Oracle` accounts. Parse those with `DynamicPool`, `DynamicTickArray`, `DynamicPositionArray`, `DynamicLimitOrder` and `DynamicOracle`. Parse the pool first, then pass `&pool.pool` to the tick-array and position-array parsers so they select the correct liquidity-mining layout.

Pinned to dlmm-pro release 0.2.0 (a869c2f). The LiteSVM tests load the binaries under `tests/fixtures/` at the repository root: the dlmm-pro 0.2.0 binary and the access-registry `d542263` binary, both built with `--features local`.
