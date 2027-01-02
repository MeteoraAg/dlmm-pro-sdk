# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

### Changed

### Deprecated

### Removed

### Fixed

### Security

## python [0.1.0] - [PR #45](https://github.com/MeteoraAg/dlmm-pro-sdk/pull/45)

### Added

- Added a Python SDK for DLMM Pro release 0.2.0 for market makers, `dlmm-pro-sdk` on PyPI. It is built on `solana-py` and `solders`, and released with tags of the form `python/v0.1.0`.
- Added `Market`, the state of a pool with the limit orders, positions and balances of one wallet. It builds transactions without RPC calls: it opens, cancels and replaces limit orders, opens, moves, claims and closes positions, and swaps.
- Added `watch`, which keeps a `Market` up to date over a websocket and reconnects. `Market.apply` takes updates of another feed.
- Added `Market.fills`, `Market.position_amounts` and `Market.inventory`: how far each limit order is filled, what it received and earned, what a position holds, and what the wallet has in total.
- Added quotes for full and partial swaps, which match the program.
- Added `build_transaction` and `build_message` for transactions of version 0 and version 1.
- Added the `dlmm_pro.idl` package with the program's accounts, events, errors and instructions, generated from the same IDL as the TypeScript SDK. It leaves out the operator and admin instructions.
- Added two example bots, one that quotes with limit orders and one that provides liquidity in ranges.

## go [0.1.0] - [PR #43](https://github.com/MeteoraAg/dlmm-pro-sdk/pull/43)

### Added

- Added a Go SDK for DLMM Pro release 0.2.0, `github.com/MeteoraAg/dlmm-pro-sdk/go`. It is built on `solana-go` and released with tags of the form `go/v0.1.0`.
- Added the `dlmmproidl` package with the program's accounts, events, errors and instructions, generated from the same IDL as the TypeScript SDK. It leaves out the operator and admin instructions.
- Added the `dlmmpro` package with a client that reads accounts and builds the instructions to create pools, swap, manage positions and their liquidity, claim and compound fees, lock liquidity, place limit orders, delegate positions and limit orders, and set up and claim rewards. It covers Token-2022 tokens with a transfer fee or a transfer hook.
- Added quotes for full and partial swaps, which match the TypeScript SDK and the program.
- Added liquidity shapes for positions and limit orders, and helpers for prices, ticks, liquidity amounts, slippage, base and dynamic fees, activation and rewards.

## @meteora-ag/dlmm-pro-sdk [0.3.3] - [PR #44](https://github.com/MeteoraAg/dlmm-pro-sdk/pull/44)

### Added

- Added `poolAuthority` to `TransferHookLeg`, the owner of the vault that the user pays into. It defaults to `derivePoolAuthority()`, so only a program at another address needs it.

### Fixed

- The builders resolve a transfer hook that reads the owner of a vault when the vault is created in the same transaction, for example `initializeReward` and `setRewardEmission` together. They took the user as the owner, and the transaction failed.

## @meteora-ag/dlmm-pro-sdk [0.3.2] - [PR #41](https://github.com/MeteoraAg/dlmm-pro-sdk/pull/41)

### Added

- Added `user` to `TransferHookLeg`, the owner of the user's token account. `getExtraAccountMetasForTransferHook` needs it for a hook that reads that account when the transaction creates it.

### Changed

- `compoundFees` without a `slippage` fails with `ExceededSlippage` when the pool price has moved by more than about 2%. It deposited at any price before. Pass `slippage: { sqrtPriceSlippage: null, minLiquidity: null }` for that.

### Fixed

