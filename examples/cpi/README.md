# DLMM Pro CPI Example

An [Anchor](https://www.anchor-lang.com) program that calls DLMM Pro. `declare_program!` generates the CPI code from the SDK's IDL, and the tests run against the DLMM Pro binary in [`tests/fixtures`](../../tests/fixtures).

| Instruction                                                  | Calls                                      | Signs the CPI                                          |
| ------------------------------------------------------------ | ------------------------------------------ | ------------------------------------------------------ |
| [`swap`](./src/instructions/swap.rs)                         | `swap`                                     | The user                                               |
| [`open_position`](./src/instructions/open_position.rs)       | `open_position`                            | The authority, who pays the rent, and the new NFT mint |
| [`add_liquidity`](./src/instructions/manage_liquidity.rs)    | `add_liquidity`                            | The treasury PDA                                       |
| [`claim_fee`](./src/instructions/manage_liquidity.rs)        | `refresh_fees_and_rewards` and `claim_fee` | The treasury PDA                                       |
| [`remove_liquidity`](./src/instructions/manage_liquidity.rs) | `remove_liquidity`                         | The treasury PDA                                       |
| [`close_position`](./src/instructions/close_position.rs)     | `close_position`                           | The treasury PDA                                       |
| [`withdraw`](./src/instructions/withdraw.rs)                 | `transfer_checked` of the token program    | The treasury PDA                                       |

The treasury is a PDA of the authority's address. It owns the position NFT and two token accounts. To fund it, send tokens to those accounts. Fees and removed liquidity come back to them, and `withdraw` sends them to the authority. It sends no memo, so the authority's token account must not require one.

## Remaining Accounts

The client passes these after the accounts of the instruction. Accounts of a transfer hook come first, then tick arrays.

| Instruction                         | Transfer hook accounts | Tick arrays                              |
| ----------------------------------- | ---------------------- | ---------------------------------------- |
| `swap`                              | Token X, token Y       | In swap direction                        |
| `add_liquidity`, `remove_liquidity` | Token X, token Y       | Of the selected slots                    |
| `claim_fee`                         | Token X, token Y       | Of the slots in `bitmap`                 |
| `open_position`, `close_position`   | None                   | Of every tick of the position, ascending |
| `withdraw`                          | The token withdrawn    | None                                     |

`remaining_accounts_info` tells DLMM Pro how many hook accounts each token has. Pass no slices for tokens without a transfer hook. `withdraw` calls the token program, so it takes the hook accounts alone.

## Build and Test

You need Rust and the [Solana CLI](https://solana.com/docs/intro/installation).

```bash
cd examples/cpi
cargo build-sbf
cargo test
```

The tests of transfer hook mints also load [a hook program](./tests/fixtures/transfer_hook_counter.so) that counts transfers, taken from the [DLMM SDK](https://github.com/MeteoraAg/dlmm-sdk/tree/main/artifacts).

## Use It in Your Program

1. Copy the instructions you need, and `src/idl/dlmm-pro/dlmm_pro.json` into an `idls` folder next to your `Cargo.toml`. In this example `idls/dlmm_pro.json` is a link to that file.
2. Set your own program ID in `declare_id!`.
3. Replace the authority check with the rule your program needs. Whoever passes it controls the position and the tokens.

Keep these properties when you change the code:

- `Program<'info, DlmmPro>` pins the program that receives the signatures.
- DLMM Pro checks its pool accounts, but when the owner signs it pays to any token account it is given. Your program has to check who owns the destination.
- DLMM Pro lets an approved delegate of the position NFT add liquidity. Check that the treasury owns the NFT, or its tokens can go into someone else's position.
- `claim_fee` pays only the fees already credited to the position. Call `refresh_fees_and_rewards` first. Only the owner or a delegate can sign it, so a client cannot call it for a position that your program owns.
- The caller sets the amount limits. Quote off-chain with the SDK and pass the limit in. A limit calculated on-chain from the pool's current price moves with that price and protects nothing. In `claim_fee` and `remove_liquidity`, a minimum of 0 accepts any amount.
- `swap` spends the whole input or fails. The tick arrays have to cover enough liquidity for that.
- Pass `tick_array_bitmap_extension` for a pool that has one.
- `close_position` sends all the freed rent to `rent_receiver`, the tick array rent included.
- Call `reload()` on a token account before you read its balance after a CPI.

The [CPI guide](https://docs.meteora.ag/developer-guides/dlmm-pro/rust-integration/cpi) covers the other instructions. This program is an example and has not been audited.
