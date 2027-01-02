# DLMM Pro SDK

TypeScript SDK, Rust crate, Go module and Python package for the Meteora DLMM
Pro program.

The function reference is in [docs.md](docs.md).

## Installation

```bash
pnpm add @meteora-ag/dlmm-pro-sdk @solana/kit
# or
npm install @meteora-ag/dlmm-pro-sdk @solana/kit
```

The SDK is built on [`@solana/kit`](https://github.com/anza-xyz/kit), a peer
dependency. Releases up to 0.2.0 are built on `@solana/web3.js` 1.x; the
changes are listed in [CHANGELOG.md](CHANGELOG.md).

## Client

```typescript
import { createSolanaRpc } from "@solana/kit";
import { DlmmProClient } from "@meteora-ag/dlmm-pro-sdk";

const rpc = createSolanaRpc("https://api.mainnet-beta.solana.com");
const client = new DlmmProClient(rpc);
```

`client.pool`, `client.position`, `client.limitOrder`, and `client.reward`
build the instructions of a transaction; `client.state` reads accounts. Builders resolve Token-2022
transfer-hook accounts and the pool's bitmap extension when you omit them,
and the limit-order builders derive their tick arrays. User token accounts
default to associated token accounts, created when missing, and native SOL is
wrapped and unwrapped in the same transaction.

A builder takes a `TransactionSigner` for each account that signs and an
`Address` for every other account, and returns `{ instructions }` with the
signers attached. Put the instructions in a transaction message, then sign
and send it:

```typescript
import {
  appendTransactionMessageInstructions,
  assertIsTransactionWithBlockhashLifetime,
  createSolanaRpcSubscriptions,
  createTransactionMessage,
  generateKeyPairSigner,
  pipe,
  sendAndConfirmTransactionFactory,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";

const rpcSubscriptions = createSolanaRpcSubscriptions(
  "wss://api.mainnet-beta.solana.com",
);
const sendAndConfirm = sendAndConfirmTransactionFactory({
  rpc,
  rpcSubscriptions,
});

async function send(instructions: Instruction[], feePayer: TransactionSigner) {
  const { value: latestBlockhash } = await rpc.getLatestBlockhash().send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const transaction = await signTransactionMessageWithSigners(message);
  assertIsTransactionWithBlockhashLifetime(transaction);
  await sendAndConfirm(transaction, { commitment: "confirmed" });
}
```

The examples below use this `send`.

## Swap

```typescript
const poolState = await client.state.fetchPool(pool);
const inputAmount = 1_000_000n;
const { quote, tickArrays, tickArrayBitmapExtension } =
  await client.pool.quoteExactIn({
    pool,
    inputAmount,
    swapForY: true, // sell X for Y
    swapper: user.address,
  });
if (quote.amountLeft !== 0n) {
  throw new Error("Not enough liquidity for this input");
}

const { instructions } = await client.pool.swap({
  pool,
  tokenXMint: poolState.tokenXMint,
  tokenYMint: poolState.tokenYMint,
  user,
  swapForY: true,
  tickArrays,
  tickArrayBitmapExtension,
  parameters: {
    inputAmount,
    minimumOutputAmount:
      (quote.transferFeeExcludedOutAmount * 9_950n) / 10_000n, // 0.5% slippage
  },
});
await send(instructions, user);
```

## Open a position and add liquidity

```typescript
const { tickSpacing, tickCurrentId, sqrtPrice } = poolState;
const aligned = Math.floor(tickCurrentId / tickSpacing) * tickSpacing;
const tickRanges = [
  {
    tickLowerId: aligned - 10 * tickSpacing,
    tickUpperId: aligned + 10 * tickSpacing,
  },
];

const nft = await generateKeyPairSigner();
const opened = await client.position.openPosition({
  pool,
  owner: owner.address,
  payer: owner,
  nftMint: nft,
  tickRanges,
});
await send(opened.instructions, owner);

const maxAmountX = 1_000_000n;
const maxAmountY = 1_000_000n;
const liquidity = getLiquidityFromAmounts({
  maxTokenX: maxAmountX,
  maxTokenY: maxAmountY,
  tickLowerId: tickRanges[0].tickLowerId,
  tickUpperId: tickRanges[0].tickUpperId,
  tickCurrentId,
  currentSqrtPrice: sqrtPrice,
});
const added = await client.position.addLiquidity({
  pool,
  nftMint: nft.address,
  owner: owner.address,
  signer: owner,
  tokenXMint: poolState.tokenXMint,
  tokenYMint: poolState.tokenYMint,
  tickRanges,
  parameters: {
    maxAmountX,
    maxAmountY,
    expectedLayoutVersion: null,
    bitmap: liquidityBitmap([0]), // slot 0
    liquidities: [liquidity],
  },
});
await send(added.instructions, owner);
```

`buildLiquidityShape`, `multiplierFromAmounts`, and `addLiquidityByWeight`
spread a deposit over many ranges with a Spot, Curve, BidAsk, Wave, or
custom profile; see [docs.md](docs.md#liquidity-shape-functions).

## Claim fees

```typescript
const claimable = await client.position.getClaimableFees({
  pool,
  nftMint: nft.address,
});
const { instructions } = await client.position.claimFee({
  pool,
  nftMint: nft.address,
  owner: owner.address,
  signer: owner,
  tokenXMint: poolState.tokenXMint,
  tokenYMint: poolState.tokenYMint,
  bitmap: claimable.bitmap,
  tickRanges: claimable.tickRanges,
});
await send(instructions, owner);
```

## Rust

`dlmm-pro-commons` in [commons/](commons) is for Rust integrators such as
aggregators. It is not on crates.io; depend on it from git:

```toml
[dependencies]
dlmm-pro-commons = { git = "https://github.com/MeteoraAg/dlmm-pro-sdk" }
```

It needs Anchor 1.2.1 or later and builds against the Solana 3 crates by
default. Anchor does not compile with its `solana-v3` and `solana-v4`
features both on, so a crate on `solana-v4` turns the default off:

```toml
[dependencies]
dlmm-pro-commons = { git = "https://github.com/MeteoraAg/dlmm-pro-sdk", default-features = false, features = ["solana-v4"] }
```

It provides the `declare_program!(dlmm_pro)` types and instruction structs,
PDAs and constants, parsers for the accounts with a dynamic tail
(`DynamicPool`, `DynamicTickArray`, `DynamicOracle`, `DynamicLimitOrder`,
`DynamicPositionArray`), `quote_exact_in` and `quote_partial_fill` with
`tick_arrays_for_swap`, Token-2022 transfer-fee and transfer-hook helpers,
and `claimable_fees` and `claimable_rewards`. `AccountDeserialize` on the
`declare_program!` account types panics on accounts with a dynamic tail; use
the `Dynamic*` parsers.

```rust
use dlmm_pro_commons::*;

let pool_state = DynamicPool::deserialize(&pool_account_data)?;
// The account at derive_tick_array_bitmap_extension(pool), once the pool has one.
let extension = if pool_state.pool.is_bitmap_extension_initialized() {
    Some(deserialize_anchor_pod_account::<TickArrayBitmapExtension>(&extension_account_data)?)
} else {
    None
};
let tick_arrays =
    tick_arrays_for_swap(pool, &pool_state.pool, extension.as_ref(), swap_for_y, 3, None)?;
// Fetch and parse the tick arrays and both mints, then:
let quote = quote_exact_in(QuoteExactInParams { /* pool address, parsed accounts, mint data, clock */ })?;
```

## Go

The Go SDK in [go/](go) has account readers, instruction builders, quotes,
liquidity shapes and helpers on top of
[solana-go](https://github.com/gagliardetto/solana-go):

```bash
go get github.com/MeteoraAg/dlmm-pro-sdk/go@latest
```

Usage is in [go/README.md](go/README.md).

## Python

The Python SDK in [python/](python) is for market makers. It quotes with limit
orders and liquidity ranges, follows a pool over a websocket, and is built on
[solana-py](https://github.com/michaelhly/solana-py) and
[solders](https://github.com/kevinheavey/solders):

```bash
pip install dlmm-pro-sdk
```

Usage is in [python/README.md](python/README.md).

## CPI Example

[`examples/cpi`](./examples/cpi) is an Anchor program that calls each user-facing instruction of DLMM Pro by CPI.

## Program addresses

- DLMM Pro: `dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n`
- Access registry: `regUFehW9oycnaV2auYyfqyYjKG1W1uLNT7rtUeemQr`

The IDLs are exported as `DlmmProIDL` and `AccessRegistryIDL`, and as JSON
from `@meteora-ag/dlmm-pro-sdk/idl/dlmm-pro` and
`@meteora-ag/dlmm-pro-sdk/idl/access-registry`.

## Development

Node 22 and pnpm; Rust per `rust-toolchain.toml`. Both test suites run
against committed program binaries in LiteSVM.

```bash
pnpm install
pnpm format     # prettier --check
pnpm typecheck
pnpm test
pnpm test:charts # charts the liquidity shapes in the strategy tests
pnpm build
pnpm generate   # regenerates src/generated from the IDL

cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
```

CI also runs the clippy and test commands with
`--no-default-features --features solana-v4`.

## License

This SDK is released under the [MIT License](./LICENSE). The on-chain DLMM
Pro program is not covered by this license.