- The builders pass the hook program of a mint whose transfer hook has no list of extra accounts. The transaction failed with `MissingRemainingAccountForTransferHook`.
- The builders resolve a transfer hook that reads the token accounts of the transfer when they create one of them. They threw "Invalid transfer hook seed", for example in a deposit, `compoundFees` or `syncPoolPrice` for a wallet that never held the token.
- The builders create every associated token account that is not initialized yet. They missed some, and threw when the token was SOL.
- The instructions of several builders can go in one transaction when the wallet has a wrapped SOL account. The first builder closed the account and the next one failed. If the account holds SOL, only the first builder can spend SOL, because each one counts that balance.
- `openLimitOrder` wraps the sum of the tick amounts for an order in SOL, and `setRewardEmission` with an `openTime` wraps the cost of the emission. They wrapped `maxAmount`, so a higher `maxAmount` needed that much SOL in the wallet.
- `fetchTickArraysWithTicks` takes more than 100 tick arrays. The RPC rejected the request.
- `compoundFees` without a `maxAmountX` or `maxAmountY` fails with `ExceededSlippage` when the claim delivers less of that token than the default cap, for example because the fees were claimed in the meantime. The deposit took the difference from the wallet.
- `syncPoolPrice` fails with `ExceededSlippage` when it reaches liquidity and the input mint's transfer fee is 100%. It paid the mint's maximum fee.

## @meteora-ag/dlmm-pro-sdk [0.3.1] - [PR #34](https://github.com/MeteoraAg/dlmm-pro-sdk/pull/34)

### Fixed

- The published package includes `docs.md` and `CHANGELOG.md`, which the README links to.
- `package.json` now sets `homepage` and `bugs`.

## @meteora-ag/dlmm-pro-sdk [0.3.0] - [PR #32](https://github.com/MeteoraAg/dlmm-pro-sdk/pull/32)

### Added

- Added a client generated from the IDL with Codama, exported next to the services. For each instruction of the program it has a builder and a parser (`get<Name>Instruction`, `parse<Name>Instruction`), for each account a codec and `fetch` functions, and for each event a decoder, with the error codes, `getDlmmProErrorMessage`, `isDlmmProError` and `identifyDlmmProInstruction`. It covers the instructions the services do not wrap.
- Added `poolCreatorAuthority` to `initializePoolWithStaticConfig`, the signer of the authority a static config names. Without it the builder still marks that account as a signer, for a signature added later.
- Added the constants `DEFAULT_ADDRESS` and `NATIVE_MINT`, the function `deriveEventAuthority` and the type `DlmmProRpc`.

### Changed

- The SDK is built on `@solana/kit`, which is a peer dependency. Every function that took or returned a type of `@solana/web3.js`, `@coral-xyz/anchor` or `bn.js` has a new signature, so this release is breaking for all callers.
- `new DlmmProClient(rpc, programAddress?)` takes a Kit RPC in place of a `Connection` and a commitment. Reads use the default commitment of the RPC.
- The builders return `{ instructions }`, the Kit instructions of one transaction, in place of `{ tx }`. The caller sets the fee payer and the lifetime, signs and sends.
- A builder parameter whose account signs is a `TransactionSigner`, which the builder attaches to its instructions. Every other key is an `Address`.
- Keys are an `Address` in place of a `PublicKey`, 64-bit and wider integers are a `bigint` in place of a `BN`, and byte arrays are a `Uint8Array` in place of a `Buffer` or a `number[]`.
- The account and parameter types are the generated ones, under the same names.
- The `derive*` functions are async and take `programAddress` in place of `programId`.
- The quote functions take a mint as the `Account<Mint>` of `@solana-program/token-2022`, in place of the `Mint` of `@solana/spl-token`.
- Renamed `DLMM_PRO_PROGRAM_ID` to `DLMM_PRO_PROGRAM_ADDRESS` and `ACCESS_REGISTRY_PROGRAM_ID` to `ACCESS_REGISTRY_PROGRAM_ADDRESS`.

### Removed

- Removed `createDlmmProProgram` and `createAccessRegistryProgram`, and the `program`, `connection` and `commitment` properties of the client. The client has `rpc` and `programAddress`.
- Removed the dependencies `@solana/web3.js`, `@coral-xyz/anchor`, `@coral-xyz/borsh`, `@solana/spl-token` and `bn.js`.

## commons [0.2.0] - [PR #30](https://github.com/MeteoraAg/dlmm-pro-sdk/pull/30)

### Added

