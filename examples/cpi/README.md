# DLMM Pro CPI Example

An [Anchor](https://www.anchor-lang.com) program with one instruction per user-facing instruction of DLMM Pro. Each has the same name and arguments as the instruction it calls, and the user's wallet signs. `declare_program!` generates the CPI code from the SDK's IDL, and the tests run against the DLMM Pro binary in [`tests/fixtures`](../../tests/fixtures).

The instructions of the admin and operators are left out. The pool creator signs `initialize_reward` and `update_reward_authority` for reward index 0.

| Area                    | Instruction                                                                                              | What it does                                                                |
| ----------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Swaps                   | [`swap`](./src/instructions/swap.rs)                                                                     | Swaps an exact amount and returns what the user received.                   |
|                         | [`swap_partial_fill`](./src/instructions/swap_partial_fill.rs)                                           | Swaps as much of the input as it can and returns what the user received.    |
| Pools                   | [`initialize_pool_with_static_config`](./src/instructions/initialize_pool_with_static_config.rs)         | Creates a pool with the fees and settings of a static config.               |
|                         | [`initialize_pool_with_dynamic_config`](./src/instructions/initialize_pool_with_dynamic_config.rs)       | Creates a pool with the fees and settings the creator picks.                |
|                         | [`initialize_launch_pool`](./src/instructions/initialize_launch_pool.rs)                                 | Creates the launch pool of a token pair. The payer has to hold both tokens. |
|                         | [`initialize_tick_array`](./src/instructions/initialize_tick_array.rs)                                   | Creates a tick array of a pool.                                             |
|                         | [`initialize_tick_bitmap_extension`](./src/instructions/initialize_tick_bitmap_extension.rs)             | Creates the bitmap for the tick arrays far from the price of 1.             |
|                         | [`increase_oracle_length`](./src/instructions/increase_oracle_length.rs)                                 | Makes room for more price observations in a pool's oracle.                  |
| Positions               | [`open_position`](./src/instructions/open_position.rs)                                                   | Creates an empty position and mints its NFT to the owner.                   |
|                         | [`expand_position`](./src/instructions/expand_position.rs)                                               | Adds price ranges to a position.                                            |
|                         | [`remove_position`](./src/instructions/remove_position.rs)                                               | Removes empty price ranges from a position.                                 |
|                         | [`close_position`](./src/instructions/close_position.rs)                                                 | Closes an empty position and frees its rent.                                |
|                         | [`update_position_delegate_permission`](./src/instructions/update_position_delegate_permission.rs)       | Sets what the NFT's delegate may do with a position.                        |
| Liquidity               | [`add_liquidity`](./src/instructions/add_liquidity.rs)                                                   | Adds the given liquidity to ranges of a position.                           |
|                         | [`add_liquidity_by_weight`](./src/instructions/add_liquidity_by_weight.rs)                               | Adds liquidity to ranges of a position in proportion to their weights.      |
|                         | [`add_liquidity_imbalance`](./src/instructions/add_liquidity_imbalance.rs)                               | Adds as much liquidity to one range as the amounts allow.                   |
|                         | [`remove_liquidity`](./src/instructions/remove_liquidity.rs)                                             | Removes the given liquidity from ranges of a position.                      |
|                         | [`remove_liquidity_by_bps`](./src/instructions/remove_liquidity_by_bps.rs)                               | Removes a share of the liquidity of a position.                             |
| Fees and rewards        | [`refresh_fees_and_rewards`](./src/instructions/refresh_fees_and_rewards.rs)                             | Credits the fees and rewards earned so far to a position.                   |
|                         | [`claim_fee`](./src/instructions/claim_fee.rs)                                                           | Claims the fees credited to a position.                                     |
|                         | [`claim_reward`](./src/instructions/claim_reward.rs)                                                     | Claims a reward credited to a position.                                     |
| Locks                   | [`lock_vesting_position`](./src/instructions/lock_vesting_position.rs)                                   | Locks liquidity of a position, to be released on a schedule.                |
|                         | [`lock_permanent_position`](./src/instructions/lock_permanent_position.rs)                               | Locks liquidity of a position for good.                                     |
| Limit orders            | [`open_limit_order`](./src/instructions/open_limit_order.rs)                                             | Places a limit order and mints its NFT to the owner.                        |
|                         | [`cancel_limit_order`](./src/instructions/cancel_limit_order.rs)                                         | Withdraws ticks of a limit order, filled or not.                            |
|                         | [`close_limit_order`](./src/instructions/close_limit_order.rs)                                           | Closes an empty limit order and frees its rent.                             |
|                         | [`update_limit_order_delegate_permission`](./src/instructions/update_limit_order_delegate_permission.rs) | Sets what the NFT's delegate may do with a limit order.                     |
| Reward and partner side | [`initialize_reward`](./src/instructions/initialize_reward.rs)                                           | Adds a reward to a pool.                                                    |
|                         | [`set_reward_emission`](./src/instructions/set_reward_emission.rs)                                       | Funds a reward and sets how fast it pays out.                               |
|                         | [`update_reward_authority`](./src/instructions/update_reward_authority.rs)                               | Changes who manages a reward.                                               |
|                         | [`withdraw_ineligible_rewards`](./src/instructions/withdraw_ineligible_rewards.rs)                       | Returns the rewards of the time the pool had no active liquidity.           |
|                         | [`claim_partner_fee`](./src/instructions/claim_partner_fee.rs)                                           | Claims the partner's share of the fees.                                     |

`claim_fee` and `claim_reward` pay what is already credited to the position. Call `refresh_fees_and_rewards` first, in the same transaction.

## Remaining Accounts

The client passes these after the accounts of the instruction, in this order. The other instructions take none.

| Instruction                                                          | Transfer hook accounts     | Then tick arrays                     |
| -------------------------------------------------------------------- | -------------------------- | ------------------------------------ |
| `swap`, `swap_partial_fill`                                          | Token X, token Y, referral | In swap direction                    |
| `add_liquidity*`, `remove_liquidity*`                                | Token X, token Y           | Of the selected ranges               |
| `open_position`, `expand_position`                                   | None                       | Of the new ranges, ascending         |
| `remove_position`, `close_position`                                  | None                       | Of the ranges that go, ascending     |
| `refresh_fees_and_rewards`                                           | None                       | Of the ranges in `bitmap`, ascending |
| `claim_fee`, `claim_partner_fee`                                     | Token X, token Y           | None                                 |
| `claim_reward`, `set_reward_emission`, `withdraw_ineligible_rewards` | Reward mint                | None                                 |
| `open_limit_order`                                                   | The token deposited        | Of the order's ticks, ascending      |
| `cancel_limit_order`                                                 | Token X, token Y, referral | Of `tick_ids`                        |
| `close_limit_order`                                                  | None                       | Of the order's ticks, ascending      |

`remaining_accounts_info` (or `remaining_account_info`) tells DLMM Pro how many hook accounts each token has. Pass no slices for tokens without a transfer hook.

## Build and Test

You need Rust and the [Solana CLI](https://solana.com/docs/intro/installation) 4.1 or later. `--arch v3` builds for SBPF version 3, the only version that mainnet accepts for new programs.

```bash
cd examples/cpi
cargo build-sbf --arch v3
cargo test
```

The files in `idls` are symbolic links. If Git checked them out as text files, which it can do on Windows, replace them with copies of the files they point to.

The tests of transfer hook mints also load [a hook program](./tests/fixtures/transfer_hook_counter.so) that counts transfers, taken from the [DLMM SDK](https://github.com/MeteoraAg/dlmm-sdk/tree/main/artifacts).

## Use It in Your Program

1. Copy the instruction files you need, and `src/idl/dlmm-pro/dlmm_pro.json` into an `idls` folder next to your `Cargo.toml`. In this example `idls/dlmm_pro.json` is a link to that file.
2. Add [`declare_program!(dlmm_pro);`](https://www.anchor-lang.com/docs/features/declare-program) to your `lib.rs` and the dependencies of [`Cargo.toml`](./Cargo.toml) to yours. The instruction files import `crate::dlmm_pro`, the module it generates from the IDL.
3. Set your own program ID in `declare_id!`.

Keep these properties when you change the code:

- `Program<'info, DlmmPro>` pins the program that receives the signatures.
- The caller sets the amount limits. Quote off-chain with the SDK and pass the limit in. A limit calculated on-chain from the pool's current price moves with that price and protects nothing. A minimum of 0 accepts any amount.
- `swap` spends the whole input or fails. `swap_partial_fill` can spend less.
- Call `reload()` on a token account before you read its balance after a CPI.
- When a PDA of your program owns the position, sign with `CpiContext::new_with_signer` and its seeds, and make `refresh_fees_and_rewards` a CPI too. DLMM Pro pays to any token account the owner passes, and lets an approved delegate of the position NFT add liquidity, so check who owns the receiving token accounts and the NFT account.
- A static config can name a `pool_creator_authority`. The client then marks that account as a signer.
- Pass `tick_array_bitmap_extension` for a pool that has one.
- `close_position` sends all the freed rent to `rent_receiver`, the tick array rent included.

The [CPI guide](https://docs.meteora.ag/developer-guides/dlmm-pro/rust-integration/cpi) explains more. This program is an example and has not been audited.