- Added `quote_partial_fill()` to quote the `swap_partial_fill` instruction of dlmm-pro 0.2.0.
- Added `ActionGroup` and `CircuitBreaker::is_action_enabled()` to check whether the global circuit breaker leaves a group of instructions enabled.
- Added `NothingFilled`, `InvalidRentReceiver`, `ActionDisabled`, `PoolAuthorityMustBeReadOnly` and `UnexpectedCircuitBreakerState` to `PoolError`.
- Added the `solana-v3` and `solana-v4` features, which select the Solana crates `anchor-lang` and `anchor-spl` build against. `solana-v3` is the default; a crate on Anchor's `solana-v4` feature depends on commons with `default-features = false, features = ["solana-v4"]`.

### Changed

- Pinned to dlmm-pro 0.2.0. The `declare_program!(dlmm_pro)` types follow its IDL: `swap_partial_fill`, `initialize_circuit_breaker` and `set_circuit_breaker` are new, fifteen instructions take a `pool_authority` account, `create_operator_account` and `close_operator_account` no longer take `event_authority` and `program`, and `types::SwapParameters` is now `types::SwapExactInParameters`.
- `tick_arrays_for_swap()` takes a `tick_id_limit`, which ends the selection at the tick array holding it. Pass `None` for an exact in swap.
- `quote_exact_in()` now returns `AmountIsZero` when the input mint's transfer fee takes the whole input, as dlmm-pro 0.2.0 does.
- Requires `anchor-lang` and `anchor-spl` 1.2.1 or later, up from 1.0.2, for the `solana-v3` and `solana-v4` features.

## @meteora-ag/dlmm-pro-sdk [0.2.0] - [PR #30](https://github.com/MeteoraAg/dlmm-pro-sdk/pull/30), [PR #31](https://github.com/MeteoraAg/dlmm-pro-sdk/pull/31), [PR #33](https://github.com/MeteoraAg/dlmm-pro-sdk/pull/33)

### Added

- Added function `swapPartialFill` for the `swap_partial_fill` instruction of dlmm-pro 0.2.0. It fills as much of the input as it can without moving the price past `tickIdLimit`, takes only that much from the swapper, and bounds the transfer and trading fees with `feeLimit`.
- Added function `quotePartialFill` to quote a `swapPartialFill`. It returns the tick arrays the swap needs, and is also exported as a pure function over accounts already fetched.
- Added `tickIdLimit` to `tickArraysForSwap`, which ends the selection at the tick array holding it.
- Added function `syncPoolPrice` to move a pool's price to a tick through a range without liquidity. It builds a `swapPartialFill` of the least input the program takes, limited to that tick.
- Added function `fetchPoolAndPositionArray` to read a pool and one of its position arrays in one RPC request.
- Added function `fetchPoolAndTickArrayBitmapExtension` to read a pool and its tick array bitmap extension in one RPC request.
- Added function `fetchCircuitBreaker` to read the global circuit breaker, and `isActionEnabled` with `ActionGroup` to check whether it leaves a group of instructions enabled.
- Added `OperatorPermission.CircuitBreaker`, the `CircuitBreaker`, `SwapPartialFillParameters` and `FeeLimit` types, and `NothingFilled`, `InvalidRentReceiver`, `ActionDisabled`, `PoolAuthorityMustBeReadOnly` and `UnexpectedCircuitBreakerState` to `PoolErrorCode`.

### Changed

- Updated the IDL to dlmm-pro 0.2.0. Fifteen instructions take a `poolAuthority` account, which the builders resolve, so transactions built with this version need the 0.2.0 program. `createOperatorAccount` and `closeOperatorAccount` no longer take `eventAuthority` and `program`.
- Renamed the type `SwapParameters` to `SwapExactInParameters`, as in the IDL.
- `MS_PER_SLOT` is now 200, which makes `MAX_SLOT_BUFFER` 12,960,000 and `MAX_VESTING_DURATION_SLOT` 1,576,800,000.
- Pool creation now throws `InvalidParameters` for a dynamic fee `reductionFactor` of `MAX_BASIS_POINT`, which dlmm-pro 0.2.0 rejects.
- `quoteExactIn` now throws `AmountIsZero` when the input mint's transfer fee takes the whole input, as dlmm-pro 0.2.0 does.
- The builders that move tokens now read the user's token accounts and the transfer hooks in the same RPC round trip, one round trip fewer than before.
- `getClaimableFees` and `compoundFees` now read the pool and the position array in one RPC request.
- `compoundFees` now reads each mint account once per call.
- `quoteExactIn` now reads the pool and its tick array bitmap extension in one RPC request, one round trip fewer than before on a pool that has the extension.
- `cancelLimitOrder` without `tickIds` now reads the order in the same RPC round trip as the pool, one round trip fewer than before.
- Pool creation now reads the token programs of the two mints in the same RPC round trip as the static config, or as the clock for a pool with the ActivationAccess extension, one round trip fewer than before.
- Rebuilt the LiteSVM test fixture `tests/fixtures/dlmm_pro.so` from dlmm-pro 0.2.0. The tests now run on litesvm 1.6.1, which loads its SBPF v3 binary.

## @meteora-ag/dlmm-pro-sdk [0.1.4] - [PR #29](https://github.com/MeteoraAg/dlmm-pro-sdk/pull/29)

### Changed

- The package is no longer `"type": "module"`, and `import` and `require` each have their own type declarations. `import` loads `dist/index.mjs` with `dist/index.d.mts`, and `require` loads `dist/index.js` with `dist/index.d.ts`, in place of `dist/index.js` and `dist/index.cjs` sharing one declaration file. Imports of `@meteora-ag/dlmm-pro-sdk` and its `idl` subpaths are unaffected.

### Fixed

- `tickPrice` and `tickUiPrice` now keep the precision of the tick's sqrt price. They truncated the price to a multiple of 2^-64, which left about two significant digits near `MIN_TICK_ID`. The `priceLower` and `priceUpper` of the `buildLiquidityShape` columns use the same price.
- The type declarations now resolve under `moduleResolution` `Node16` and `NodeNext`, and a CommonJS file compiled with `Node16` no longer fails with `TS1479`. The package was `"type": "module"` with a single set of declarations, so TypeScript read them as ES modules and could not follow their extensionless relative imports. Enums and types such as `BaseFeeMode` and `Pool` were missing for those consumers.

## @meteora-ag/dlmm-pro-sdk [0.1.3] - [PR #28](https://github.com/MeteoraAg/dlmm-pro-sdk/pull/28)

### Added

- Added `StrategyType.Wave` to `buildLiquidityShape`, a combination of Spot and BidAsk: flat around the current tick, with each edge stepping up to twice that weight, in at most nine ranges.

## @meteora-ag/dlmm-pro-sdk [0.1.2] - [PR #27](https://github.com/MeteoraAg/dlmm-pro-sdk/pull/27)

### Fixed

- `getSqrtPriceFromTickId` now throws `InvalidParameters` for a tick id outside `MIN_TICK_ID..=MAX_TICK_ID`, instead of returning the sqrt price of a different tick.

## commons [0.1.1] - [PR #26](https://github.com/MeteoraAg/dlmm-pro-sdk/pull/26)

### Fixed

- `quote_exact_in()` now gives the protocol the whole limit order fee of a swap step whose limit order fill rounds down to zero output, as dlmm-pro 0.1.0 does.

### Changed

- Pinned to dlmm-pro 0.1.0, the release deployed on mainnet. `math/` now matches it, which adds a zero check to `down_scale_ceil()`.

## @meteora-ag/dlmm-pro-sdk [0.1.1] - [PR #26](https://github.com/MeteoraAg/dlmm-pro-sdk/pull/26)

### Fixed

- `quoteExactIn` now gives the protocol the whole limit order fee of a swap step whose limit order fill rounds down to zero output, as dlmm-pro 0.1.0 does.
- `initializePoolWithStaticConfig`, `initializePoolWithDynamicConfig` and `initializeLaunchPool` now throw `InvalidTokenBadge` for an `OnlyY` pool when token Y is not wrapped SOL or USDC and no `tokenBadgeY` is passed, instead of building a transaction the program rejects.

### Changed

- Rebuilt the LiteSVM test fixture `tests/fixtures/dlmm_pro.so` from dlmm-pro 0.1.0.

## commons [0.1.0] - [PR #17](https://github.com/MeteoraAg/dlmm-pro-sdk/pull/17)

### Added

- Added `dlmm-pro-commons` crate for DLMM Pro release 0.1.0. It is not published to crates.io, depend on it from git.
- Added `declare_program!(dlmm_pro)` types and instruction structs, generated from the same IDL as the TypeScript SDK.
- Added `DynamicPool`, `DynamicTickArray`, `DynamicPositionArray`, `DynamicLimitOrder` and `DynamicOracle` to support parsing on accounts with dynamic data.
- Added `quote_exact_in()` to quote an exact in swap, and `tick_arrays_for_swap()` to get the tick arrays a swap needs.
- Added `tick_arrays_for_tick_ids()` to get the tick arrays for position and limit order instructions.
- Added Token-2022 transfer fee helpers and `get_extra_account_metas_for_transfer_hook()`.
- Added `claimable_fees()` and `claimable_rewards()` to get the fees and rewards a position can claim, and `get_amounts_from_liquidity()` to get position amounts.
- Added PDA helpers, program constants and `PoolError`.

## @meteora-ag/dlmm-pro-sdk [0.1.0] - [PR #16](https://github.com/MeteoraAg/dlmm-pro-sdk/pull/16)

### Added

- Added `DlmmProClient` with `pool`, `position`, `limitOrder`, `reward` and `state` services for DLMM Pro release 0.1.0.
- Added pool functions `swap`, `initializePoolWithStaticConfig`, `initializePoolWithDynamicConfig`, `initializeLaunchPool`, `initializeTickArray`, `initializeTickBitmapExtension`, `increaseOracleLength` and `claimPartnerFee`.
- Added function `quoteExactIn` to quote an exact in swap. It covers dynamic fee, limit order liquidity, collect fee mode and Token-2022 transfer fee, and returns the tick arrays the swap needs.
- Added position functions `openPosition`, `addLiquidity`, `addLiquidityByWeight`, `addLiquidityImbalance`, `removeLiquidity`, `removeLiquidityByBps`, `claimFee`, `expandPosition`, `removePosition`, `closePosition`, `lockPermanentPosition`, `lockVestingPosition`, `refreshFeesAndRewards` and `updatePositionDelegatePermission`.
- Added function `getClaimableFees` to get the fees a position can claim, and `compoundFees` to claim fees and add them back to the position in one transaction.
- Added limit order functions `openLimitOrder`, `cancelLimitOrder`, `closeLimitOrder` and `updateLimitOrderDelegatePermission`.
- Added reward functions `initializeReward`, `updateRewardAuthority`, `setRewardEmission`, `claimReward` and `withdrawIneligibleRewards`.
- Added function `buildLiquidityShape` to build Spot, Curve, BidAsk or custom liquidity shapes, with `multiplierFromAmounts`, `encodeAddLiquidityByWeight`, `limitOrderTicksFromShape` and `relativeTickFromSlippage` to turn a shape into deposit or limit order parameters.
- Added base fee and activation helpers for pool creation: `encodeFixedBaseFeeData`, `encodeTimeSchedulerBaseFeeData`, `encodeMarketCapSchedulerBaseFeeData`, `openActivationParameters`, `bondingCurveActivationParameters` and `timeBasedActivationParameters`.
- Added base fee builders that take fees in basis points: `fixedBaseFeeParameters`, `timeSchedulerBaseFeeParameters` and `marketCapSchedulerBaseFeeParameters`, with `baseFeeParameters` to pick one by `baseFeeMode` and `bpsToFeeNumerator`.
- Added `getDynamicFeeParams` to build a pool's dynamic fee from a base fee in basis points, capping the variable fee at 20% of that fee.
- Added PDA, tick, liquidity and account decoding helpers.
- Builders resolve Token-2022 transfer hook accounts, tick arrays and the tick array bitmap extension when they are not passed in.
- Exported the DLMM Pro and access registry IDLs, also available as `@meteora-ag/dlmm-pro-sdk/idl/dlmm-pro` and `@meteora-ag/dlmm-pro-sdk/idl/access-registry`.
