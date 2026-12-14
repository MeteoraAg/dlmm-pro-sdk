# DLMM Pro SDK: Function Documentation

## Table of Contents

- [Client](#client)
  - [DlmmProClient](#dlmmproclient)
  - [Sending a Transaction](#sending-a-transaction)
  - [Generated Client](#generated-client)

- [Pool Functions](#pool-functions)
  - [quoteExactIn](#quoteexactin)
  - [swap](#swap)
  - [quotePartialFill](#quotepartialfill)
  - [swapPartialFill](#swappartialfill)
  - [syncPoolPrice](#syncpoolprice)
  - [initializePoolWithStaticConfig](#initializepoolwithstaticconfig)
  - [initializePoolWithDynamicConfig](#initializepoolwithdynamicconfig)
  - [initializeLaunchPool](#initializelaunchpool)
  - [initializeTickArray](#initializetickarray)
  - [initializeTickBitmapExtension](#initializetickbitmapextension)
  - [increaseOracleLength](#increaseoraclelength)
  - [claimPartnerFee](#claimpartnerfee)

- [Position Functions](#position-functions)
  - [openPosition](#openposition)
  - [addLiquidity](#addliquidity)
  - [addLiquidityByWeight](#addliquiditybyweight)
  - [addLiquidityImbalance](#addliquidityimbalance)
  - [removeLiquidity](#removeliquidity)
  - [removeLiquidityByBps](#removeliquiditybybps)
  - [claimFee](#claimfee)
  - [getClaimableFees](#getclaimablefees)
  - [compoundFees](#compoundfees)
  - [expandPosition](#expandposition)
  - [removePosition](#removeposition)
  - [closePosition](#closeposition)
  - [lockPermanentPosition](#lockpermanentposition)
  - [lockVestingPosition](#lockvestingposition)
  - [refreshFeesAndRewards](#refreshfeesandrewards)
  - [updatePositionDelegatePermission](#updatepositiondelegatepermission)

- [Limit Order Functions](#limit-order-functions)
  - [openLimitOrder](#openlimitorder)
  - [openCrossedLimitOrder](#opencrossedlimitorder)
  - [cancelLimitOrder](#cancellimitorder)
  - [closeLimitOrder](#closelimitorder)
  - [updateLimitOrderDelegatePermission](#updatelimitorderdelegatepermission)

- [Reward Functions](#reward-functions)
  - [initializeReward](#initializereward)
  - [updateRewardAuthority](#updaterewardauthority)
  - [setRewardEmission](#setrewardemission)
  - [claimReward](#claimreward)
  - [withdrawIneligibleRewards](#withdrawineligiblerewards)

- [State Functions](#state-functions)
  - [fetchPool](#fetchpool)
  - [fetchPoolWithExtensions](#fetchpoolwithextensions)
  - [fetchPoolAndTickArrayBitmapExtension](#fetchpoolandtickarraybitmapextension)
  - [fetchPositionArrayWithPositions](#fetchpositionarraywithpositions)
  - [fetchPoolAndPositionArray](#fetchpoolandpositionarray)
  - [fetchTickArraysWithTicks](#fetchtickarrayswithticks)
  - [decodeLimitOrderData](#decodelimitorderdata)
  - [decodeObservations](#decodeobservations)
  - [fetchTokenBadge](#fetchtokenbadge)
  - [fetchCircuitBreaker](#fetchcircuitbreaker)
  - [Other State Methods](#other-state-methods)

- [Quote Functions](#quote-functions)
  - [quoteExactIn (pure)](#quoteexactin-pure)
  - [quotePartialFill (pure)](#quotepartialfill-pure)
  - [tickArraysForSwap](#tickarraysforswap)
  - [calculateTransferFeeExcludedAmount](#calculatetransferfeeexcludedamount)
  - [calculateTransferFeeIncludedAmount](#calculatetransferfeeincludedamount)

- [Liquidity Shape Functions](#liquidity-shape-functions)
  - [buildLiquidityShape](#buildliquidityshape)
  - [multiplierFromAmounts](#multiplierfromamounts)
  - [encodeAddLiquidityByWeight](#encodeaddliquiditybyweight)
  - [amountsFromShape](#amountsfromshape)
  - [limitOrderTicksFromShape](#limitorderticksfromshape)
  - [relativeTickFromSlippage](#relativetickfromslippage)
  - [tickPrice](#tickprice)
  - [tickUiPrice](#tickuiprice)

- [Liquidity and Position Helpers](#liquidity-and-position-helpers)
  - [getLiquidityFromAmounts](#getliquidityfromamounts)
  - [getAmountsFromLiquidity](#getamountsfromliquidity)
  - [liquidityBitmap](#liquiditybitmap)
  - [positionIndexesFromBitmap](#positionindexesfrombitmap)
  - [positionTotalLiquidity](#positiontotalliquidity)
  - [positionDelegatePermissionMask](#positiondelegatepermissionmask)
  - [limitOrderDelegatePermissionMask](#limitorderdelegatepermissionmask)
  - [calculateRewardAmount](#calculaterewardamount)

- [Tick Helpers](#tick-helpers)
  - [getSqrtPriceFromTickId](#getsqrtpricefromtickid)
  - [tickIdFromSqrtPrice](#tickidfromsqrtprice)
  - [tickIndexFromId](#tickindexfromid)
  - [isUsableTickId](#isusabletickid)
  - [tickArrayIndexesForTickIds](#tickarrayindexesfortickids)
  - [tickArraysForTickIds](#tickarraysfortickids)
  - [tickArraysForRanges](#tickarraysforranges)

- [Account Helpers](#account-helpers)
  - [PDA Helpers](#pda-helpers)
  - [findNftAccount](#findnftaccount)
  - [getTokenProgram](#gettokenprogram)
  - [wrapSOLInstruction](#wrapsolinstruction)
  - [unwrapSOLInstruction](#unwrapsolinstruction)
  - [readClock](#readclock)
  - [getExtraAccountMetasForTransferHook](#getextraaccountmetasfortransferhook)

- [Account Codec Helpers](#account-codec-helpers)
  - [encodePoolExtensions](#encodepoolextensions)
  - [isSupportExtension](#issupportextension)
  - [isActionEnabled](#isactionenabled)
  - [Raw Account Decoders](#raw-account-decoders)

- [Base Fee and Activation Functions](#base-fee-and-activation-functions)
  - [bpsToFeeNumerator](#bpstofeenumerator)
  - [baseFeeParameters](#basefeeparameters)
  - [fixedBaseFeeParameters](#fixedbasefeeparameters)
  - [timeSchedulerBaseFeeParameters](#timeschedulerbasefeeparameters)
  - [marketCapSchedulerBaseFeeParameters](#marketcapschedulerbasefeeparameters)
  - [encodeFixedBaseFeeData](#encodefixedbasefeedata)
  - [encodeTimeSchedulerBaseFeeData](#encodetimeschedulerbasefeedata)
  - [encodeMarketCapSchedulerBaseFeeData](#encodemarketcapschedulerbasefeedata)
  - [getBaseFeeNumerator](#getbasefeenumerator)
  - [openActivationParameters](#openactivationparameters)
  - [bondingCurveActivationParameters](#bondingcurveactivationparameters)
  - [timeBasedActivationParameters](#timebasedactivationparameters)

- [Dynamic Fee](#dynamic-fee)
  - [getDynamicFeeParams](#getdynamicfeeparams)

- [Types and Constants](#types-and-constants)
  - [Errors](#errors)
  - [Enums](#enums)
  - [Constants](#constants)
  - [IDL](#idl)

## Client

### DlmmProClient

Entry point. Holds the RPC and one service per area.

**Function**

```typescript
new DlmmProClient(rpc, programAddress?)
```

**Parameters**

```typescript
rpc: DlmmProRpc; // A Kit RPC with getAccountInfo and getMultipleAccounts, such as createSolanaRpc(url)
programAddress?: Address; // DLMM Pro program; default DLMM_PRO_PROGRAM_ADDRESS
```

**Returns**

```typescript
class DlmmProClient {
  rpc: DlmmProRpc;
  programAddress: Address;
  pool: PoolService; // Pool Functions
  position: PositionService; // Position Functions
  limitOrder: LimitOrderService; // Limit Order Functions
  reward: RewardService; // Reward Functions
  state: StateService; // State Functions
}
```

**Example**

```typescript
import { createSolanaRpc } from "@solana/kit";
import { DlmmProClient } from "@meteora-ag/dlmm-pro-sdk";

const rpc = createSolanaRpc("https://api.mainnet-beta.solana.com");
const client = new DlmmProClient(rpc);
```

**Notes**

- Builders return `{ instructions, ... }`. `instructions` are the Kit
  instructions of one transaction, in order, without a fee payer or a
  lifetime; see [Sending a Transaction](#sending-a-transaction).
- A builder parameter is a `TransactionSigner` when its account signs and an
  `Address` otherwise. The signers are attached to the instructions, so
  `signTransactionMessageWithSigners` signs with each of them. For a key that
  signs somewhere else, pass `createNoopSigner(address)`.
- User token accounts are optional and default to the associated token
  account of the wallet each parameter names. The builder creates a missing
  associated token account, with the builder's `payer` funding it, or its
  signer when it takes no `payer`. For native SOL it
  also wraps the shortfall of the amount being paid from the owner's lamports
  and closes the owner's wrapped-SOL account at the end, so the owner signs.
  A delegate withdrawing native SOL leaves that account open. An account
  passed explicitly is used as is, unless it is that associated token
  account. `initializeLaunchPool` wraps 1 lamport when its SOL proof account
  is empty.
- Builders read the accounts they need (pool, mints, transfer-hook accounts)
  at the default commitment of `rpc`, which is `confirmed` for
  `createSolanaRpc`.
- `client.state` throws for an account that is missing, that another program
  owns, or that is a different account type.
- `state.fetchTokenBadge` always reads `ACCESS_REGISTRY_PROGRAM_ADDRESS`.
- Operator and admin instructions are not wrapped. Build them with the
  instruction builders of the [Generated Client](#generated-client).

---

### Sending a Transaction

The SDK builds instructions and leaves the transaction to the caller. This
helper puts them in a transaction message, signs with the fee payer and with
every signer the instructions carry, and sends it. The examples in this
document use it as `send`.

```typescript
import {
  appendTransactionMessageInstructions,
  assertIsTransactionWithBlockhashLifetime,
  createSolanaRpcSubscriptions,
  createTransactionMessage,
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

**Notes**

- Any signer can be the fee payer. It need not be a signer of the
  instructions.
- The builders add no compute budget instructions.
- `initializePoolWithStaticConfig` marks the config's pool creator authority
  as a signer even when its signer is not passed. Attach it with
  `addSignersToTransactionMessage` before signing.

---

### Generated Client

The SDK exports a client generated from the IDL with
[Codama](https://github.com/codama-idl/codama). It covers every instruction,
account and event of the program, including what the services do not wrap.

| Export                                                                          | For each    | Example                                                        |
| ------------------------------------------------------------------------------- | ----------- | -------------------------------------------------------------- |
| `get<Name>Instruction(input, config?)`                                          | Instruction | `getIncreaseOracleLengthInstruction`                           |
| `parse<Name>Instruction(instruction)`                                           | Instruction | `parseSwapInstruction`                                         |
| `fetch<Name>`, `fetchMaybe<Name>`, `fetchAll<Name>`, `fetchAllMaybe<Name>`      | Account     | `fetchAllPool(rpc, addresses)`                                 |
| `decode<Name>`, `get<Name>Decoder()`, `get<Name>Size()`, `<NAME>_DISCRIMINATOR` | Account     | `decodePool(encodedAccount)`                                   |
| `get<Name>EventDecoder()`, `<NAME>_EVENT_DISCRIMINATOR`                         | Event       | `getEvtSwapEventDecoder()`                                     |
| `DLMM_PRO_ERROR__<NAME>`, `getDlmmProErrorMessage(code)`, `isDlmmProError(...)` | Error       | `DLMM_PRO_ERROR__NOTHING_FILLED`                               |
| `identifyDlmmProInstruction`, `identifyDlmmProAccount`, `identifyDlmmProEvent`  | Program     | `identifyDlmmProInstruction(instruction)`                      |
| `dlmmProProgram()`                                                              | Program     | A plugin for a Kit client built with `createClient().use(...)` |

**Example**

```typescript
const instruction = getIncreaseOracleLengthInstruction(
  {
    oracle: await deriveOracle(pool, programAddress),
    poolAuthority: await derivePoolAuthority(programAddress),
    payer,
    eventAuthority: await deriveEventAuthority(programAddress),
    program: programAddress,
    lengthToAdd: 10,
  },
  { programAddress },
);

const pools = await fetchAllPool(rpc, [poolA, poolB]);

if (
  identifyDlmmProInstruction(instruction) ===
  DlmmProInstruction.IncreaseOracleLength
) {
  const { accounts, data } = parseIncreaseOracleLengthInstruction(instruction);
}
```

**Notes**

- An instruction builder is synchronous and reads nothing, so it takes every
  account. `eventAuthority` is `deriveEventAuthority(programAddress)` and
  `program` is the program address.
- `poolAuthority` defaults to the pool authority of `DLMM_PRO_PROGRAM_ADDRESS`.
  For another deployment pass `derivePoolAuthority(programAddress)`, and the
  program address as `config.programAddress`.
- Remaining accounts are not part of an input. Append them to the
  instruction's `accounts`.
- An option inside a parameter struct takes `null` for none in the services
  and a Kit `Option` or `null` in the generated builders.
- The generated `fetch` and `decode` functions do not check the account's
  owner or its discriminator. `client.state` checks both.
- The `identify` and `parse` functions do not check an instruction's
  `programAddress`; check it before parsing. An optional account that was left
  out holds the program address, and a parser returns `undefined` for it only
  when that is `DLMM_PRO_PROGRAM_ADDRESS`. For another deployment, compare the
  account's address with `instruction.programAddress`.
- An `emit_cpi!` event is the data of an inner instruction: 8 bytes of Anchor's
  event tag, then the event's discriminator and fields. Decode it with
  `get<Name>EventDecoder().decode(data, 8)`.

---

## Pool Functions

### quoteExactIn

Quotes an exact-in swap from the current on-chain state and returns the
accounts `swap` needs.

**Function**

```typescript
quoteExactIn(params: QuoteExactInRequest): Promise<QuoteExactInResponse>
```

**Parameters**

```typescript
type QuoteExactInRequest = {
  pool: Address; // Pool address
  inputAmount: bigint; // Amount sent, before the input mint's transfer fee
  swapForY: boolean; // true sells X for Y, false sells Y for X
  hasReferral?: boolean; // The swap passes a referral account; default false
  swapper?: Address | null; // Swapping wallet; a whitelisted swapper can quote before activation
  maxTickArrays?: number; // Initialized tick arrays to load in the swap direction; default 3
};
```

**Returns**

```typescript
type QuoteExactInResponse = {
  quote: QuoteExactInResult; // See quoteExactIn (pure)
  tickArrays: Address[]; // Pass to swap
  tickArrayBitmapExtension: Address | null; // Pass to swap; set when the pool has a bitmap extension
};
```

**Example**

```typescript
const inputAmount = 1_000_000n;
const { quote, tickArrays, tickArrayBitmapExtension } =
  await client.pool.quoteExactIn({
    pool,
    inputAmount,
    swapForY: true,
    swapper: user.address,
  });
if (quote.amountLeft !== 0n) {
  throw new Error("Not enough liquidity in the loaded tick arrays");
}
// Accept up to 0.5% less than quoted.
const minimumOutputAmount =
  (quote.transferFeeExcludedOutAmount * 9_950n) / 10_000n;
```

**Notes**

- `quote.amountLeft > 0` means the loaded tick arrays ran out of liquidity.
  A swap of that input reverts with `NotConsumingFullAmountIn`; raise
  `maxTickArrays` or lower `inputAmount`.
- The quote uses the clock at read time. The dynamic fee and scheduled base
  fees can change before the swap lands, so set `minimumOutputAmount` below
  `transferFeeExcludedOutAmount`.
- `hasReferral` changes only how the protocol fee is split (`hostFee`,
  `protocolFee`, `partnerFee`), not what the swapper receives.
- Throws `AmountIsZero` for a zero input or one the input mint's transfer
  fee takes whole, `InvalidActivationAccess` when swaps are disabled or the
  pool is not yet active for `swapper`, and `LiquidityIsZero` when no
  initialized tick array lies in the swap direction.

---

### swap

Builds an exact-in swap.

**Function**

```typescript
swap(params: SwapParams): Promise<{ instructions: Instruction[] }>
```

**Parameters**

```typescript
type SwapParams = {
  pool: Address; // Pool address
  tokenXMint: Address; // Pool token X mint
  tokenYMint: Address; // Pool token Y mint
  user: TransactionSigner; // Pays the input; signer
  swapForY: boolean; // true sells X for Y
  tickArrays: Address[]; // From quoteExactIn, in traversal order
  parameters: {
    inputAmount: bigint; // Exact input, before the input mint's transfer fee
    minimumOutputAmount: bigint; // Least the swapper accepts, after the output mint's transfer fee
  };
  userTokenIn?: Address; // Pays the input. Default: user's associated token account
  userTokenOut?: Address; // Receives the output. Default: user's associated token account
  tokenXProgram?: Address; // Default from the pool's token flag
  tokenYProgram?: Address; // Default from the pool's token flag
  tickArrayBitmapExtension?: Address | null; // Default: the pool's extension when it has one
  referral?: Address | null; // Token account receiving the host fee
  transferHookX?: AccountMeta[]; // Default: resolved from the mint
  transferHookY?: AccountMeta[]; // Default: resolved from the mint
  transferHookReferral?: AccountMeta[]; // Default: resolved from the referral account's mint
};
```

**Returns**

`{ instructions }`. Signer: `user`.

**Example**

```typescript
const poolState = await client.state.fetchPool(pool);
const { instructions } = await client.pool.swap({
  pool,
  tokenXMint: poolState.tokenXMint,
  tokenYMint: poolState.tokenYMint,
  user,
  swapForY: true,
  tickArrays,
  tickArrayBitmapExtension,
  parameters: { inputAmount, minimumOutputAmount },
});
await send(instructions, user);
```

**Notes**

- Pass the `tickArrays` and `tickArrayBitmapExtension` of a quote whose
  `amountLeft` is zero. The program reverts with `NotConsumingFullAmountIn`
  unless the swap consumes all of `inputAmount`.
- The program takes the direction from the mints of `userTokenIn` and
  `userTokenOut`, and reverts with `InvalidAccount` unless they are the
  pool's two mints; the builder uses `swapForY` to pick the default accounts
  and resolve the transfer-hook accounts of each leg.
- `referral` must hold the fee token: the output mint, or token Y on a pool
  with `CollectFeeMode.OnlyY`. It may be the swapper's own account.
- Throws `AmountIsZero` for a zero `inputAmount`.

---

### quotePartialFill

Quotes a `swapPartialFill` from the current on-chain state and returns the
accounts it needs.

**Function**

```typescript
quotePartialFill(params: QuotePartialFillRequest): Promise<QuotePartialFillResponse>
```

**Parameters**

```typescript
type QuotePartialFillRequest = {
  pool: Address; // Pool address
  inputAmount: bigint; // Most the swapper sends, before the input mint's transfer fee
  swapForY: boolean; // true sells X for Y, false sells Y for X
  tickIdLimit: number | null; // Tick the price must not move past; null for no limit
  hasReferral?: boolean; // The swap passes a referral account; default false
  swapper?: Address | null; // Swapping wallet; a whitelisted swapper can quote before activation
  maxTickArrays?: number; // Initialized tick arrays to load in the swap direction; default 3
};
```

**Returns**

```typescript
type QuotePartialFillResponse = {
  quote: QuotePartialFillResult; // See quotePartialFill (pure)
  tickArrays: Address[]; // Pass to swapPartialFill
  tickArrayBitmapExtension: Address | null; // Pass to swapPartialFill; set when the pool has a bitmap extension
};
```

**Example**

```typescript
const inputAmount = 1_000_000n;
const tickIdLimit = -120; // Sell X until the price reaches tick -120
const { quote, tickArrays, tickArrayBitmapExtension } =
  await client.pool.quotePartialFill({
    pool,
    inputAmount,
    swapForY: true,
    tickIdLimit,
    swapper: user.address,
  });
// The swap takes quote.amountIn and leaves quote.amountLeft with the swapper.
```

**Notes**

- `tickIdLimit` is in `MIN_TICK_ID..=MAX_TICK_ID` and need not be a multiple
  of the pool's tick spacing. A swap that reaches it leaves the price on that
  tick's sqrt price, with `nextTickId` at `tickIdLimit - 1` when `swapForY`
  and at `tickIdLimit` otherwise.
- With a `tickIdLimit`, `tickArrays` ends at the tick array holding it. When
  more than `maxTickArrays` arrays with liquidity lie on the way, the swap
  stops on the last one loaded and `nextTickId` falls short of the limit;
  raise `maxTickArrays` or swap again.
- A `tickCurrentId` already below `tickIdLimit` when `swapForY`, or at or
  above it otherwise, quotes `amountIn` zero and an unchanged pool. A range
  without liquidity costs nothing to cross, so a quote can move the price
  with `amountIn` zero.
- With `tickIdLimit` `null` the swap fills as far as the loaded tick arrays
  reach. It throws `NothingFilled` when they fill nothing, and
  `LiquidityIsZero` when no initialized tick array lies in the swap
  direction.
- The quote uses the clock at read time and does not apply
  `minimumOutputAmount` or `feeLimit`.
- Throws `InvalidParameters` for a `tickIdLimit` outside the tick range, and
  `AmountIsZero` and `InvalidActivationAccess` as `quoteExactIn`.

---

### swapPartialFill

Builds a swap that fills as much of the input as it can without moving the
price past a tick, and takes only that much from the swapper.

**Function**

```typescript
swapPartialFill(params: SwapPartialFillParams): Promise<{ instructions: Instruction[] }>
```

**Parameters**

```typescript
// The accounts are those of swap.
type SwapPartialFillParams = Omit<SwapParams, "parameters"> & {
  parameters: {
    inputAmount: bigint; // Most the swapper sends, before the input mint's transfer fee
    minimumOutputAmount: bigint; // Least the swapper accepts, after the output mint's transfer fee
    tickIdLimit: number | null; // Tick the price must not move past; null for no limit
    feeLimit: {
      maxTransferFeeInputMintBps: number | null; // Highest input mint transfer fee, in basis points; null for no bound
      maxTransferFeeOutputMintBps: number | null; // Highest output mint transfer fee, in basis points; null for no bound
      maxTradingFeeNumerator: bigint | null; // Highest trading fee, over FEE_DENOMINATOR; null for no bound
    };
  };
};
```

**Returns**

`{ instructions }`. Signer: `user`.

**Example**

```typescript
const poolState = await client.state.fetchPool(pool);
const { instructions } = await client.pool.swapPartialFill({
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
      (quote.transferFeeExcludedOutAmount * 9_950n) / 10_000n,
    tickIdLimit,
    feeLimit: {
      maxTransferFeeInputMintBps: null,
      maxTransferFeeOutputMintBps: null,
      maxTradingFeeNumerator: null,
    },
  },
});
await send(instructions, user);
```

**Notes**

- Pass the `tickArrays` and `tickArrayBitmapExtension` of `quotePartialFill`.
  The fill is limited to the tick arrays supplied: when a tick array with
  liquidity up to `tickIdLimit`, the one holding the limit included, is
  missing, the swap stops short of the limit and the rest of the input stays
  with the swapper.
- A swap that reaches `tickIdLimit` leaves `tickCurrentId` at
  `tickIdLimit - 1` when `swapForY` and at `tickIdLimit` otherwise, so a
  limit order can then be opened at `tickIdLimit`. Read `tickCurrentId`
  before opening it.
- With `tickCurrentId` already below `tickIdLimit` when `swapForY`, or at or
  above it otherwise, the transaction succeeds without changing the pool, and
  `minimumOutputAmount` must be zero.
- A swap that only moves the price through a range without liquidity
  transfers nothing and emits `EvtPoolUpdate` in place of `EvtSwap`.
- With `tickIdLimit` `null` the swap must take at least one unit of input.
  The program reverts with `NothingFilled` otherwise, or with
  `LiquidityIsZero` when no initialized tick array lies in the swap
  direction.
- `feeLimit` applies only when some input is filled; a fee above a bound
  reverts with `ExceededSlippage`.
- Throws `AmountIsZero` for a zero `inputAmount`, and `InvalidParameters`
  for a `tickIdLimit` outside `MIN_TICK_ID..=MAX_TICK_ID` or a fee limit that
  does not fit its integer type.

---

### syncPoolPrice

Builds a `swapPartialFill` that moves the price to a tick through a range
without liquidity, without a trade.

**Function**

```typescript
syncPoolPrice(params): Promise<{ instructions: Instruction[] }>
```

**Parameters**

```typescript
params: {
  pool: Address; // Pool address
  user: TransactionSigner; // Any wallet the pool lets swap
  tickId: number; // Tick whose sqrt price the pool moves to
}
```

**Returns**

`{ instructions }`. Signer: `user`.

**Example**

```typescript
// Move a pool without liquidity to the price of tick -120.
const { instructions } = await client.pool.syncPoolPrice({
  pool,
  user,
  tickId: -120,
});
await send(instructions, user);
```

**Notes**

- The price ends on the sqrt price of `tickId`, with `tickCurrentId` at
  `tickId - 1` when the price moved down and at `tickId` when it moved up.
  `tickId` is in `MIN_TICK_ID..=MAX_TICK_ID` and need not be a multiple of
  the pool's tick spacing.
- The swap offers the least input the program takes: one unit of the token
  sold in that direction, plus the mint's transfer fee on it. A range without
  liquidity costs nothing to cross, so no token moves and the program emits
  `EvtPoolUpdate`.
- Liquidity or a limit order between the price and `tickId` takes that input
  and the price stops there. `quotePartialFill` with the same `tickIdLimit`
  shows where the price ends.
- With the price already on the sqrt price of `tickId`, the transaction
  succeeds without changing the pool.
- The pool treats the move as a swap. `user` must be allowed to swap, and the
  move is recorded in the oracle, counts as volatility for the dynamic fee,
  and can change a market cap scheduler base fee or reach a BondingCurve
  activation target.
- Throws `InvalidParameters` for a `tickId` outside
  `MIN_TICK_ID..=MAX_TICK_ID`.

---

### initializePoolWithStaticConfig

Creates a pool from a static config, which fixes the fees, tick spacing,
collect-fee mode, activation type, and extensions.

**Function**

```typescript
initializePoolWithStaticConfig(params: InitializePoolWithStaticConfigParams): Promise<InitializePoolResult>
```

**Parameters**

```typescript
type InitializePoolWithStaticConfigParams = {
  config: Address; // Static config (deriveStaticConfig)
  tokenXMint: Address; // Token X mint
  tokenYMint: Address; // Token Y mint
  creator: Address; // Recorded as the pool creator
  payer: TransactionSigner; // Pays rent
  poolCreatorAuthority?: TransactionSigner; // The authority the config names, when it names one
  initialSqrtPrice: bigint; // sqrt(Y per X) as Q64.64, within MIN_SQRT_PRICE..=MAX_SQRT_PRICE
  tokenXProgram?: Address; // Default: the mint's owner
  tokenYProgram?: Address; // Default: the mint's owner
  tokenBadgeX?: Address | null; // deriveTokenBadge(tokenXMint) when X needs a badge
  tokenBadgeY?: Address | null; // deriveTokenBadge(tokenYMint) when Y needs a badge
  tickArrayBitmapExtension?: Address | null; // Default: derived when the initial tick lies outside the inline bitmap
};
```

**Returns**

```typescript
type InitializePoolResult = {
  instructions: Instruction[];
  pool: Address; // derivePool(config, tokenXMint, tokenYMint)
  oracle: Address;
  reserveX: Address;
  reserveY: Address;
  tickArrayBitmapExtension: Address | null;
  tokenXProgram: Address;
  tokenYProgram: Address;
  tokenBadgeX: Address | null;
  tokenBadgeY: Address | null;
};
```

Signers: `payer`, and the config's `poolCreatorAuthority` when it is not the
default key. Pass that signer as `poolCreatorAuthority`; without it the
builder still marks the account as a signer, for a signature added later.

**Example**

```typescript
const { instructions, pool } = await client.pool.initializePoolWithStaticConfig(
  {
    config: await deriveStaticConfig(0),
    tokenXMint,
    tokenYMint,
    creator: owner.address,
    payer: owner,
    initialSqrtPrice: getSqrtPriceFromTickId(0),
  },
);
await send(instructions, owner);
```

**Notes**

- A mint needs a token badge from the access registry when it is a
  Token-2022 mint with an extension other than a transfer fee, metadata, or a
  transfer hook with neither a program nor an authority (`UnsupportedMint`
  without it). Token Y also needs one on a `CollectFeeMode.OnlyY` pool unless
  it is in `WHITELISTED_QUOTE_MINTS` (`InvalidTokenBadge`).
- The program creates the bitmap extension with the pool when the initial
  tick lies outside the inline bitmap.
- Throws `InvalidParameters` for identical mints or an `initialSqrtPrice`
  outside `MIN_SQRT_PRICE..=MAX_SQRT_PRICE`, and `InvalidTokenBadge` on an
  `OnlyY` config when token Y is not in `WHITELISTED_QUOTE_MINTS` and
  `tokenBadgeY` is not passed.

---

### initializePoolWithDynamicConfig

Creates a pool from a dynamic config with caller-chosen fees, tick spacing,
activation, and extensions.

**Function**

```typescript
initializePoolWithDynamicConfig(params: InitializePoolWithDynamicConfigParams): Promise<InitializePoolResult>
```

**Parameters**

```typescript
type InitializePoolWithDynamicConfigParams = {
  config: Address; // Dynamic config (deriveDynamicConfig)
  poolCreatorAuthority: TransactionSigner; // The config's authority; signs
  tokenXMint: Address; // Token X mint
  tokenYMint: Address; // Token Y mint
  creator: Address; // Recorded as the pool creator
  payer: TransactionSigner; // Pays rent
  parameters: NullableOptions<InitializePoolWithDynamicParameters>;
  tokenXProgram?: Address; // Default: the mint's owner
  tokenYProgram?: Address; // Default: the mint's owner
  tokenBadgeX?: Address | null; // deriveTokenBadge(tokenXMint) when X needs a badge
  tokenBadgeY?: Address | null; // deriveTokenBadge(tokenYMint) when Y needs a badge
  tickArrayBitmapExtension?: Address | null; // Default: derived when the initial tick lies outside the inline bitmap
};

type InitializePoolWithDynamicParameters = {
  poolFees: {
    baseFeeParameter: {
      baseFeeMode: number; // BaseFeeMode
      data: ReadonlyUint8Array; // 31 bytes from the base-fee encoder for that mode
    };
    dynamicFeeParameter: {
      maxVolatilityAccumulator: number; // u24
      variableFeeControl: number; // u24
      filterPeriod: number; // Seconds; below decayPeriod
      decayPeriod: number; // Seconds
      reductionFactor: number; // Basis points, 1..=9999
      minDeltaTickForSignificantSwap: number; // Tick move that counts as a significant swap
    } | null; // null disables the dynamic fee; otherwise from getDynamicFeeParams
  };
  tickSpacing: number; // 1..=MAX_TICK_SPACING
  collectFeeMode: number; // CollectFeeMode
  initialSqrtPrice: bigint; // sqrt(Y per X) as Q64.64
  activationType: number; // ActivationType
  activationPoint: bigint | null; // Slot or timestamp; only with the ActivationAccess extension
  extensions: number; // encodePoolExtensions(...)
  poolActivation: {
    whitelistedSwap: Address; // Swaps before activation
    whitelistedAddLiquidity: Address; // Deposits before activation
    whitelistedRemoveLiquidity: Address; // Withdrawals before activation
    activations: PoolActivationInfoParameters[]; // Exactly two, from the activation builders
  } | null; // Required with the ActivationAccess extension, otherwise null
};
```

**Returns**

`InitializePoolResult`, as for `initializePoolWithStaticConfig`. Signers:
`payer` and `poolCreatorAuthority`.

**Example**

```typescript
const parameters: NullableOptions<InitializePoolWithDynamicParameters> = {
  poolFees: {
    baseFeeParameter: {
      baseFeeMode: BaseFeeMode.Fixed,
      data: encodeFixedBaseFeeData(1_000_000), // 0.1%
    },
    dynamicFeeParameter: null,
  },
  tickSpacing: 10,
  collectFeeMode: CollectFeeMode.OutputToken,
  initialSqrtPrice: getSqrtPriceFromTickId(0),
  activationType: ActivationType.Timestamp,
  activationPoint: null,
  extensions: encodePoolExtensions([PoolExtension.LiquidityMining]),
  poolActivation: null,
};
const { instructions, pool } =
  await client.pool.initializePoolWithDynamicConfig({
    config: await deriveDynamicConfig(poolCreatorAuthority.address, 0),
    poolCreatorAuthority,
    tokenXMint,
    tokenYMint,
    creator: owner.address,
    payer: owner,
    parameters,
  });
await send(instructions, owner);
```

**Notes**

- The builder validates `parameters` before building (fee schedule and
  bounds, dynamic fee, tick spacing, price, extensions, activation slots) and
  throws a `PoolError` on the first violation. See
  [Base Fee and Activation Functions](#base-fee-and-activation-functions) and
  [Dynamic Fee](#dynamic-fee). With the ActivationAccess extension it reads
  the clock to check the activation points.
- With the ActivationAccess extension, `poolActivation` is required and
  `activationPoint` defaults to the current slot or timestamp. Without it,
  both must be `null`.
- Token badges as for `initializePoolWithStaticConfig`; a config with
  `DynamicConfigPermission.CreatePoolWithoutMintValidation` skips the badge
  and Token-2022 extension checks; the Token-2022 native mint is still
  rejected and `OnlyY` still needs a badge for token Y.

---

### initializeLaunchPool

Creates a launch pool: a dynamic pool keyed by its mint pair, with no config.

**Function**

```typescript
initializeLaunchPool(params: InitializeLaunchPoolParams): Promise<InitializePoolResult>
```

**Parameters**

```typescript
type InitializeLaunchPoolParams = {
  tokenXMint: Address; // Token X mint
  tokenYMint: Address; // Token Y mint
  creator: Address; // Recorded as the pool creator
  payer: TransactionSigner; // Pays rent
  parameters: NullableOptions<InitializePoolWithDynamicParameters>; // As for initializePoolWithDynamicConfig
  userTokenX?: Address; // payer's token X account, non-zero balance. Default: payer's associated token account
  userTokenY?: Address; // payer's token Y account, non-zero balance. Default: payer's associated token account
  tokenXProgram?: Address; // Default: the mint's owner
  tokenYProgram?: Address; // Default: the mint's owner
  tokenBadgeX?: Address | null; // deriveTokenBadge(tokenXMint) when X needs a badge
  tokenBadgeY?: Address | null; // deriveTokenBadge(tokenYMint) when Y needs a badge
  tickArrayBitmapExtension?: Address | null; // Default: derived when the initial tick lies outside the inline bitmap
};
```

**Returns**

`InitializePoolResult`; `pool` is `deriveLaunchPool(tokenXMint, tokenYMint)`. Signer: `payer`.

**Notes**

- `userTokenX` and `userTokenY` prove that `payer` holds both tokens; nothing
  is transferred. The program fails with `InvalidTokenOwnerProof` when either
  balance is zero.
- The protocol takes `MM_LAUNCH_POOL_PROTOCOL_FEE_BPS` of the market-maker
  fee on a launch pool instead of `MM_PROTOCOL_FEE_BPS`.
- Parameter validation and token badges as for
  `initializePoolWithDynamicConfig`.

---

### initializeTickArray

Creates the tick array account for one index.

**Function**

```typescript
initializeTickArray(params): Promise<{ instructions: Instruction[]; tickArray: Address }>
```

**Parameters**

```typescript
params: {
  pool: Address; // Pool address
  index: number; // Tick array index (tickIndexFromId)
  funder: TransactionSigner; // Pays rent
}
```

**Returns**

`{ instructions, tickArray }`. Signer: `funder`.

**Example**

```typescript
const index = tickIndexFromId(tickId, poolState.tickSpacing);
const tickArray = await fetchEncodedAccount(
  rpc,
  await deriveTickArray(pool, index),
);
if (!tickArray.exists) {
  const { instructions } = await client.pool.initializeTickArray({
    pool,
    index,
    funder: owner,
  });
  await send(instructions, owner);
}
```

**Notes**

- `openPosition`, `expandPosition`, and `openLimitOrder` create the tick
  arrays they need; call this only to create one ahead of time.
- The program rejects an index with no tick inside
  `MIN_TICK_ID..=MAX_TICK_ID` (`InvalidParameters`).

---

### initializeTickBitmapExtension

Creates the pool's tick array bitmap extension.

**Function**

```typescript
initializeTickBitmapExtension(params): Promise<{ instructions: Instruction[]; tickArrayBitmapExtension: Address }>
```

**Parameters**

```typescript
params: {
  pool: Address; // Pool address
  funder: TransactionSigner; // Pays rent
}
```

**Returns**

`{ instructions, tickArrayBitmapExtension }`. Signer: `funder`.

**Notes**

- The inline bitmap tracks tick array indexes -512..511. Liquidity or limit
  orders in an array outside that range need the extension; without it the
  program fails with `TickArrayBitmapExtensionAccountIsNotProvided`.

---

### increaseOracleLength

Grows the pool's oracle by `lengthToAdd` observations.

**Function**

```typescript
increaseOracleLength(params): Promise<{ instructions: Instruction[]; oracle: Address }>
```

**Parameters**

```typescript
params: {
  pool: Address; // Pool address
  payer: TransactionSigner; // Pays the extra rent
  lengthToAdd: number; // 1..=65535
}
```

**Returns**

`{ instructions, oracle }`. Signer: `payer`.

**Notes**

- The program caps the oracle at `MAX_OBSERVATION_LENGTH` (500)
  observations (`InvalidParameters`).

---

### claimPartnerFee

Withdraws the pool partner's accrued fees.

**Function**

```typescript
claimPartnerFee(params): Promise<{ instructions: Instruction[] }>
```

**Parameters**

```typescript
params: {
  pool: Address; // Pool address
  tokenXMint: Address; // Pool token X mint
  tokenYMint: Address; // Pool token Y mint
  signer: TransactionSigner; // The pool's partner
  maxAmountX: bigint; // Cap on token X claimed, before transfer fees
  maxAmountY: bigint; // Cap on token Y claimed, before transfer fees
  minAmountX?: bigint; // Minimum token X received after transfer fees; default 0
  minAmountY?: bigint; // Minimum token Y received after transfer fees; default 0
  receiverTokenX?: Address; // Receives token X. Default: signer's associated token account
  receiverTokenY?: Address; // Receives token Y. Default: signer's associated token account
  tokenXProgram?: Address; // Default: the mint's owner
  tokenYProgram?: Address; // Default: the mint's owner
  transferHookX?: AccountMeta[]; // Default: resolved from the mint
  transferHookY?: AccountMeta[]; // Default: resolved from the mint
}
```

**Returns**

`{ instructions }`. Signer: `signer`.

**Example**

```typescript
const poolState = await client.state.fetchPool(pool);
const { instructions } = await client.pool.claimPartnerFee({
  pool,
  tokenXMint: poolState.tokenXMint,
  tokenYMint: poolState.tokenYMint,
  signer: partner,
  maxAmountX: poolState.poolPartner.pendingFeeX,
  maxAmountY: poolState.poolPartner.pendingFeeY,
});
await send(instructions, partner);
```

**Notes**

- The program transfers the lesser of the pending fee and the cap on each
  side, and rejects a signer other than `poolState.poolPartner.partner`
  (`InvalidAuthority`).

---

## Position Functions

A position is a Token-2022 NFT plus a position array of up to
`POSITION_MAX_RANGE` (45) slots. Each slot is a `TickRange`
(`[tickLowerId, tickUpperId)`) with its own liquidity, fees, and rewards.
Instructions that act on some slots take a `bitmap` of slot indexes
(`liquidityBitmap`) and the `tickRanges` of those slots, whose tick arrays the
builder passes to the program.

`expandPosition` and `removePosition` change the slot layout and increase the
position's `layoutVersion`. Instructions that take `expectedLayoutVersion`
fail with `InvalidLayoutVersion` when it no longer matches; pass the
`layoutVersion` you read the slots with, or `null` to skip the check.

The owner can approve a delegate on the NFT account (a Token-2022 `approve`
of amount 0; the program rejects any other amount with
`DelegatedAmountNonZero`) and grant it permissions with
`updatePositionDelegatePermission`. When a delegate signs an instruction that
pays out tokens, each account receiving a non-zero amount must be the
owner's associated token account (`IncorrectATA`).

The liquidity builders share these fields:

```typescript
type PositionTokenAccounts = {
  pool: Address; // Pool address
  nftMint: Address; // Position NFT mint
  owner: Address; // NFT owner
  signer: TransactionSigner; // Owner or an approved delegate
  tokenXMint: Address; // Pool token X mint
  tokenYMint: Address; // Pool token Y mint
  userTokenX?: Address; // Token X source of a deposit or destination of a withdrawal. Default: the signer's associated token account for a deposit, the owner's for a withdrawal
  userTokenY?: Address; // Token Y source of a deposit or destination of a withdrawal. Default: as for userTokenX
  tokenXProgram?: Address; // Default from the pool's token flag
  tokenYProgram?: Address; // Default from the pool's token flag
  nftAccount?: Address; // Default findNftAccount(nftMint, owner)
  tickArrayBitmapExtension?: Address | null; // Default: the pool's extension when it has one and a range's tick array lies outside the inline bitmap
  tickRanges: TickRange[]; // Ranges of the slots the instruction touches
  transferHookX?: AccountMeta[]; // Default: resolved from the mint
  transferHookY?: AccountMeta[]; // Default: resolved from the mint
};
```

The examples in this section use these values:

```typescript
const accounts = {
  pool,
  nftMint, // nft.address from openPosition
  owner: owner.address,
  signer: owner,
  tokenXMint: poolState.tokenXMint,
  tokenYMint: poolState.tokenYMint,
};
const { positionArray, positions } =
  await client.state.fetchPositionArrayWithPositions(
    await derivePosition(nftMint),
    {
      withReward: isSupportExtension(
        poolState.extensions,
        PoolExtension.LiquidityMining,
      ),
    },
  );
```

### openPosition

Mints a position NFT and creates its position array with the given ranges.

**Function**

```typescript
openPosition(params: OpenPositionParams): Promise<{
  instructions: Instruction[];
  position: Address;
  nftAccount: Address;
}>
```

**Parameters**

```typescript
type OpenPositionParams = {
  pool: Address; // Pool address
  owner: Address; // Receives the NFT
  payer: TransactionSigner; // Pays rent
  nftMint: TransactionSigner; // Fresh keypair
  tickRanges: TickRange[]; // 1..=POSITION_MAX_RANGE ranges on usable ticks; slot i is tickRanges[i]
  nftAccount?: Address; // Default findNftAccount(nftMint, owner)
};
```

**Returns**

`{ instructions, position, nftAccount }`, where `position` is
`derivePosition(nftMint.address)`. Signers: `payer` and the `nftMint` keypair.

**Example**

```typescript
const poolState = await client.state.fetchPool(pool);
const { tickSpacing, tickCurrentId } = poolState;
const aligned = Math.floor(tickCurrentId / tickSpacing) * tickSpacing;
const tickRanges = [
  {
    tickLowerId: aligned - 10 * tickSpacing,
    tickUpperId: aligned + 10 * tickSpacing,
  },
];
const nft = await generateKeyPairSigner();
const { instructions, position } = await client.position.openPosition({
  pool,
  owner: owner.address,
  payer: owner,
  nftMint: nft,
  tickRanges,
});
await send(instructions, owner);
```

**Notes**

- The position opens empty; deposit with `addLiquidity`,
  `addLiquidityByWeight`, or `addLiquidityImbalance`.
- The program creates missing tick arrays of the range endpoints, paid by
  `payer`.
- Throws `InvalidParameters` for no ranges, more than `POSITION_MAX_RANGE`,
  a range with `tickLowerId >= tickUpperId`, or a tick that is not a usable
  tick of the pool's spacing (`isUsableTickId`).

---

### addLiquidity

Deposits explicit liquidity into selected slots.

**Function**

```typescript
addLiquidity(params: AddLiquidityParams): Promise<{ instructions: Instruction[]; position: Address }>
```

**Parameters**

```typescript
type AddLiquidityParams = PositionTokenAccounts & {
  parameters: {
    maxAmountX: bigint; // Cap on token X paid, transfer fee included
    maxAmountY: bigint; // Cap on token Y paid, transfer fee included
    expectedLayoutVersion: number | null; // null skips the check
    bitmap: bigint; // Slots to fund (liquidityBitmap)
    liquidities: bigint[]; // One per slot set in bitmap, ascending slot order
  };
};
```

**Returns**

`{ instructions, position }`. Signer: `signer`.

**Example**

```typescript
const maxAmountX = 1_000_000n;
const maxAmountY = 1_000_000n;
const liquidity = getLiquidityFromAmounts({
  maxTokenX: maxAmountX,
  maxTokenY: maxAmountY,
  tickLowerId: tickRanges[0].tickLowerId,
  tickUpperId: tickRanges[0].tickUpperId,
  tickCurrentId: poolState.tickCurrentId,
  currentSqrtPrice: poolState.sqrtPrice,
});
const { instructions } = await client.position.addLiquidity({
  ...accounts,
  tickRanges,
  parameters: {
    maxAmountX,
    maxAmountY,
    expectedLayoutVersion: null,
    bitmap: liquidityBitmap([0]),
    liquidities: [liquidity],
  },
});
await send(instructions, owner);
```

**Notes**

- The program fails with `ExceededSlippage` when a side's deposit plus its
  transfer fee exceeds `maxAmountX` / `maxAmountY`.
- A delegate needs `PositionDelegatePermission.AddLiquidity` and pays from
  its own token accounts.
- Throws `InvalidParameters` when `liquidities` does not have one entry per
  selected slot, `LiquidityIsZero` for a zero entry, and `LiquidityIsTooHigh`
  above `i128::MAX`.

---

### addLiquidityByWeight

Deposits `multiplier * weight` liquidity into each selected slot.

**Function**

```typescript
addLiquidityByWeight(params: AddLiquidityByWeightParams): Promise<{ instructions: Instruction[]; position: Address }>
```

**Parameters**

```typescript
type AddLiquidityByWeightParams = PositionTokenAccounts & {
  parameters: {
    maxAmountX: bigint; // Cap on token X paid, transfer fee included
    maxAmountY: bigint; // Cap on token Y paid, transfer fee included
    expectedLayoutVersion: number | null; // null skips the check
    bitmap: bigint; // Slots to fund (liquidityBitmap)
    multiplier: bigint; // Liquidity per weight unit
    liquidities: ReadonlyUint8Array; // One u8 weight (1..=255) per slot set in bitmap, ascending slot order
  };
};
```

`encodeAddLiquidityByWeight` builds `parameters` from a liquidity shape.

**Returns**

`{ instructions, position }`. Signer: `signer`.

**Example**

```typescript
const shape = buildLiquidityShape({
  strategy: StrategyType.Curve,
  minTickId: aligned - 10 * tickSpacing,
  maxTickId: aligned + 10 * tickSpacing,
  tickSpacing,
  currentTickId: tickCurrentId,
  layout: LiquidityLayout.Horizontal,
});
// The position was opened with tickRanges: shape.ranges.
const amountX = 1_000_000n;
const amountY = 1_000_000n;
const multiplier = multiplierFromAmounts({
  ranges: shape.ranges,
  tickSpacing,
  currentTickId: tickCurrentId,
  currentSqrtPrice: poolState.sqrtPrice,
  amountX,
  amountY,
  mintX: null, // unpacked Token-2022 mints for transfer-fee tokens
  mintY: null,
  epoch: 0n,
});
const { instructions } = await client.position.addLiquidityByWeight({
  ...accounts,
  tickRanges: shape.ranges,
  parameters: encodeAddLiquidityByWeight({
    ranges: shape.ranges,
    maxAmountX: amountX,
    maxAmountY: amountY,
    multiplier,
  }),
});
await send(instructions, owner);
```

**Notes**

- `ExceededSlippage` and delegate rules as for `addLiquidity`.
- Throws `LiquidityIsZero` for a zero multiplier or weight,
  `InvalidParameters` when the weight count differs from the selected slot
  count, and `LiquidityIsTooHigh` when `multiplier * weight` exceeds
  `i128::MAX`.

---

### addLiquidityImbalance

Deposits into one slot from the wallet balances at execution, capped per
side.

**Function**

```typescript
addLiquidityImbalance(params: AddLiquidityImbalanceParams): Promise<{ instructions: Instruction[]; position: Address }>
```

**Parameters**

```typescript
type AddLiquidityImbalanceParams = PositionTokenAccounts & {
  parameters: {
    maxAmountX: bigint | null; // Cap on token X, transfer fee included; null deposits no X
    maxAmountY: bigint | null; // Cap on token Y, transfer fee included; null deposits no Y
    slippage: {
      sqrtPriceSlippage: { minSqrtPrice: bigint; maxSqrtPrice: bigint } | null; // Band the pool price must be in
      minLiquidity: bigint | null; // Least liquidity the deposit must add
    };
    expectedLayoutVersion: number | null; // null skips the check
    index: number; // Slot receiving the deposit
  };
};
```

`tickRanges` holds the range of slot `index`.

**Returns**

`{ instructions, position }`. Signer: `signer`.

**Example**

```typescript
const { instructions } = await client.position.addLiquidityImbalance({
  ...accounts,
  tickRanges: [tickRanges[0]],
  parameters: {
    maxAmountX: 1_000_000n,
    maxAmountY: 1_000_000n,
    slippage: {
      sqrtPriceSlippage: {
        minSqrtPrice: getSqrtPriceFromTickId(tickCurrentId - 100),
        maxSqrtPrice: getSqrtPriceFromTickId(tickCurrentId + 100),
      },
      minLiquidity: null,
    },
    expectedLayoutVersion: null,
    index: 0,
  },
});
await send(instructions, owner);
```

**Notes**

- The program uses the lesser of each cap and the `userTokenX` /
  `userTokenY` balance, and deposits the largest liquidity both sides fund at
  the current price.
- A `null` side fails with `ExceededSlippage` unless the slot needs none of
  that token at the current price (the range lies entirely on the other
  side). The price band and `minLiquidity` also fail with
  `ExceededSlippage`.
- Throws `InvalidParameters` when both caps are `null`, the price band is
  inverted or outside `MIN_SQRT_PRICE..=MAX_SQRT_PRICE`, or `index` is not
  below `POSITION_MAX_RANGE`, and `AmountIsZero` for a zero cap.

---

### removeLiquidity

Withdraws explicit liquidity from selected slots.

**Function**

```typescript
removeLiquidity(params: RemoveLiquidityParams): Promise<{ instructions: Instruction[]; position: Address }>
```

**Parameters**

```typescript
type RemoveLiquidityParams = PositionTokenAccounts & {
  parameters: {
    minAmountX: bigint; // Minimum token X received after transfer fees
    minAmountY: bigint; // Minimum token Y received after transfer fees
    expectedLayoutVersion: number | null; // null skips the check
    bitmap: bigint; // Slots to withdraw from (liquidityBitmap)
    liquidities: bigint[]; // One per slot set in bitmap, ascending slot order
  };
};
```

**Returns**

`{ instructions, position }`. Signer: `signer`.

**Example**

```typescript
const slot = positions[0];
const { instructions } = await client.position.removeLiquidity({
  ...accounts,
  tickRanges: [
    { tickLowerId: slot.tickLowerId, tickUpperId: slot.tickUpperId },
  ],
  parameters: {
    minAmountX: 0n,
    minAmountY: 0n,
    expectedLayoutVersion: positionArray.layoutVersion,
    bitmap: liquidityBitmap([0]),
    liquidities: [slot.unlockedLiquidity],
  },
});
await send(instructions, owner);
```

**Notes**

- Only unlocked liquidity can be withdrawn; permanently locked and unvested
  liquidity stays.
- The program fails with `ExceededSlippage` when a side receives less than
  its minimum.
- A delegate needs `PositionDelegatePermission.RemoveLiquidity` and can only
  pay into the owner's associated token accounts, the defaults.
- Same `liquidities` checks as `addLiquidity`.

---

### removeLiquidityByBps

Withdraws a share of the unlocked liquidity of selected slots.

**Function**

```typescript
removeLiquidityByBps(params: RemoveLiquidityByBpsParams): Promise<{ instructions: Instruction[]; position: Address }>
```

**Parameters**

```typescript
type RemoveLiquidityByBpsParams = PositionTokenAccounts & {
  parameters: {
    minAmountX: bigint; // Minimum token X received after transfer fees
    minAmountY: bigint; // Minimum token Y received after transfer fees
    expectedLayoutVersion: number | null; // null skips the check
    bps: number; // Share of each selected slot's unlocked liquidity, 1..=10000
    bitmap: bigint | null; // Slots to withdraw from; null selects every slot
  };
};
```

**Returns**

`{ instructions, position }`. Signer: `signer`.

**Example**

```typescript
const { instructions } = await client.position.removeLiquidityByBps({
  ...accounts,
  tickRanges, // every slot's range
  parameters: {
    minAmountX: 0n,
    minAmountY: 0n,
    expectedLayoutVersion: positionArray.layoutVersion,
    bps: 5_000,
    bitmap: null,
  },
});
await send(instructions, owner);
```

**Notes**

- `tickRanges` must cover every selected slot that has unlocked liquidity;
  the ranges of all selected slots always do.
- The program releases vested liquidity first, then withdraws
  `unlockedLiquidity * bps / 10000` from each selected slot.
- Slippage and delegate rules as for `removeLiquidity`.
- Throws `InvalidParameters` for `bps` outside `1..=10000`.

---

### claimFee

Refreshes the selected slots and transfers the position's pending fees.

**Function**

```typescript
claimFee(params: ClaimFeeParams): Promise<{ instructions: Instruction[] }>
```

**Parameters**

```typescript
type ClaimFeeParams = Omit<
  PositionTokenAccounts,
  "tickArrayBitmapExtension"
> & {
  bitmap: bigint; // Slots to refresh before claiming (liquidityBitmap)
  minAmountX?: bigint; // Minimum token X received after transfer fees; default 0
  minAmountY?: bigint; // Minimum token Y received after transfer fees; default 0
};
```

`tickRanges` must cover every selected slot that holds liquidity; the refresh
skips the others.

**Returns**

`{ instructions }` holding the refresh and the claim. Signer: `signer`.

**Example**

```typescript
const claimable = await client.position.getClaimableFees({ pool, nftMint });
const { instructions } = await client.position.claimFee({
  ...accounts,
  bitmap: claimable.bitmap,
  tickRanges: claimable.tickRanges,
});
await send(instructions, owner);
```

**Notes**

- Fees accrue to a slot when it is refreshed; select every slot whose fees
  you want. Unselected slots pay out only what is already pending.
- A delegate needs `PositionDelegatePermission.ClaimFee` and can only pay
  into the owner's associated token accounts, the defaults.

---

### getClaimableFees

Computes what `claimFee` would transfer for `bitmap`, from the current pool
and tick state.

**Function**

```typescript
getClaimableFees(params: ClaimableFeesParams): Promise<ClaimableFees>
```

**Parameters**

```typescript
type ClaimableFeesParams = {
  pool: Address; // Pool address
  nftMint: Address; // Position NFT mint
  bitmap?: bigint; // Slots to refresh before claiming; default every slot
};
```

**Returns**

```typescript
type ClaimableFees = {
  layoutVersion: number; // Position layout version read
  bitmap: bigint; // Slots the refresh touches; pass to claimFee
  tickRanges: TickRange[]; // Ranges of the selected slots holding liquidity; pass to claimFee
  slots: ClaimableFeeSlot[]; // Every slot of the position
  feeX: bigint; // Total token X claimFee transfers, before transfer fees
  feeY: bigint; // Total token Y claimFee transfers, before transfer fees
};

type ClaimableFeeSlot = {
  index: number;
  tickLowerId: number;
  tickUpperId: number;
  feeX: bigint;
  feeY: bigint;
};
```

**Example**

```typescript
const { feeX, feeY } = await client.position.getClaimableFees({
  pool,
  nftMint,
});
```

**Notes**

- Swaps that land after the read add fees the result does not include.
- Throws `InvalidParameters` when `bitmap` selects a slot the position does
  not have, and an `Error` when the position belongs to another pool.

---

### compoundFees

Refreshes and claims fees, then redeposits them into one slot, in one
transaction.

**Function**

```typescript
compoundFees(params: CompoundFeesParams): Promise<{
  instructions: Instruction[];
  position: Address;
  claimable: ClaimableFees;
  parameters: NullableOptions<AddLiquidityImbalanceParameters>;
}>
```

**Parameters**

```typescript
type CompoundFeesParams = Omit<PositionTokenAccounts, "tickRanges"> & {
  bitmap?: bigint; // Slots to refresh before claiming; default every slot
  index: number; // Slot receiving the deposit
  maxAmountX?: bigint | null; // Deposit cap, transfer fee included; default: the claimed X after its transfer fee, or null when none
  maxAmountY?: bigint | null; // Deposit cap, transfer fee included; default: the claimed Y after its transfer fee, or null when none
  slippage?: NullableOptions<AddLiquidityImbalanceSlippage>; // Default: no price band, no minimum liquidity
  expectedLayoutVersion?: number | null; // Default: the layout version read; null skips the check
  minAmountX?: bigint; // Minimum token X the claim delivers after transfer fees; default 0
  minAmountY?: bigint; // Minimum token Y the claim delivers after transfer fees; default 0
};
```

**Returns**

`{ instructions, position, claimable, parameters }`: `claimable` is the
`getClaimableFees` result the caps come from, and `parameters` the
`addLiquidityImbalance` input of the deposit. Signer: `signer`.

**Example**

```typescript
const { instructions, parameters } = await client.position.compoundFees({
  ...accounts,
  index: 0,
});
await send(instructions, owner);
```

**Notes**

- The deposit is `addLiquidityImbalance` into slot `index`. With the default
  caps it uses only what the claim delivers, leaving existing wallet balances
  alone.
- A side that earned nothing defaults to `null`, which fails with
  `ExceededSlippage` unless the slot needs none of that token at the current
  price. To compound into a slot that needs both tokens, pass a wallet-funded
  cap for that side.
- A delegate `signer` needs the `ClaimFee` and `AddLiquidity` permissions and
  an SPL token `approve` from the owner on `userTokenX` and `userTokenY`: the
  claim pays into the owner's associated token accounts and the deposit
  spends from them with `signer` as the transfer authority. Approve only the
  amount to compound.
- Throws `InvalidParameters` when `index` is not a slot of the position, and
  `AmountIsZero` when neither cap is given and the claim delivers nothing.

---

### expandPosition

Appends slots to a position.

**Function**

```typescript
expandPosition(params: ExpandPositionParams): Promise<{ instructions: Instruction[]; position: Address }>
```

**Parameters**

```typescript
type ExpandPositionParams = {
  pool: Address; // Pool address
  signer: TransactionSigner; // Owner or a delegate with UpdatePositionRange
  payer: TransactionSigner; // Pays the extra rent
  nftMint: Address; // Position NFT mint
  owner: Address; // NFT owner
  tickRanges: TickRange[]; // Ranges to append, on usable ticks
  nftAccount?: Address; // Default findNftAccount(nftMint, owner)
};
```

**Returns**

`{ instructions, position }`. Signers: `signer` and `payer`.

**Example**

```typescript
const upper = Math.max(...positions.map((slot) => slot.tickUpperId));
const { instructions } = await client.position.expandPosition({
  pool,
  signer: owner,
  payer: owner,
  nftMint,
  owner: owner.address,
  tickRanges: [{ tickLowerId: upper, tickUpperId: upper + 10 * tickSpacing }],
});
await send(instructions, owner);
```

**Notes**

- New slots follow the existing ones. The program rejects a total above
  `POSITION_MAX_RANGE` slots (`InvalidParameters`), creates missing tick
  arrays, paid by `payer`, and increases `layoutVersion`.
- Same range checks as `openPosition`.

---

### removePosition

Deletes empty slots from a position.

**Function**

```typescript
removePosition(params: RemovePositionRangesParams): Promise<{ instructions: Instruction[]; position: Address }>
```

**Parameters**

```typescript
type RemovePositionRangesParams = {
  pool: Address; // Pool address
  signer: TransactionSigner; // Owner or a delegate with UpdatePositionRange
  nftMint: Address; // Position NFT mint
  owner: Address; // NFT owner
  rentReceiver: Address; // Receives the freed rent; the owner when a delegate signs
  tickRanges: TickRange[]; // Exactly the ranges of the slots in parameters.bitmap
  parameters: {
    expectedLayoutVersion: number | null; // null skips the check
    bitmap: bigint; // Slots to delete (liquidityBitmap)
  };
  nftAccount?: Address; // Default findNftAccount(nftMint, owner)
};
```

**Returns**

`{ instructions, position }`. Signer: `signer`.

**Example**

```typescript
const index = positions.length - 1;
const { instructions } = await client.position.removePosition({
  pool,
  signer: owner,
  nftMint,
  owner: owner.address,
  rentReceiver: owner.address,
  tickRanges: [
    {
      tickLowerId: positions[index].tickLowerId,
      tickUpperId: positions[index].tickUpperId,
    },
  ],
  parameters: {
    expectedLayoutVersion: positionArray.layoutVersion,
    bitmap: liquidityBitmap([index]),
  },
});
await send(instructions, owner);
```

**Notes**

- The program fails with `PositionIsNotEmpty` for a slot with liquidity,
  pending fees, or pending rewards, and with `InvalidParameters` when
  `bitmap` selects every slot; use `closePosition` for that. It increases
  `layoutVersion`.
- Throws `InvalidPermission` when a delegate names anyone but the owner as
  `rentReceiver`.

---

### closePosition

Closes an empty position and burns its NFT.

**Function**

```typescript
closePosition(params: ClosePositionParams): Promise<{ instructions: Instruction[]; position: Address }>
```

**Parameters**

```typescript
type ClosePositionParams = {
  pool: Address; // Pool address
  owner: TransactionSigner; // NFT owner; signer
  nftMint: Address; // Position NFT mint
  rentReceiver: Address; // Receives the freed rent
  tickRanges: TickRange[]; // Every range of the position
  nftAccount?: Address; // Default findNftAccount(nftMint, owner)
};
```

**Returns**

`{ instructions, position }`. Signer: `owner`.

**Example**

```typescript
const { instructions } = await client.position.closePosition({
  pool,
  owner,
  nftMint,
  rentReceiver: owner.address,
  tickRanges, // every slot's range
});
await send(instructions, owner);
```

**Notes**

- The program fails with `PositionIsNotEmpty` while any slot holds
  liquidity, pending fees, or pending rewards. Withdraw and claim first.

---

### lockPermanentPosition

Permanently locks a share of the position's unlocked liquidity. Locked
liquidity keeps earning fees and rewards.

**Function**

```typescript
lockPermanentPosition(params: LockPermanentPositionParams): Promise<{ instructions: Instruction[] }>
```

**Parameters**

```typescript
type LockPermanentPositionParams = {
  pool: Address; // Pool address
  nftMint: Address; // Position NFT mint
  owner: TransactionSigner; // NFT owner; signer
  bps: number; // Share of the unlocked liquidity to lock, 1..=10000
  expectedLayoutVersion?: number; // Default: no check
  nftAccount?: Address; // Default findNftAccount(nftMint, owner)
};
```

**Returns**

`{ instructions }`. Signer: `owner`.

**Notes**

- Owner only; delegates cannot lock.
- Throws `InvalidParameters` for `bps` outside `1..=10000`.

---

### lockVestingPosition

Locks a share of the position's unlocked liquidity and releases it on a
cliff-plus-periods schedule.

**Function**

```typescript
lockVestingPosition(params: LockVestingPositionParams): Promise<{ instructions: Instruction[] }>
```

**Parameters**

```typescript
type LockVestingPositionParams = {
  pool: Address; // Pool address
  nftMint: Address; // Position NFT mint
  owner: TransactionSigner; // NFT owner; signer
  parameters: {
    cliffPoint: bigint | null; // Slot or timestamp, per the pool's activation type; null means now
    cliffUnlockBps: number; // Share released at the cliff
    bpsPerPeriod: number; // Share released each period after the cliff
    periodFrequency: bigint; // Period length in slots or seconds
    numberOfPeriod: number; // Number of periods
    bps: number; // Share of the unlocked liquidity to vest, 1..=10000
    expectedLayoutVersion: number | null; // null skips the check
  };
  nftAccount?: Address; // Default findNftAccount(nftMint, owner)
};
```

**Returns**

`{ instructions }`. Signer: `owner`.

**Example**

```typescript
const { instructions } = await client.position.lockVestingPosition({
  pool,
  nftMint,
  owner,
  parameters: {
    cliffPoint: null,
    cliffUnlockBps: 5_000,
    bpsPerPeriod: 1_000,
    periodFrequency: 86_400n,
    numberOfPeriod: 5,
    bps: 2_500,
    expectedLayoutVersion: positionArray.layoutVersion,
  },
});
await send(instructions, owner);
```

**Notes**

- `cliffUnlockBps + bpsPerPeriod * numberOfPeriod` must equal 10000, and
  `periodFrequency`, `bpsPerPeriod`, and `numberOfPeriod` are all set or all
  zero (`InvalidParameters`).
- The program rejects a `cliffPoint` in the past, and a schedule whose cliff
  delay plus `periodFrequency * numberOfPeriod` exceeds
  `MAX_VESTING_DURATION` seconds, or `MAX_VESTING_DURATION_SLOT` slots on a
  slot-activated pool.
- One schedule per position; a second fails with
  `PositionAlreadyHadVesting`. Owner only.

---

### refreshFeesAndRewards

Brings the fee and reward checkpoints of selected slots up to date without
transferring anything.

**Function**

```typescript
refreshFeesAndRewards(params: RefreshFeesAndRewardsParams): Promise<{ instructions: Instruction[] }>
```

**Parameters**

```typescript
type RefreshFeesAndRewardsParams = {
  pool: Address; // Pool address
  nftMint: Address; // Position NFT mint
  owner: Address; // NFT owner
  signer: TransactionSigner; // Owner or any approved delegate
  bitmap: bigint; // Slots to refresh (liquidityBitmap)
  tickRanges: TickRange[]; // Ranges of every selected slot that holds liquidity
  nftAccount?: Address; // Default findNftAccount(nftMint, owner)
};
```

**Returns**

`{ instructions }`. Signer: `signer`.

**Example**

```typescript
const funded = positions
  .map((slot, index) => ({ slot, index }))
  .filter(({ slot }) => positionTotalLiquidity(slot) !== 0n);
const { instructions } = await client.position.refreshFeesAndRewards({
  pool,
  nftMint,
  owner: owner.address,
  signer: owner,
  bitmap: liquidityBitmap(funded.map(({ index }) => index)),
  tickRanges: funded.map(({ slot }) => ({
    tickLowerId: slot.tickLowerId,
    tickUpperId: slot.tickUpperId,
  })),
});
await send(instructions, owner);
```

**Notes**

- `claimFee` and `claimReward` include this refresh.
- A delegate needs no specific permission.

---

### updatePositionDelegatePermission

Sets the permissions of the position's approved delegate.

**Function**

```typescript
updatePositionDelegatePermission(params): Promise<{ instructions: Instruction[] }>
```

**Parameters**

```typescript
params: {
  nftMint: Address; // Position NFT mint
  owner: TransactionSigner; // NFT owner; signer
  permission: number; // positionDelegatePermissionMask(...)
  nftAccount?: Address; // Default findNftAccount(nftMint, owner)
}
```

**Returns**

`{ instructions }`. Signer: `owner`.

**Example**

```typescript
const { instructions } = await client.position.updatePositionDelegatePermission(
  {
    nftMint,
    owner,
    permission: positionDelegatePermissionMask([
      PositionDelegatePermission.ClaimFee,
      PositionDelegatePermission.ClaimReward,
    ]),
  },
);
await send(instructions, owner);
```

**Notes**

- The delegate itself is set by a Token-2022 `approve` of amount 0 on the NFT
  account.
- Throws `InvalidPermission` for a mask above
  `MAX_POSITION_DELEGATE_PERMISSION`.

---

## Limit Order Functions

A limit order is a Token-2022 NFT plus a limit-order account holding up to
`LIMIT_ORDER_MAX_TICK` (25) ticks, all on one side. An ask sells token X at
ticks above the current tick; a bid buys token X with token Y at ticks at or
below it. A swap fills the orders at a tick once the price reaches it. On
cancel the owner receives the unfilled amount, the filled proceeds, and the
order's share of the limit-order fee.

With `relativeTick` set, each `ticks[].id` is an offset, in tick-spacing
units, from the current tick aligned down to the spacing at execution, and
the program rejects the order with `ExceededSlippage` when that aligned tick
has left `[spacingAlignedMinTickId, spacingAlignedMaxTickId]`. Without it,
`ticks[].id` are absolute tick ids.

The owner can approve a delegate on the NFT account (a Token-2022 `approve`
of amount 0) and grant `LimitOrderDelegatePermission.CancelLimitOrder` with
`updateLimitOrderDelegatePermission`. A delegate canceling an order can only
pay into the owner's associated token accounts, the defaults.

### openLimitOrder

Mints a limit-order NFT and places the order.

**Function**

```typescript
openLimitOrder(params): Promise<{
  instructions: Instruction[];
  limitOrder: Address;
  nftAccount: Address;
}>
```

**Parameters**

```typescript
params: {
  pool: Address; // Pool address
  nftMint: TransactionSigner; // Fresh keypair
  owner: TransactionSigner; // Receives the NFT and pays the order amount
  payer: TransactionSigner; // Pays rent
  tokenMint: Address; // Token X mint for an ask, token Y mint for a bid
  parameters: {
    isAskSide: boolean; // true sells X above the price, false buys X below it
    maxAmount: bigint; // Cap on the total deposit, transfer fee included
    relativeTick: {
      spacingAlignedMinTickId: number; // Lowest aligned current tick accepted
      spacingAlignedMaxTickId: number; // Highest aligned current tick accepted
    } | null; // null: ticks[].id are absolute tick ids
    ticks: { id: number; amount: bigint }[]; // 1..=25 entries, strictly ascending ids, non-zero amounts
  };
  userToken?: Address; // Pays the order amount. Default: owner's associated token account
  tickArrays?: Address[]; // Default: the arrays the order's ticks can land in; an explicit list is ascending by index
  tokenProgram?: Address; // Default from the pool's token flag for that side
  tickArrayBitmapExtension?: Address | null; // Default: the pool's extension when it has one and a tick array lies outside the inline bitmap
  referral?: Address | null; // Wallet recorded on the order; shares the limit-order fee on cancel
  nftAccount?: Address; // Default findNftAccount(nftMint, owner)
  transferHook?: AccountMeta[]; // Hook metas for the deposited token; default: resolved from the mint
}
```

**Returns**

`{ instructions, limitOrder, nftAccount }`, where `limitOrder` is
`deriveLimitOrder(nftMint.address)`. Signers: `payer`, `owner`, and the
`nftMint` keypair.

**Example**

```typescript
const poolState = await client.state.fetchPool(pool);
const { tickSpacing, tickCurrentId } = poolState;
const aligned = Math.floor(tickCurrentId / tickSpacing) * tickSpacing;
const shape = buildLiquidityShape({
  strategy: StrategyType.Spot,
  minTickId: aligned - 5 * tickSpacing,
  maxTickId: aligned - tickSpacing,
  tickSpacing,
  currentTickId: tickCurrentId,
});
const bid = limitOrderTicksFromShape({
  shape,
  side: "bid",
  totalAmount: 1_000_000n,
  relative: true,
});
const nftMint = await generateKeyPairSigner();
const { instructions, limitOrder } = await client.limitOrder.openLimitOrder({
  pool,
  nftMint,
  owner,
  payer: owner,
  tokenMint: poolState.tokenYMint,
  parameters: {
    isAskSide: false,
    maxAmount: bid.amount,
    relativeTick: relativeTickFromSlippage({
      currentTickId: tickCurrentId,
      tickSpacing,
      slippageTicks: 2 * tickSpacing,
    }),
    ticks: bid.ticks,
  },
});
await send(instructions, owner);
```

**Notes**

- Ask ticks must lie strictly above the current tick and bid ticks at or
  below it, on usable ticks of the pool's spacing (`InvalidParameters`). The
  builder checks the tick list, the band, and the alignment before sending.
- The program fails with `ExceededSlippage` when the deposit plus its
  transfer fee exceeds `maxAmount`.
- The program creates missing tick arrays, paid by `payer`. For a relative
  order the default `tickArrays` cover every array the band can resolve the
  ticks to.

---

### openCrossedLimitOrder

Builds one transaction for a limit order that crosses the price: a
`swapPartialFill` up to a tick, then an order on that tick for the rest of
the amount.

**Function**

```typescript
openCrossedLimitOrder(params): Promise<{
  instructions: Instruction[];
  limitOrder: Address | null;
  nftAccount: Address | null;
  quote: QuotePartialFillResult;
}>
```

**Parameters**

```typescript
params: {
  pool: Address; // Pool address
  nftMint: TransactionSigner; // Fresh keypair
  owner: TransactionSigner; // Swaps, receives the NFT and pays the order amount
  payer: TransactionSigner; // Pays rent
  isAskSide: boolean; // true sells X down to tickId, false buys X up to tickId
  amount: bigint; // Most the owner spends, transfer fee included
  tickId: number; // Usable tick the swap stops on and the order rests on
  minimumOutputAmount?: bigint; // Least the swap pays out. Default 0
  feeLimit?: NullableOptions<FeeLimit>; // Bounds on the swap's fees. Default: no bound
  maxTickArrays?: number; // Initialized tick arrays the swap loads. Default 3
}
```

**Returns**

`{ instructions, limitOrder, nftAccount, quote }`. `quote` is the
`quotePartialFill` the two amounts come from. `limitOrder` and `nftAccount`
are `null` when the quote leaves nothing for the order, and the transaction
is then the swap alone. Signers: `payer`, `owner`, and the `nftMint` keypair
when `limitOrder` is returned.

**Example**

```typescript
// Buy token X up to tick -120 with at most 1,000,000 of token Y, and rest
// what the swap leaves as a bid on that tick.
const nftMint = await generateKeyPairSigner();
const { instructions, limitOrder } =
  await client.limitOrder.openCrossedLimitOrder({
    pool,
    nftMint,
    owner,
    payer: owner,
    isAskSide: false,
    amount: 1_000_000n,
    tickId: -120,
  });
await send(instructions, owner);
```

**Notes**

- The swap and the order land together or not at all. The order amount is
  fixed when the transaction is built, from a quote of the pool at that
  moment: the swap is offered one unit more than the quote fills, plus the
  input mint's transfer fee on that unit, which is what moves the price over
  a last stretch without liquidity, and the order takes the rest of `amount`.
  That unit stays with the owner when the swap has no use for it.
- The owner never spends more than `amount`. When liquidity is added before
  `tickId` after the quote, the price stops short of the tick, the program
  rejects the order and the transaction reverts. When liquidity is removed,
  the swap fills less and the order is unchanged.
- A bid moves the price up to `tickId` and leaves `tickCurrentId` on it; an
  ask moves the price down and leaves `tickCurrentId` at `tickId - 1`. Orders
  already resting on `tickId` on the other side are filled first.
- With the price already on or past `tickId`, the swap does nothing and the
  transaction is a plain order on that tick. A `minimumOutputAmount` above 0
  fails in that case.
- The swap loads the tick arrays the quote read, `maxTickArrays` of them
  with liquidity at most. When more lie before `tickId`, `quote.nextTickId`
  stops short of it and the transaction reverts, so raise `maxTickArrays`.
- A version 0 transaction is limited to 1,232 bytes. On a pool with a
  bitmap extension, with a native SOL input, no token accounts yet, three
  tick arrays for the swap and a fourth for the order, the instructions make
  one of 1,136 bytes when `owner` pays and 1,232 with a separate `payer`.
  Each further tick array or transfer hook account adds 33 bytes, and a
  `feeLimit` with all three bounds adds 12. A version 1 transaction of the
  same instructions is 9 bytes larger and is limited to 4,096 bytes.
- The token accounts are prepared once for both instructions: missing
  associated token accounts are created, and native SOL is wrapped up to
  `amount` and unwrapped after the order.
- Throws `AmountIsZero` for an `amount` of 0, and `InvalidParameters` for a
  `tickId` outside `MIN_TICK_ID..=MAX_TICK_ID` or one that is not a multiple
  of the pool's tick spacing. The quote can throw as `quotePartialFill` does,
  with `InvalidActivationAccess` while the pool does not let `owner` swap.

---

### cancelLimitOrder

Cancels the order at the given ticks and withdraws what they hold.

**Function**

```typescript
cancelLimitOrder(params): Promise<{ instructions: Instruction[] }>
```

**Parameters**

```typescript
params: {
  pool: Address; // Pool address
  nftMint: Address; // Limit-order NFT mint
  owner: Address; // NFT owner
  signer: TransactionSigner; // Owner or a delegate with CancelLimitOrder
  tokenXMint: Address; // Pool token X mint
  tokenYMint: Address; // Pool token Y mint
  tickIds?: number[]; // Strictly ascending; default every tick of the order not yet canceled
  minAmountX?: bigint; // Minimum token X received after transfer fees; default 0
  minAmountY?: bigint; // Minimum token Y received after transfer fees; default 0
  userTokenX?: Address; // Receives token X. Default: owner's associated token account
  userTokenY?: Address; // Receives token Y. Default: owner's associated token account
  tickArrays?: Address[]; // Default: the arrays holding tickIds
  tokenXProgram?: Address; // Default from the pool's token flag
  tokenYProgram?: Address; // Default from the pool's token flag
  tickArrayBitmapExtension?: Address | null; // Default: the pool's extension when it has one and a tick array lies outside the inline bitmap
  nftAccount?: Address; // Default findNftAccount(nftMint, owner)
  referralToken?: Address | null; // Token account of the order's referral
  transferHookX?: AccountMeta[]; // Default: resolved from the mint
  transferHookY?: AccountMeta[]; // Default: resolved from the mint
  transferHookReferral?: AccountMeta[]; // Default: resolved from the referral account's mint
}
```

**Returns**

`{ instructions }`. Signer: `signer`.

**Example**

```typescript
const { instructions } = await client.limitOrder.cancelLimitOrder({
  pool,
  nftMint,
  owner: owner.address,
  signer: owner,
  tokenXMint: poolState.tokenXMint,
  tokenYMint: poolState.tokenYMint,
});
await send(instructions, owner);
```

**Notes**

- `LIMIT_ORDER_REFERRAL_FEE_BPS` of the order's fee goes to `referralToken`
  when the order has a referral, the referral is not the NFT owner, and
  `referralToken` is owned by it; otherwise the owner keeps the whole fee.
  `referralToken` must hold the mint the fee is paid in.
- When the builder reads the order to default `tickIds`, it throws
  `InvalidParameters` if nothing is left to cancel.

---

### closeLimitOrder

Closes a fully canceled limit order and burns its NFT.

**Function**

```typescript
closeLimitOrder(params): Promise<{ instructions: Instruction[]; limitOrder: Address }>
```

**Parameters**

```typescript
params: {
  pool: Address; // Pool address
  nftMint: Address; // Limit-order NFT mint
  owner: TransactionSigner; // NFT owner; signer
  rentReceiver: Address; // Receives the freed rent
  nftAccount?: Address; // Default findNftAccount(nftMint, owner)
  tickArrays?: Address[]; // Default: the arrays of every tick the order was placed on; an explicit list is ascending by index
}
```

**Returns**

`{ instructions, limitOrder }`. Signer: `owner`.

**Notes**

- The program fails with `LimitOrderIsNotEmpty` until every tick is
  canceled.

---

### updateLimitOrderDelegatePermission

Sets the permissions of the limit order's approved delegate.

**Function**

```typescript
updateLimitOrderDelegatePermission(params): Promise<{ instructions: Instruction[] }>
```

**Parameters**

```typescript
params: {
  nftMint: Address; // Limit-order NFT mint
  owner: TransactionSigner; // NFT owner; signer
  permission: number; // limitOrderDelegatePermissionMask(...)
  nftAccount?: Address; // Default findNftAccount(nftMint, owner)
}
```

**Returns**

`{ instructions }`. Signer: `owner`.

**Example**

```typescript
const { instructions } =
  await client.limitOrder.updateLimitOrderDelegatePermission({
    nftMint,
    owner,
    permission: limitOrderDelegatePermissionMask([
      LimitOrderDelegatePermission.CancelLimitOrder,
    ]),
  });
await send(instructions, owner);
```

**Notes**

- Throws `InvalidPermission` for a mask above
  `MAX_LIMIT_ORDER_DELEGATE_PERMISSION`.

---

## Reward Functions

Rewards need the pool's `PoolExtension.LiquidityMining` extension; without it
the program fails with `InvalidPoolType`. A pool has `NUM_REWARDS` (2) reward
slots. The pool creator initializes slot `CREATOR_REWARD_INDEX` (0) and
assigns its reward authority; operator-managed slots are set up with the
generated instruction builders. A slot's reward authority funds it with
`setRewardEmission` and withdraws its ineligible reward.

### initializeReward

Initializes the creator's reward slot with a mint and an authority.

**Function**

```typescript
initializeReward(params): Promise<{ instructions: Instruction[]; rewardVault: Address }>
```

**Parameters**

```typescript
params: {
  pool: Address; // Pool address
  rewardMint: Address; // Reward token mint
  rewardAuthority: Address; // Wallet that funds the slot and withdraws ineligible reward
  creator: TransactionSigner; // The pool creator
  payer: TransactionSigner; // Pays rent
  tokenBadge?: Address | null; // deriveTokenBadge(rewardMint) when the mint needs a badge
  tokenProgram?: Address; // Default: the mint's owner
}
```

**Returns**

`{ instructions, rewardVault }`, where `rewardVault` is
`deriveRewardVault(pool, CREATOR_REWARD_INDEX)`. Signers: `creator` and
`payer`.

**Example**

```typescript
const { instructions, rewardVault } = await client.reward.initializeReward({
  pool,
  rewardMint,
  rewardAuthority: owner.address,
  creator: owner,
  payer: owner,
});
await send(instructions, owner);
```

**Notes**

- Without a `tokenBadge` the program rejects a reward mint with a freeze
  authority, or a Token-2022 mint with an extension other than a transfer
  fee, metadata, or a transfer hook with neither a program nor an authority
  (`UnsupportedMint`). Mints in `WHITELISTED_QUOTE_MINTS` are always
  accepted.
- The program fails with `InvalidRewardState` when the slot is already
  initialized and `InvalidPermission` when `creator` is not the pool
  creator.

---

### updateRewardAuthority

Replaces the authority of the creator's reward slot.

**Function**

```typescript
updateRewardAuthority(params): Promise<{ instructions: Instruction[] }>
```

**Parameters**

```typescript
params: {
  pool: Address; // Pool address
  creator: TransactionSigner; // The pool creator; signer
  newAuthority: Address; // Replacement reward authority
}
```

**Returns**

`{ instructions }`. Signer: `creator`.

**Notes**

- The program fails with `RewardUninitialized` for an uninitialized slot and
  `InvalidParameters` when `newAuthority` is the current authority.

---

### setRewardEmission

Funds a reward slot and starts its emission.

**Function**

```typescript
setRewardEmission(params): Promise<{ instructions: Instruction[]; rewardVault: Address }>
```

**Parameters**

```typescript
params: {
  pool: Address; // Pool address
  rewardMint: Address; // The slot's mint
  funder: TransactionSigner; // Pays the reward
  authority: TransactionSigner; // The slot's reward authority
  parameters: {
    index: number; // Reward slot
    openTime: bigint | null; // Unix timestamp emission starts; null means when the transaction executes
    endTime: bigint; // Unix timestamp emission ends
    emissionPerSecond: bigint; // Q64.64 reward atoms per second
    maxAmount: bigint; // Cap on the amount taken from funderTokenAccount, transfer fee included
  };
  funderTokenAccount?: Address; // Source of the reward. Default: funder's associated token account
  tokenProgram?: Address; // Default: the mint's owner
  transferHookReward?: AccountMeta[]; // Default: resolved from the mint
}
```

**Returns**

`{ instructions, rewardVault }`. Signers: `funder` and `authority`.

**Example**

```typescript
const clock = await readClock(rpc);
const openTime = clock.timestamp + 600n;
const endTime = openTime + MIN_REWARD_DURATION;
const emissionPerSecond = 10n << 64n; // 10 atoms per second
const { instructions } = await client.reward.setRewardEmission({
  pool,
  rewardMint,
  funder: owner,
  authority: owner,
  parameters: {
    index: CREATOR_REWARD_INDEX,
    openTime,
    endTime,
    emissionPerSecond,
    maxAmount: calculateRewardAmount(
      endTime - openTime,
      emissionPerSecond,
      Rounding.Up,
    ),
  },
});
await send(instructions, owner);
```

**Notes**

- The program transfers
  `calculateRewardAmount(endTime - openTime, emissionPerSecond, Rounding.Up)`
  plus the mint's transfer fee, and fails with `ExceededSlippage` when that
  exceeds `maxAmount`. For a transfer-fee mint, cap with
  `calculateTransferFeeIncludedAmount(mint, epoch, amount).amount`.
- The program requires `openTime` between now and now plus
  `MAX_REWARD_START_DELAY`, and `endTime - openTime` within
  `MIN_REWARD_DURATION..=MAX_REWARD_DURATION` (`InvalidParameters`).
  `openTime: null` starts the emission when the transaction executes, so the
  duration shrinks by the time the transaction takes to land; pass an
  explicit future `openTime` when the duration is near the minimum.
- The slot must be idle: never funded, or brought up to `endTime` with no
  ineligible reward left (`InvalidRewardState`). After an emission ends, call
  `withdrawIneligibleRewards` before funding the slot again; it does both.
- The program fails with `InvalidPermission` when `authority` is not the
  slot's reward authority.

---

### claimReward

Refreshes the selected slots and transfers the position's pending reward from
one reward slot.

**Function**

```typescript
claimReward(params): Promise<{ instructions: Instruction[] }>
```

**Parameters**

```typescript
params: {
  pool: Address; // Pool address
  nftMint: Address; // Position NFT mint
  owner: Address; // NFT owner
  signer: TransactionSigner; // Owner or a delegate with ClaimReward
  rewardMint: Address; // The reward slot's mint
  rewardIndex: number; // Reward slot
  minAmount?: bigint; // Minimum received after transfer fees; default 0
  bitmap: bigint; // Position slots to refresh before claiming (liquidityBitmap)
  tickRanges: TickRange[]; // Ranges of every selected slot that holds liquidity
  userTokenAccount?: Address; // Receives the reward. Default: owner's associated token account
  tokenProgram?: Address; // Default: the mint's owner
  nftAccount?: Address; // Default findNftAccount(nftMint, owner)
  transferHookReward?: AccountMeta[]; // Default: resolved from the mint
}
```

**Returns**

`{ instructions }` holding the refresh and the claim. Signer: `signer`.

**Example**

```typescript
// Every slot, and the ranges of the slots holding liquidity.
const { bitmap, tickRanges } = await client.position.getClaimableFees({
  pool,
  nftMint,
});
const { instructions } = await client.reward.claimReward({
  pool,
  nftMint,
  owner: owner.address,
  signer: owner,
  rewardMint,
  rewardIndex: CREATOR_REWARD_INDEX,
  bitmap,
  tickRanges,
});
await send(instructions, owner);
```

**Notes**

- Rewards accrue to a slot when it is refreshed, as with `claimFee`.
- A delegate can only pay into the owner's associated token account, the
  default `userTokenAccount` (`IncorrectATA`).

---

### withdrawIneligibleRewards

Withdraws the reward a slot emitted while the pool had no liquidity.

**Function**

```typescript
withdrawIneligibleRewards(params): Promise<{ instructions: Instruction[] }>
```

**Parameters**

```typescript
params: {
  pool: Address; // Pool address
  rewardMint: Address; // The slot's mint
  authority: TransactionSigner; // The slot's reward authority; signer
  rewardIndex: number; // Reward slot
  minAmount?: bigint; // Minimum received after transfer fees; default 0
  receiverTokenAccount?: Address; // Any token account of rewardMint. Default: authority's associated token account
  tokenProgram?: Address; // Default: the mint's owner
  transferHookReward?: AccountMeta[]; // Default: resolved from the mint
}
```

**Returns**

`{ instructions }`. Signer: `authority`.

**Notes**

- The program refreshes the slot and fails with `InvalidRewardState` until
  its emission has ended. It transfers
  `calculateRewardAmount(cumulativeSecondsWithEmptyLiquidityReward, emissionPerSecond, Rounding.Down)`;
  a zero amount succeeds without a transfer.
- The program fails with `InvalidPermission` when `authority` is not the
  slot's reward authority.

---

## State Functions

`client.state` fetches and decodes program accounts at the default
commitment of the client's RPC. Each method except `fetchCircuitBreaker`
throws an `Error` when the account does not exist or is not owned by the
program. The `fetch*` methods return the decoded account; pool,
position-array, tick-array, limit-order, and oracle accounts also carry a
variable tail that the `*With*` and `decode*` methods decode. `withReward`
must match the pool's liquidity-mining extension, because it changes the size
of each position and tick.

### fetchPool

**Function**

```typescript
fetchPool(poolAddress): Promise<Pool>
```

**Parameters**

```typescript
poolAddress: Address; // Pool address
```

**Returns**

The `Pool` account: mints and token flags, reserves, `tickSpacing`,
`tickCurrentId`, `sqrtPrice`, `liquidity`, fee configuration and dynamic fee
state, `poolStatus`, `extensions`, the inline tick-array bitmap, and the
partner's state.

**Example**

```typescript
const poolState = await client.state.fetchPool(pool);
const price = tickPrice(poolState.tickCurrentId);
```

---

### fetchPoolWithExtensions

**Function**

```typescript
fetchPoolWithExtensions(poolAddress): Promise<{ pool: Pool; extensions: DecodedPoolExtensions }>
```

**Parameters**

```typescript
poolAddress: Address; // Pool address
```

**Returns**

```typescript
type DecodedPoolExtensions = {
  extensions: number; // The pool's extension bitmask
  rewards?: DecodedPoolRewardInfo[]; // Reward slots, with LiquidityMining
  activation?: PoolActivationParameters; // Whitelists and activation slots, with ActivationAccess
};

type DecodedPoolRewardInfo = {
  mint: Address;
  vault: Address;
  authority: Address;
  emissionPerSecond: bigint; // Q64.64
  openTime: bigint;
  endTime: bigint;
  lastUpdateTime: bigint;
  cumulativeSecondsWithEmptyLiquidityReward: bigint;
  rewardGrowthGlobal: bigint;
  rewardTokenFlag: number;
};
```

**Example**

```typescript
const { pool: poolState, extensions } =
  await client.state.fetchPoolWithExtensions(pool);
const rewardMint = extensions.rewards?.[CREATOR_REWARD_INDEX].mint;
```

---

### fetchPoolAndTickArrayBitmapExtension

**Function**

```typescript
fetchPoolAndTickArrayBitmapExtension(poolAddress): Promise<{
  pool: Pool;
  extensions: DecodedPoolExtensions;
  tickArrayBitmapExtension: TickArrayBitmapExtension | null;
}>
```

**Parameters**

```typescript
poolAddress: Address; // Pool address
```

**Returns**

The pool and its extensions as `fetchPoolWithExtensions` returns them, with
the pool's tick array bitmap extension, from one RPC request.
`tickArrayBitmapExtension` is `null` when the pool has none.

**Example**

```typescript
const { pool: poolState, tickArrayBitmapExtension } =
  await client.state.fetchPoolAndTickArrayBitmapExtension(pool);
const selection = await tickArraysForSwap({
  pool,
  poolState,
  extensionState: tickArrayBitmapExtension,
  swapForY: true,
});
```

---

### fetchPositionArrayWithPositions

**Function**

```typescript
fetchPositionArrayWithPositions(positionArrayAddress, opts): Promise<{
  positionArray: PositionArray;
  positions: DecodedPosition[] | DecodedPositionWithReward[];
}>
```

**Parameters**

```typescript
positionArrayAddress: Address; // derivePosition(nftMint)
opts.withReward: boolean; // The pool's liquidity-mining extension
```

**Returns**

The header and one entry per slot, in slot order.

```typescript
type DecodedPosition = {
  unlockedLiquidity: bigint;
  permanentLockedLiquidity: bigint;
  vestingLiquidity: bigint;
  releasedVestingLiquidity: bigint;
  feeGrowthCheckpointX: bigint;
  feeGrowthCheckpointY: bigint;
  feePendingX: bigint;
  feePendingY: bigint;
  tickLowerId: number;
  tickUpperId: number;
};

type DecodedPositionWithReward = DecodedPosition & {
  rewards: { growthInsideCheckpoint: bigint; pendingAmount: bigint }[];
};
```

---

### fetchPoolAndPositionArray

**Function**

```typescript
fetchPoolAndPositionArray(poolAddress, positionArrayAddress): Promise<{
  pool: Pool;
  positionArray: PositionArray;
  positions: DecodedPosition[] | DecodedPositionWithReward[];
}>
```

**Parameters**

```typescript
poolAddress: Address; // Pool address
positionArrayAddress: Address; // derivePosition(nftMint)
```

**Returns**

The pool, with the position array's header and slots as
`fetchPositionArrayWithPositions` returns them, from one RPC request. The
slots are decoded with the pool's liquidity-mining extension, so no
`withReward` is passed.

**Example**

```typescript
const { pool: poolState, positions } =
  await client.state.fetchPoolAndPositionArray(
    pool,
    await derivePosition(nftMint),
  );
```

**Notes**

- Throws an `Error` when the position array belongs to another pool.

---

### fetchTickArraysWithTicks

Fetches several tick arrays in one RPC call.

**Function**

```typescript
fetchTickArraysWithTicks(tickArrayAddresses, opts): Promise<{
  tickArray: TickArray;
  ticks: DecodedTick[] | DecodedTickWithReward[];
}[]>
```

**Parameters**

```typescript
tickArrayAddresses: Address[]; // Arrays to load
opts.withReward: boolean; // The pool's liquidity-mining extension
```

**Returns**

One entry per address, in the given order.

```typescript
type DecodedTick = {
  sqrtPrice: bigint;
  liquidityNet: bigint;
  liquidityGross: bigint;
  feeGrowthOutsideX: bigint;
  feeGrowthOutsideY: bigint;
  refCount: bigint;
  tickId: number;
  limitOrderAskSide: number;
  openOrderAmount: bigint;
  totalProcessingOrderAmount: bigint;
  processedOrderRemainingAmount: bigint;
  orderAge: bigint;
  fulfilledOrderAmountX: bigint;
  fulfilledOrderAmountY: bigint;
  limitOrderFeeAskSide: bigint;
  limitOrderFeeBidSide: bigint;
};

type DecodedTickWithReward = DecodedTick & {
  rewardGrowthsOutside: bigint[];
};
```

**Example**

```typescript
const index = tickIndexFromId(poolState.tickCurrentId, poolState.tickSpacing);
const [current] = await client.state.fetchTickArraysWithTicks(
  [await deriveTickArray(pool, index)],
  { withReward: false },
);
```

**Notes**

- Throws an `Error` when any address is missing or not owned by the program.

---

### decodeLimitOrderData

**Function**

```typescript
decodeLimitOrderData(limitOrderAddress): Promise<DecodedLimitOrderData[]>
```

**Parameters**

```typescript
limitOrderAddress: Address; // deriveLimitOrder(nftMint)
```

**Returns**

One entry per tick the order was placed on.

```typescript
type DecodedLimitOrderData = {
  amount: bigint; // Deposited amount; zero once canceled
  age: bigint; // Order age at the tick; zero once canceled
  tickId: number;
  isAsk: number; // 1 for an ask, 0 for a bid
};
```

---

### decodeObservations

**Function**

```typescript
decodeObservations(oracleAddress): Promise<DecodedObservation[]>
```

**Parameters**

```typescript
oracleAddress: Address; // deriveOracle(pool)
```

**Returns**

```typescript
type DecodedObservation = {
  lastUpdatedTimestamp: bigint;
  tickCumulative: bigint;
};
```

---

### fetchTokenBadge

Fetches a token badge from the access-registry program.

**Function**

```typescript
fetchTokenBadge(address): Promise<TokenBadge>
```

**Parameters**

```typescript
address: Address; // deriveTokenBadge(tokenMint)
```

**Returns**

The `TokenBadge` account: `tokenMint` and `mintScore`.

**Example**

```typescript
const badge = await client.state.fetchTokenBadge(
  await deriveTokenBadge(tokenMint),
);
```

**Notes**

- Throws an `Error` when the badge does not exist or is not owned by the
  access-registry program. Badges are created by access-registry operators.

---

### fetchCircuitBreaker

Fetches the program's global circuit breaker, which an operator uses to
disable groups of user instructions.

**Function**

```typescript
fetchCircuitBreaker(): Promise<CircuitBreaker | null>
```

**Returns**

```typescript
type CircuitBreaker = {
  discriminator: ReadonlyUint8Array;
  disabledActions: bigint; // Bitmask of disabled ActionGroup values
  nonce: bigint; // Incremented by every update
  padding: bigint[];
};
```

`null` until an operator initializes the circuit breaker; every action is
enabled then.

**Example**

```typescript
const circuitBreaker = await client.state.fetchCircuitBreaker();
if (!isActionEnabled(circuitBreaker, ActionGroup.Swap)) {
  throw new Error("Swaps are disabled");
}
```

**Notes**

- The account is the pool authority, `derivePoolAuthority()`. An instruction
  in a disabled group reverts with `ActionDisabled`.
- The quotes and builders do not read it.

---

### Other State Methods

Each returns a `Promise` of the value shown.

| Method                                            | Argument                                                                      | Returns                                                                                                                                                    |
| ------------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fetchStaticConfig(configAddress)`                | `deriveStaticConfig(index)`                                                   | `StaticConfig`: `poolCreatorAuthority` (the default key for a public config), `collectFeeMode`, `activationType`, `extensions`, `tickSpacing`, `feeConfig` |
| `fetchDynamicConfig(configAddress)`               | `deriveDynamicConfig(poolCreatorAuthority, index)`                            | `DynamicConfig`: `poolCreatorAuthority`, `permission` (`DynamicConfigPermission` mask), `partnerFeeBps`                                                    |
| `fetchPositionArray(positionArrayAddress)`        | `derivePosition(nftMint)`                                                     | `PositionArray` header: `pool`, `nftMint`, `delegatePermission`, `layoutVersion`, `vesting`                                                                |
| `fetchLimitOrder(limitOrderAddress)`              | `deriveLimitOrder(nftMint)`                                                   | `LimitOrder` header: `pool`, `nftMint`, `referral`, `delegatePermission`                                                                                   |
| `fetchTickArray(tickArrayAddress)`                | `deriveTickArray(pool, index)`                                                | `TickArray` header: `pool`, `tickIndex`                                                                                                                    |
| `fetchTickArrayBitmapExtension(extensionAddress)` | `deriveTickArrayBitmapExtension(pool)`                                        | `TickArrayBitmapExtension`: `pool`, `positiveBitmap`, `negativeBitmap`                                                                                     |
| `fetchOperator(operatorAddress)`                  | `deriveOperator(whitelistedAddress)`                                          | `Operator`: `whitelistedAddress`, `permission` (`OperatorPermission` mask)                                                                                 |
| `fetchOracle(oracleAddress)`                      | `deriveOracle(pool)`                                                          | `Oracle` header: `pool`, `idx` (latest observation), `lastObservationCreatedTimestamp`                                                                     |
| `decodePositions(positionArrayAddress, opts?)`    | `derivePosition(nftMint)`; `opts.withReward` defaults to the pool's extension | `DecodedPosition[]` or `DecodedPositionWithReward[]`, as `fetchPositionArrayWithPositions`                                                                 |
| `decodeTicks(tickArrayAddress, opts)`             | `deriveTickArray(pool, index)`; `opts.withReward`                             | `DecodedTick[]` or `DecodedTickWithReward[]`, as `fetchTickArraysWithTicks`                                                                                |

---

## Quote Functions

### quoteExactIn (pure)

Runs the program's exact-in swap over accounts you already hold: dynamic and
scheduled fees, market-maker and limit-order liquidity, collect-fee mode, the
protocol, host, and partner fee split, and Token-2022 transfer fees. Nothing
is fetched.

**Function**

```typescript
quoteExactIn(params: QuoteExactInParams): QuoteExactInResult
```

**Parameters**

```typescript
type QuoteExactInParams = {
  poolAddress: Address; // Pool address
  pool: Pool; // fetchPool / fetchPoolWithExtensions
  poolActivation?: PoolActivationParameters | null; // extensions.activation; required with the ActivationAccess extension
  tickArrays: QuoteTickArray[]; // In traversal order (tickArraysForSwap)
  bitmapExtension?: TickArrayBitmapExtension | null; // Required when the pool has a bitmap extension
  inputAmount: bigint; // Amount sent, before the input mint's transfer fee
  swapForY: boolean; // true sells X for Y
  hasReferral: boolean; // The swap passes a referral account
  swapper?: Address | null; // Swapping wallet; a whitelisted swapper can quote before activation
  currentSlot: bigint; // Clock slot
  currentTimestamp: bigint; // Clock unix timestamp
  epoch: bigint; // Clock epoch, for transfer-fee schedules
  inputMint?: Account<Mint> | null; // Unpacked input mint; required when it is a Token-2022 mint
  outputMint?: Account<Mint> | null; // Unpacked output mint; required when it is a Token-2022 mint
};

type QuoteTickArray = {
  pool: Address; // tickArray.pool
  tickIndex: number; // tickArray.tickIndex
  ticks: DecodedTick[];
};
```

**Returns**

```typescript
type QuoteExactInResult = {
  consumedInAmount: bigint; // Input the pool takes, after transferFeeIn
  transferFeeIn: bigint; // Input mint transfer fee on inputAmount
  amountLeft: bigint; // Input the loaded tick arrays could not take; the swap reverts unless zero
  outAmount: bigint; // Output the pool sends, before transferFeeOut
  transferFeeOut: bigint; // Output mint transfer fee on outAmount
  transferFeeExcludedOutAmount: bigint; // What the swapper receives; compared with minimumOutputAmount
  mmFee: bigint; // Fee to market-maker liquidity
  limitOrderFee: bigint; // Fee to filled limit orders
  protocolFee: bigint; // Protocol share, after the host and partner fees
  hostFee: bigint; // Paid to the referral account
  partnerFee: bigint; // Accrued to the pool partner
  feesOnTokenX: boolean; // Whether the fees are taken in token X, as EvtSwap.feesOnTokenX
  nextSqrtPrice: bigint; // Pool sqrt price after the swap
  nextTickId: number; // Pool tick after the swap
  nextLiquidity: bigint; // Active liquidity after the swap
  consumedTickArrayIndexes: number[]; // Tick array indexes the swap touched, in order
};
```

**Example**

```typescript
const {
  pool: poolState,
  extensions,
  tickArrayBitmapExtension: bitmapExtension,
} = await client.state.fetchPoolAndTickArrayBitmapExtension(pool);
const selection = await tickArraysForSwap({
  pool,
  poolState,
  extensionState: bitmapExtension,
  swapForY: true,
});
const loaded = await client.state.fetchTickArraysWithTicks(
  selection.tickArrays,
  { withReward: extensions.rewards !== undefined },
);
const unpack = (mint: Address) =>
  fetchMint(rpc, mint, { commitment: "confirmed" });
const [inputMint, outputMint] = await Promise.all([
  unpack(poolState.tokenXMint),
  unpack(poolState.tokenYMint),
]);
const clock = await readClock(rpc);

const quote = quoteExactIn({
  poolAddress: pool,
  pool: poolState,
  poolActivation: extensions.activation ?? null,
  tickArrays: loaded.map(({ tickArray, ticks }) => ({
    pool: tickArray.pool,
    tickIndex: tickArray.tickIndex,
    ticks,
  })),
  bitmapExtension,
  inputAmount: 1_000_000n,
  swapForY: true,
  hasReferral: false,
  currentSlot: clock.slot,
  currentTimestamp: clock.timestamp,
  epoch: clock.epoch,
  inputMint,
  outputMint,
});
```

**Notes**

- `client.pool.quoteExactIn` does these reads for you. Call this directly
  when you already hold the accounts, for example from a subscription.
- With `amountLeft` zero, the amounts match what `swap` produces against the
  same accounts and clock. The inputs are not modified, so quote consecutive
  swaps from fresh account state.
- Throws `InvalidParameters` when a Token-2022 side has no unpacked mint, a
  mint does not match the pool, or an ActivationAccess pool has no
  `poolActivation`, and `BitmapExtensionAccountIsNotProvided` when the
  traversal leaves the inline bitmap without `bitmapExtension`. Other errors
  as for `client.pool.quoteExactIn`.

---

### quotePartialFill (pure)

Runs the program's `swapPartialFill` over accounts you already hold. Nothing
is fetched.

**Function**

```typescript
quotePartialFill(params: QuotePartialFillParams): QuotePartialFillResult
```

**Parameters**

```typescript
type QuotePartialFillParams = QuoteExactInParams & {
  tickIdLimit: number | null; // Tick the price must not move past; null for no limit
};
```

**Returns**

```typescript
type QuotePartialFillResult = {
  amountIn: bigint; // Input taken from the swapper, before transferFeeIn
  transferFeeIn: bigint; // Input mint transfer fee on amountIn
  amountLeft: bigint; // Input left with the swapper: inputAmount - amountIn
  outAmount: bigint; // Output the pool sends, before transferFeeOut
  transferFeeOut: bigint; // Output mint transfer fee on outAmount
  transferFeeExcludedOutAmount: bigint; // What the swapper receives; compared with minimumOutputAmount
  mmFee: bigint; // Fee to market-maker liquidity
  limitOrderFee: bigint; // Fee to filled limit orders
  protocolFee: bigint; // Protocol share, after the host and partner fees
  hostFee: bigint; // Paid to the referral account
  partnerFee: bigint; // Accrued to the pool partner
  feesOnTokenX: boolean; // Whether the fees are taken in token X, as EvtSwap.feesOnTokenX
  nextSqrtPrice: bigint; // Pool sqrt price after the swap
  nextTickId: number; // Pool tick after the swap
  nextLiquidity: bigint; // Active liquidity after the swap
  consumedTickArrayIndexes: number[]; // Tick array indexes the swap touched, in order
};
```

**Example**

```typescript
// poolState, extensions, bitmapExtension, the mints and the clock as in the
// quoteExactIn (pure) example.
const tickIdLimit = -120;
const selection = await tickArraysForSwap({
  pool,
  poolState,
  extensionState: bitmapExtension,
  swapForY: true,
  tickIdLimit,
});
const loaded = await client.state.fetchTickArraysWithTicks(
  selection.tickArrays,
  { withReward: extensions.rewards !== undefined },
);

const quote = quotePartialFill({
  poolAddress: pool,
  pool: poolState,
  poolActivation: extensions.activation ?? null,
  tickArrays: loaded.map(({ tickArray, ticks }) => ({
    pool: tickArray.pool,
    tickIndex: tickArray.tickIndex,
    ticks,
  })),
  bitmapExtension,
  inputAmount: 1_000_000n,
  swapForY: true,
  tickIdLimit,
  hasReferral: false,
  currentSlot: clock.slot,
  currentTimestamp: clock.timestamp,
  epoch: clock.epoch,
  inputMint,
  outputMint,
});
```

**Notes**

- `client.pool.quotePartialFill` does the reads for you.
- `amountIn`, `transferFeeIn` and `amountLeft` are those of the `EvtSwap`
  that `swapPartialFill` emits against the same accounts and clock; a swap
  that takes no input emits no `EvtSwap`. The inputs are not modified, so
  quote consecutive swaps from fresh account state.
- Throws as `client.pool.quotePartialFill` and `quoteExactIn` (pure).

---

### tickArraysForSwap

Selects the initialized tick arrays a swap traverses, in the order the swap
instruction reads them.

**Function**

```typescript
tickArraysForSwap(args): Promise<{
  tickArrays: Address[];
  requiresBitmapExtension: boolean;
}>
```

**Parameters**

```typescript
args: {
  pool: Address; // Pool address
  poolState: PoolBitmapState; // The Pool account, or its tickCurrentId, tickSpacing, tickArrayBitmap, isBitmapExtensionInitialized
  extensionState?: BitmapExtensionState | null; // The bitmap extension account; required when the pool has one
  swapForY: boolean; // Swap direction
  tickIdLimit?: number | null; // swapPartialFill limit; the selection ends at the array holding it
  maxTickArrays?: number; // Arrays to return; default 3
  programAddress?: Address; // Default DLMM_PRO_PROGRAM_ADDRESS
}
```

**Returns**

The first `maxTickArrays` tick arrays with liquidity, from the current
tick's array onward in the swap direction: descending indexes when
`swapForY`, ascending otherwise. `requiresBitmapExtension` is true when the
pool has a bitmap extension, which the swap then needs as
`tickArrayBitmapExtension`.

**Notes**

- Throws `BitmapExtensionAccountIsNotProvided` when the pool has an
  extension and `extensionState` is missing, and `InvalidParameters` for a
  `maxTickArrays` below 1 or a `tickIdLimit` outside
  `MIN_TICK_ID..=MAX_TICK_ID`.

---

### calculateTransferFeeExcludedAmount

**Function**

```typescript
calculateTransferFeeExcludedAmount(mint, epoch, transferFeeIncludedAmount): TransferFeeAmount
```

**Parameters**

```typescript
mint: Account<Mint> | null | undefined; // Unpacked mint; null for a mint without a transfer fee
epoch: bigint; // Current epoch
transferFeeIncludedAmount: bigint; // Amount sent
```

**Returns**

```typescript
type TransferFeeAmount = {
  amount: bigint; // Amount that arrives
  transferFee: bigint; // Token-2022 transfer fee withheld
};
```

---

### calculateTransferFeeIncludedAmount

**Function**

```typescript
calculateTransferFeeIncludedAmount(mint, epoch, transferFeeExcludedAmount): TransferFeeAmount
```

**Parameters**

```typescript
mint: Account<Mint> | null | undefined; // Unpacked mint; null for a mint without a transfer fee
epoch: bigint; // Current epoch
transferFeeExcludedAmount: bigint; // Amount that must arrive
```

**Returns**

`TransferFeeAmount`: the amount to send so that
`transferFeeExcludedAmount` arrives, and the fee.

**Example**

```typescript
const mint = await fetchMint(rpc, rewardMint, { commitment: "confirmed" });
const { epoch } = await rpc.getEpochInfo().send();
const { amount: maxAmount } = calculateTransferFeeIncludedAmount(
  mint,
  epoch,
  1_000_000n, // must arrive
);
```

**Notes**

- Throws `MathOverflow` when the result does not fit in a `u64`.

---

## Liquidity Shape Functions

A liquidity shape gives every tick column `[tickId, tickId + tickSpacing)`
an integer weight up to `MAX_LIQUIDITY_WEIGHT` (255) and groups the columns
into position ranges. The columns run from `minTickId` to `maxTickId`, except
for `StrategyType.Custom`, where `weights` alone defines them.
`addLiquidityByWeight` deposits `multiplier * weight` liquidity into each
range, so the weights set the liquidity profile and the multiplier sets the
size. `limitOrderTicksFromShape` turns the same columns into limit-order
ticks.

### buildLiquidityShape

**Function**

```typescript
buildLiquidityShape(args): LiquidityShape
```

**Parameters**

```typescript
args: {
  strategy: StrategyType; // Spot, Curve, BidAsk, Wave, or Custom
  minTickId: number; // First column, a usable tick
  maxTickId: number; // Last column, a usable tick
  tickSpacing: number; // The pool's tick spacing
  currentTickId: number; // The pool's current tick
  weights?: TickWeight[]; // Custom only: { tickId, weight } per column; the columns come from these alone, and minTickId/maxTickId are only checked as usable ticks
  layout?: LiquidityLayout; // Default Vertical
  maxRanges?: number; // Cap on ranges.length, 1..=POSITION_MAX_RANGE
}
```

**Returns**

```typescript
type LiquidityShape = {
  strategy: StrategyType;
  layout: LiquidityLayout;
  tickSpacing: number;
  currentTickId: number;
  columns: LiquidityColumn[]; // One per tick column
  ranges: LiquidityRange[]; // TickRange & { weight }; one per position slot
};

type LiquidityColumn = {
  tickId: number;
  tickUpperId: number; // tickId + tickSpacing
  weight: number;
  side: LiquiditySide; // Bid below the current tick, Ask above, Active containing it
  priceLower: Decimal; // tickPrice(tickId)
  priceUpper: Decimal; // tickPrice(tickUpperId)
};
```

**Example**

```typescript
const shape = buildLiquidityShape({
  strategy: StrategyType.BidAsk,
  minTickId: aligned - 20 * tickSpacing,
  maxTickId: aligned + 20 * tickSpacing,
  tickSpacing,
  currentTickId: poolState.tickCurrentId,
  layout: LiquidityLayout.Horizontal,
  maxRanges: 10,
});
// shape.ranges → openPosition / expandPosition tickRanges,
// multiplierFromAmounts and encodeAddLiquidityByWeight ranges.
```

**Notes**

- `Spot` weighs every column equally. `Curve` is heaviest at the column
  holding the current tick and falls off away from it; `BidAsk` is lightest
  there and rises away from it. `Wave` combines the two: flat like
  `Spot` over the half of each side nearest that column, then rising like
  `BidAsk` in four steps to twice that weight at the edge, which takes at most
  nine ranges in either layout. With the current
  tick outside the range, `Curve` is heaviest and `BidAsk` and `Wave` are
  lightest at the nearest edge. `Custom`
  takes `weights` for usable tick ids, without duplicates; a zero weight
  leaves a gap. Weights above 255 are scaled down.
- `Vertical` merges adjacent columns of equal weight into side-by-side
  ranges. `Horizontal` stacks overlapping ranges, one per run of columns at
  or above each weight level, which usually needs fewer ranges for `Curve`
  and `BidAsk`. Both give every column the same total weight.
- `maxRanges` coarsens the weights, in either layout, until the ranges fit;
  `columns` then show the reduced weights. Without it, a shape needing more
  than `POSITION_MAX_RANGE` ranges throws `InvalidParameters`, as does a
  shape that cannot fit `maxRanges`.
- Throws `InvalidParameters` for an unusable tick, `minTickId` above
  `maxTickId`, missing or invalid `Custom` weights, all-zero weights, or a
  last column ending past `MAX_TICK_ID`.

---

### multiplierFromAmounts

Finds the largest multiplier whose deposit fits both token budgets.

**Function**

```typescript
multiplierFromAmounts(args): bigint
```

**Parameters**

```typescript
args: {
  ranges: LiquidityRange[]; // shape.ranges
  tickSpacing: number; // The pool's tick spacing
  currentTickId: number; // The pool's current tick
  currentSqrtPrice: bigint; // The pool's sqrt price
  amountX: bigint; // Token X budget, transfer fee included
  amountY: bigint; // Token Y budget, transfer fee included
  mintX: Account<Mint> | null; // Unpacked token X mint; null when it has no transfer fee
  mintY: Account<Mint> | null; // Unpacked token Y mint; null when it has no transfer fee
  epoch: bigint; // Current epoch, for transfer-fee schedules
}
```

**Returns**

The multiplier for `encodeAddLiquidityByWeight`. Its deposit, from
`amountsFromShape`, plus transfer fees fits `amountX` and `amountY`.

**Notes**

- Also bounded by the program's per-tick liquidity cap, assuming the range
  boundaries hold no liquidity yet; existing liquidity there lowers the cap.
- Throws `InvalidParameters` for a weight outside `1..=255`, an inverted or
  unusable range, or budgets too small to fund a multiplier of 1.

---

### encodeAddLiquidityByWeight

Builds the `parameters` of `addLiquidityByWeight` from shape ranges.

**Function**

```typescript
encodeAddLiquidityByWeight(args): NullableOptions<AddLiquidityByWeightParameters>
```

**Parameters**

```typescript
args: {
  ranges: LiquidityRange[]; // shape.ranges, 1..=POSITION_MAX_RANGE
  positionIndexes?: number[]; // Slot of each range; default 0, 1, 2, ...
  maxAmountX: bigint; // Cap on token X paid, transfer fee included
  maxAmountY: bigint; // Cap on token Y paid, transfer fee included
  multiplier: bigint; // Liquidity per weight unit (multiplierFromAmounts)
  expectedLayoutVersion?: number; // Default: no check
}
```

**Returns**

`{ maxAmountX, maxAmountY, expectedLayoutVersion, bitmap, multiplier, liquidities }`
with one weight byte per slot in ascending slot order.

**Notes**

- Pass `positionIndexes` when the ranges go into existing slots other than
  `0..ranges.length - 1`, for example after `expandPosition`.
- Throws `InvalidParameters` for no ranges or more than `POSITION_MAX_RANGE`,
  a non-positive multiplier, a weight outside `1..=255`, or
  `positionIndexes` that do not match the ranges, and `LiquidityIsTooHigh`
  when `multiplier * weight` exceeds `i128::MAX`.

---

### amountsFromShape

Computes the deposit of each range for a multiplier.

**Function**

```typescript
amountsFromShape(args): LiquidityAmounts[]
```

**Parameters**

```typescript
args: {
  ranges: LiquidityRange[]; // shape.ranges
  currentTickId: number; // The pool's current tick
  currentSqrtPrice: bigint; // The pool's sqrt price
  multiplier: bigint; // Liquidity per weight unit
}
```

**Returns**

```typescript
type LiquidityAmounts = {
  tickId: number; // Range lower tick
  tickUpperId: number; // Range upper tick
  liquidity: bigint; // multiplier * weight
  amountX: bigint; // Token X the pool receives, rounded up
  amountY: bigint; // Token Y the pool receives, rounded up
};
```

**Notes**

- Amounts exclude transfer fees. Throws `LiquidityIsTooHigh` when a range's
  liquidity exceeds `i128::MAX`.

---

### limitOrderTicksFromShape

Turns the columns of one side of a shape into limit-order ticks.

**Function**

```typescript
limitOrderTicksFromShape(args): ShapeLimitOrderTicks
```

**Parameters**

```typescript
args: {
  shape: LiquidityShape; // From buildLiquidityShape with the pool's tick spacing
  side: LimitOrderSide; // "bid" or "ask"
  unitAmount?: bigint; // Amount per weight unit; pass this or totalAmount
  totalAmount?: bigint; // Budget split by weight; pass this or unitAmount
  relative?: boolean; // Emit ids as offsets for relativeTick; default false
  includeActiveTick?: boolean; // Bid only: include the column holding the current tick; default false
}
```

**Returns**

```typescript
type ShapeLimitOrderTicks = {
  ticks: { id: number; amount: bigint }[]; // parameters.ticks of openLimitOrder
  amount: bigint; // Sum of the tick amounts, before transfer fees
};
```

**Notes**

- An ask takes the weighted columns above the current tick; a bid takes
  those below the column holding the current tick, plus that column with
  `includeActiveTick`.
- Each tick gets `unitAmount * weight`. From `totalAmount` the unit is
  `totalAmount / totalWeight` rounded down, so up to `totalWeight - 1` stays
  unspent.
- `amount` excludes the transfer fee. For a transfer-fee mint, set
  `maxAmount` to `calculateTransferFeeIncludedAmount(mint, epoch, amount).amount`.
- Throws `InvalidParameters` when both or neither amount is given, the unit
  rounds to zero, or the side has no columns or more than
  `LIMIT_ORDER_MAX_TICK`.

---

### relativeTickFromSlippage

Builds the `relativeTick` band of `openLimitOrder`.

**Function**

```typescript
relativeTickFromSlippage(args): RelativeTick
```

**Parameters**

```typescript
args: {
  currentTickId: number; // The pool's current tick
  tickSpacing: number; // The pool's tick spacing
  slippageTicks: number; // Allowed move each way, a multiple of tickSpacing
}
```

**Returns**

`{ spacingAlignedMinTickId, spacingAlignedMaxTickId }`: the current tick
aligned down to `tickSpacing`, minus and plus `slippageTicks`.

**Notes**

- Throws `InvalidParameters` for a `tickSpacing` outside
  `1..=MAX_TICK_SPACING` or a `slippageTicks` that is negative or not a
  multiple of `tickSpacing`.

---

### tickPrice

**Function**

```typescript
tickPrice(tickId): Decimal
```

**Parameters**

```typescript
tickId: number; // Tick id
```

**Returns**

The price at the tick in atoms of token Y per atom of token X, as a
`decimal.js` `Decimal`.

---

### tickUiPrice

**Function**

```typescript
tickUiPrice(tickId, decimalsX, decimalsY): Decimal
```

**Parameters**

```typescript
tickId: number; // Tick id
decimalsX: number; // Token X decimals
decimalsY: number; // Token Y decimals
```

**Returns**

Whole tokens Y per whole token X: `tickPrice(tickId) * 10^(decimalsX - decimalsY)`.

**Example**

```typescript
const price = tickUiPrice(poolState.tickCurrentId, 9, 6);
```

---

## Liquidity and Position Helpers

### getLiquidityFromAmounts

Computes the largest liquidity two token budgets fund in a range at the
current price.

**Function**

```typescript
getLiquidityFromAmounts(args): bigint
```

**Parameters**

```typescript
args: {
  maxTokenX: bigint; // Token X the pool receives
  maxTokenY: bigint; // Token Y the pool receives
  tickLowerId: number; // Range lower tick
  tickUpperId: number; // Range upper tick
  tickCurrentId: number; // The pool's current tick
  currentSqrtPrice: bigint; // The pool's sqrt price
}
```

**Returns**

The liquidity: from token X alone when the range is above the current tick,
from token Y alone when it is at or below, and the smaller of the two when
the range contains the current tick.

**Notes**

- The budgets are pool-side. For a transfer-fee mint, pass
  `calculateTransferFeeExcludedAmount(mint, epoch, budget).amount`, because
  `maxAmountX` / `maxAmountY` of `addLiquidity` include the fee.
- Throws `LiquidityIsZero` when the budgets fund no liquidity.

---

### getAmountsFromLiquidity

Computes the token amounts a liquidity change moves in a range at the current
price.

**Function**

```typescript
getAmountsFromLiquidity(args): { amountX: bigint; amountY: bigint }
```

**Parameters**

```typescript
args: {
  tickCurrentId: number; // The pool's current tick
  tickLowerId: number; // Range lower tick
  tickUpperId: number; // Range upper tick
  currentSqrtPrice: bigint; // The pool's sqrt price
  liquidity: bigint; // Positive for a deposit, negative for a withdrawal
}
```

**Returns**

Pool-side amounts, before transfer fees: rounded up for a deposit, down for a
withdrawal.

**Example**

```typescript
const { amountX, amountY } = getAmountsFromLiquidity({
  tickCurrentId: poolState.tickCurrentId,
  tickLowerId: slot.tickLowerId,
  tickUpperId: slot.tickUpperId,
  currentSqrtPrice: poolState.sqrtPrice,
  liquidity: -slot.unlockedLiquidity,
});
```

---

### liquidityBitmap

**Function**

```typescript
liquidityBitmap(positionIndexes): bigint
```

**Parameters**

```typescript
positionIndexes: number[]; // Slot indexes, each below POSITION_MAX_RANGE, no duplicates
```

**Returns**

The slot bitmap the position instructions take.

**Example**

```typescript
const bitmap = liquidityBitmap([0, 2]); // slots 0 and 2
```

**Notes**

- Throws `InvalidParameters` for an empty list, a duplicate, or an index
  outside `0..POSITION_MAX_RANGE - 1`.

---

### positionIndexesFromBitmap

**Function**

```typescript
positionIndexesFromBitmap(bitmap): number[]
```

**Parameters**

```typescript
bitmap: bigint; // Slot bitmap
```

**Returns**

The slot indexes set in `bitmap`, ascending.

**Notes**

- Throws `InvalidParameters` for a zero or negative bitmap, or one with bits
  at or above `POSITION_MAX_RANGE`.

---

### positionTotalLiquidity

**Function**

```typescript
positionTotalLiquidity(position): bigint
```

**Parameters**

```typescript
position: DecodedPosition; // A slot from fetchPositionArrayWithPositions
```

**Returns**

`unlockedLiquidity + permanentLockedLiquidity + vestingLiquidity`, the
liquidity that earns fees.

---

### positionDelegatePermissionMask

**Function**

```typescript
positionDelegatePermissionMask(permissions): number
```

**Parameters**

```typescript
permissions: readonly PositionDelegatePermission[]; // AddLiquidity, RemoveLiquidity, ClaimFee, ClaimReward, UpdatePositionRange
```

**Returns**

The mask for `updatePositionDelegatePermission`. `MAX_POSITION_DELEGATE_PERMISSION`
is the mask of every permission.

**Notes**

- Throws `InvalidPermission` for an unknown permission.

---

### limitOrderDelegatePermissionMask

**Function**

```typescript
limitOrderDelegatePermissionMask(permissions): number
```

**Parameters**

```typescript
permissions: readonly LimitOrderDelegatePermission[]; // CancelLimitOrder
```

**Returns**

The mask for `updateLimitOrderDelegatePermission`.
`MAX_LIMIT_ORDER_DELEGATE_PERMISSION` is the mask of every permission.

**Notes**

- Throws `InvalidPermission` for an unknown permission.

---

### calculateRewardAmount

**Function**

```typescript
calculateRewardAmount(timeDelta, emissionPerSecond, rounding): bigint
```

**Parameters**

```typescript
timeDelta: bigint; // Seconds
emissionPerSecond: bigint; // Q64.64 atoms per second
rounding: Rounding; // Up for a funding amount, Down for an emitted amount
```

**Returns**

`timeDelta * emissionPerSecond / 2^64`, rounded as requested, as the program
computes reward amounts.

**Notes**

- Throws `TypeCastFailed` when the result does not fit in a `u64`.

---

## Tick Helpers

Tick `i` has price `1.0001^i` (token Y per token X, in atoms), stored as a
Q64.64 sqrt price. A tick is usable by a pool when it is a multiple of the
pool's tick spacing within `MIN_TICK_ID..=MAX_TICK_ID`. Tick array `n` covers
the `MAX_TICKS_PER_ARRAY` (128) usable ticks starting at
`n * 128 * tickSpacing`.

### getSqrtPriceFromTickId

**Function**

```typescript
getSqrtPriceFromTickId(tickId): bigint
```

**Parameters**

```typescript
tickId: number; // Tick id, an integer in MIN_TICK_ID..=MAX_TICK_ID
```

**Returns**

The tick's Q64.64 sqrt price, `sqrt(1.0001^tickId) * 2^64`.

**Example**

```typescript
const initialSqrtPrice = getSqrtPriceFromTickId(0); // price 1
```

**Notes**

- Throws `InvalidParameters` for a tick id that is not an integer or lies
  outside `MIN_TICK_ID..=MAX_TICK_ID`.

---

### tickIdFromSqrtPrice

**Function**

```typescript
tickIdFromSqrtPrice(sqrtPrice): number
```

**Parameters**

```typescript
sqrtPrice: bigint; // Q64.64, within MIN_SQRT_PRICE..=MAX_SQRT_PRICE
```

**Returns**

The tick `T` with `getSqrtPriceFromTickId(T) <= sqrtPrice < getSqrtPriceFromTickId(T + 1)`.

**Notes**

- Throws `InvalidParameters` outside `MIN_SQRT_PRICE..=MAX_SQRT_PRICE`.

---

### tickIndexFromId

**Function**

```typescript
tickIndexFromId(tickId, tickSpacing): number
```

**Parameters**

```typescript
tickId: number; // Tick id
tickSpacing: number; // The pool's tick spacing, 1..=MAX_TICK_SPACING
```

**Returns**

The index of the tick array holding `tickId`.

**Example**

```typescript
const index = tickIndexFromId(poolState.tickCurrentId, poolState.tickSpacing);
const tickArray = await deriveTickArray(pool, index);
```

**Notes**

- Throws `InvalidParameters` for a tick spacing outside
  `1..=MAX_TICK_SPACING`.

---

### isUsableTickId

**Function**

```typescript
isUsableTickId(tickId, tickSpacing): boolean
```

**Parameters**

```typescript
tickId: number; // Tick id
tickSpacing: number; // The pool's tick spacing
```

**Returns**

Whether `tickId` is a multiple of `tickSpacing` within
`MIN_TICK_ID..=MAX_TICK_ID`.

---

### tickArrayIndexesForTickIds

**Function**

```typescript
tickArrayIndexesForTickIds(tickIds, tickSpacing): number[]
```

**Parameters**

```typescript
tickIds: number[]; // Tick ids
tickSpacing: number; // The pool's tick spacing
```

**Returns**

The indexes of the tick arrays holding `tickIds`, deduplicated and
ascending.

---

### tickArraysForTickIds

**Function**

```typescript
tickArraysForTickIds(pool, tickIds, tickSpacing, programAddress?): Promise<Address[]>
```

**Parameters**

```typescript
pool: Address; // Pool address
tickIds: number[]; // Tick ids
tickSpacing: number; // The pool's tick spacing
programAddress?: Address; // Default DLMM_PRO_PROGRAM_ADDRESS
```

**Returns**

The tick arrays holding `tickIds`, deduplicated and ascending by index: the
`tickArrays` order of the limit-order builders.

---

### tickArraysForRanges

**Function**

```typescript
tickArraysForRanges(pool, ranges, tickSpacing, programAddress?): Promise<Address[]>
```

**Parameters**

```typescript
pool: Address; // Pool address
ranges: TickRange[]; // Position ranges
tickSpacing: number; // The pool's tick spacing
programAddress?: Address; // Default DLMM_PRO_PROGRAM_ADDRESS
```

**Returns**

The tick arrays of every range endpoint, deduplicated and ascending by index:
the arrays the position builders pass. A swap uses `tickArraysForSwap`
instead.

---

## Account Helpers

### PDA Helpers

Each helper returns the address only, as a `Promise<Address>`. The optional
last `programAddress` argument defaults to the program in the last column.

| Helper                                                              | Seeds                                                    | Default program                 |
| ------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------- |
| `derivePool(config, tokenXMint, tokenYMint, programAddress?)`       | `"pool"`, config, the two mints in descending byte order | DLMM_PRO_PROGRAM_ADDRESS        |
| `deriveLaunchPool(tokenXMint, tokenYMint, programAddress?)`         | `"l_pool"`, the two mints in descending byte order       | DLMM_PRO_PROGRAM_ADDRESS        |
| `derivePoolAuthority(programAddress?)`                              | `"pool_auth"`                                            | DLMM_PRO_PROGRAM_ADDRESS        |
| `deriveEventAuthority(programAddress?)`                             | `"__event_authority"`                                    | DLMM_PRO_PROGRAM_ADDRESS        |
| `deriveOracle(pool, programAddress?)`                               | `"oracle"`, pool                                         | DLMM_PRO_PROGRAM_ADDRESS        |
| `deriveReserve(mint, pool, programAddress?)`                        | `"reserve"`, mint, pool                                  | DLMM_PRO_PROGRAM_ADDRESS        |
| `deriveTickArray(pool, tickArrayIndex, programAddress?)`            | `"tick_array"`, pool, index as `i32` LE                  | DLMM_PRO_PROGRAM_ADDRESS        |
| `deriveTickArrayBitmapExtension(pool, programAddress?)`             | `"bitmap"`, pool                                         | DLMM_PRO_PROGRAM_ADDRESS        |
| `derivePosition(nftMint, programAddress?)`                          | `"position"`, nftMint                                    | DLMM_PRO_PROGRAM_ADDRESS        |
| `deriveLimitOrder(nftMint, programAddress?)`                        | `"limit_order"`, nftMint                                 | DLMM_PRO_PROGRAM_ADDRESS        |
| `deriveRewardVault(pool, rewardIndex, programAddress?)`             | `"reward"`, pool, index as `u8`                          | DLMM_PRO_PROGRAM_ADDRESS        |
| `deriveStaticConfig(index, programAddress?)`                        | `"s_config"`, index as `u64` LE                          | DLMM_PRO_PROGRAM_ADDRESS        |
| `deriveDynamicConfig(poolCreatorAuthority, index, programAddress?)` | `"d_config"`, poolCreatorAuthority, index as `u64` LE    | DLMM_PRO_PROGRAM_ADDRESS        |
| `deriveOperator(whitelistedAddress, programAddress?)`               | `"operator"`, whitelistedAddress                         | DLMM_PRO_PROGRAM_ADDRESS        |
| `deriveTokenBadge(tokenMint, programAddress?)`                      | `"token_badge"`, tokenMint                               | ACCESS_REGISTRY_PROGRAM_ADDRESS |

`deriveStaticConfig` and `deriveDynamicConfig` take the index as a `bigint`
or a `number`. `deriveRewardVault` throws `InvalidRewardIndex` for an index
outside `0..NUM_REWARDS - 1`. For an access-registry operator, pass
`ACCESS_REGISTRY_PROGRAM_ADDRESS` to `deriveOperator`.

---

### findNftAccount

**Function**

```typescript
findNftAccount(nftMint, owner): Promise<Address>
```

**Parameters**

```typescript
nftMint: Address; // Position or limit-order NFT mint
owner: Address; // NFT owner; may be off curve
```

**Returns**

The owner's Token-2022 associated token account for the NFT, the default
`nftAccount` of every builder.

---

### getTokenProgram

**Function**

```typescript
getTokenProgram(tokenProgramFlag): Address
```

**Parameters**

```typescript
tokenProgramFlag: number; // poolState.tokenXFlag or tokenYFlag (TokenProgramFlags)
```

**Returns**

`TOKEN_PROGRAM_ADDRESS` for `TokenProgramFlags.TokenProgram`,
`TOKEN_2022_PROGRAM_ADDRESS` for `TokenProgramFlags.TokenProgram2022`.

**Example**

```typescript
const [userTokenX] = await findAssociatedTokenPda({
  mint: poolState.tokenXMint,
  owner: owner.address,
  tokenProgram: getTokenProgram(poolState.tokenXFlag),
});
```

**Notes**

- Throws `TypeCastFailed` for any other flag.

---

### wrapSOLInstruction

**Function**

```typescript
wrapSOLInstruction(from, to, amount): Instruction[]
```

**Parameters**

```typescript
from: TransactionSigner; // Source of the lamports; must sign
to: Address; // Wrapped SOL account
amount: bigint; // Lamports to wrap
```

**Returns**

A transfer of `amount` lamports and a sync-native instruction.

---

### unwrapSOLInstruction

**Function**

```typescript
unwrapSOLInstruction(owner, receiver?): Promise<Instruction>
```

**Parameters**

```typescript
owner: TransactionSigner; // Owner of the wrapped SOL account; must sign
receiver?: Address; // Receives the lamports; default owner
```

**Returns**

A close of the owner's wrapped SOL account.

---

### readClock

**Function**

```typescript
readClock(rpc): Promise<{ slot: bigint; timestamp: bigint; epoch: bigint }>
```

**Parameters**

```typescript
rpc: DlmmProRpc;
```

**Returns**

The Clock sysvar's slot, unix timestamp, and epoch: the chain time the
program checks activation points, reward windows, and transfer-fee epochs
against.

---

### getExtraAccountMetasForTransferHook

Resolves the extra accounts a Token-2022 transfer-hook program needs for one
transfer. The builders call it for every transfer whose `transferHook*` array
you omit.

**Function**

```typescript
getExtraAccountMetasForTransferHook(rpc, leg): Promise<AccountMeta[]>
```

**Parameters**

```typescript
rpc: DlmmProRpc; // RPC
leg: TransferHookLeg;

type TransferHookLeg = {
  mint: Address; // Transferred mint
  source: Address; // Source token account
  destination: Address; // Destination token account
  authority: Address; // Transfer authority: the user, or derivePoolAuthority() for a transfer out of the pool
};
```

**Returns**

The accounts that follow source, mint, destination, and authority in a
Token-2022 `transferChecked` for this transfer, the slice the program reads
from the remaining accounts. Empty for an SPL Token mint or a Token-2022 mint
without a hook.

**Example**

```typescript
const transferHookY = await getExtraAccountMetasForTransferHook(rpc, {
  mint: poolState.tokenYMint,
  source: await deriveReserve(poolState.tokenYMint, pool),
  destination: userTokenY,
  authority: await derivePoolAuthority(),
});
```

**Notes**

- The accounts are resolved for a transfer amount of zero. For a hook whose
  extra accounts depend on the amount, pass the `transferHookX`,
  `transferHookY`, `transferHookReferral`, or `transferHookReward` array to
  the builder yourself.
- A builder sends an explicit array, including `[]`, as given.

---

## Account Codec Helpers

### encodePoolExtensions

**Function**

```typescript
encodePoolExtensions(extensions): number
```

**Parameters**

```typescript
extensions: PoolExtension[]; // LiquidityMining, ActivationAccess
```

**Returns**

The `extensions` bitmask for pool initialization.

**Notes**

- Throws `InvalidParameters` for an unknown extension.

---

### isSupportExtension

**Function**

```typescript
isSupportExtension(extensions, extension): boolean
```

**Parameters**

```typescript
extensions: number; // poolState.extensions
extension: PoolExtension; // Extension to test
```

**Returns**

Whether `extension` is set in `extensions`.

**Example**

```typescript
const withReward = isSupportExtension(
  poolState.extensions,
  PoolExtension.LiquidityMining,
);
```

---

### isActionEnabled

**Function**

```typescript
isActionEnabled(circuitBreaker, action): boolean
```

**Parameters**

```typescript
circuitBreaker: CircuitBreaker | null; // fetchCircuitBreaker
action: ActionGroup; // Group of instructions to test
```

**Returns**

Whether the circuit breaker leaves `action` enabled. `null` enables every
action.

| `ActionGroup`        | Instructions                                                                                                                                                |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Swap`               | `swap`, `swapPartialFill`                                                                                                                                   |
| `AddLiquidity`       | `openPosition`, `expandPosition`, `addLiquidity`, `addLiquidityByWeight`, `addLiquidityImbalance`                                                           |
| `RemoveLiquidity`    | `removeLiquidity`, `removeLiquidityByBps`                                                                                                                   |
| `OpenLimitOrder`     | `openLimitOrder`                                                                                                                                            |
| `CloseLimitOrder`    | `cancelLimitOrder`, `closeLimitOrder`                                                                                                                       |
| `ClaimFee`           | `claimFee`, `claimProtocolFee2`, `claimPartnerFee`                                                                                                          |
| `ClaimReward`        | `claimReward`                                                                                                                                               |
| `PositionManagement` | `closePosition`, `removePosition`, `lockPermanentPosition`, `lockVestingPosition`, `updatePositionDelegatePermission`, `updateLimitOrderDelegatePermission` |
| `RewardManagement`   | `initializeReward`, `setRewardEmission`, `withdrawIneligibleRewards`, `updateRewardAuthority`                                                               |
| `CreatePool`         | `initializePoolWithStaticConfig`, `initializePoolWithDynamicConfig`, `initializeLaunchPool`                                                                 |
| `Maintenance`        | `initializeTickArray`, `initializeTickBitmapExtension`, `increaseOracleLength`, `refreshFeesAndRewards`                                                     |

**Example**

```typescript
const circuitBreaker = await client.state.fetchCircuitBreaker();
const canSwap = isActionEnabled(circuitBreaker, ActionGroup.Swap);
```

---

### Raw Account Decoders

These decode the variable tail of raw account data, for example from an
`accountNotifications` subscription. Each throws an `Error` when the data is
not that account type.

| Function                                    | Returns                                              |
| ------------------------------------------- | ---------------------------------------------------- |
| `decodePoolExtensionsFromData(data)`        | `DecodedPoolExtensions`                              |
| `decodePositionsFromData(data, withReward)` | Position slots, as `fetchPositionArrayWithPositions` |
| `decodeTicksFromData(data, withReward)`     | Ticks, as `fetchTickArraysWithTicks`                 |
| `decodeLimitOrderDataFromData(data)`        | `DecodedLimitOrderData[]`                            |
| `decodeObservationsFromData(data)`          | `DecodedObservation[]`                               |

**Example**

```typescript
const abortController = new AbortController();
const notifications = await rpcSubscriptions
  .accountNotifications(await derivePosition(nftMint), { encoding: "base64" })
  .subscribe({ abortSignal: abortController.signal });
for await (const { value } of notifications) {
  const data = getBase64Encoder().encode(value.data[0]);
  const positions = decodePositionsFromData(data, withReward);
}
```

---

## Base Fee and Activation Functions

A pool's base fee is a `BaseFeeMode` plus 31 bytes of `data`. The builders
below take fees in basis points and return the whole `baseFeeParameter`
(mode and data); they reject schedules pool initialization would reject
(`InvalidParameters`). The raw encoders produce only `data` and check that
each field fits its integer width. Fee numerators are over `FEE_DENOMINATOR`
(1,000,000,000), so 1,000,000 is 0.1%. Pool initialization requires every
fee the schedule can reach to lie within `MIN_FEE_NUMERATOR..=MAX_FEE_NUMERATOR`
(0.01% to 99%).

A pool with the ActivationAccess extension has two activation slots and
three whitelisted wallets (`poolActivation`). A swap, deposit, or withdrawal
is allowed only when both slots allow it, unless the swapper, or the
position or order owner, is the matching whitelisted wallet. Pool
initialization accepts these slot pairs, in this order: Open + Open,
Open + BondingCurve, Open + TimeBased, BondingCurve + TimeBased. Without a
TimeBased slot, `activationPoint` must be the current point; pass `null`.

### bpsToFeeNumerator

**Function**

```typescript
bpsToFeeNumerator(bps: number): bigint
```

**Parameters**

```typescript
bps: number; // Integer in 0..=10000
```

**Returns**

The fee over `FEE_DENOMINATOR`; 1 bps is 100,000.

---

### baseFeeParameters

Picks the builder from `baseFeeMode`. Equivalent of the damm-v2 SDK's
`getBaseFeeParams`, with each mode's fields at the top level instead of in a
per-mode sub-object.

**Function**

```typescript
baseFeeParameters(params: BaseFeeBpsParams): BaseFeeConfigParameters
```

**Parameters**

```typescript
type BaseFeeBpsParams =
  | { baseFeeMode: BaseFeeMode.Fixed; feeBps: number }
  | TimeSchedulerBpsParams
  | MarketCapSchedulerBpsParams;
```

**Returns**

The `baseFeeParameter` from `fixedBaseFeeParameters`,
`timeSchedulerBaseFeeParameters` or `marketCapSchedulerBaseFeeParameters`.

**Example**

```typescript
const baseFeeMode = BaseFeeMode.MarketCapSchedulerExponential; // e.g. from a UI selector
const baseFeeParameter = baseFeeParameters({
  baseFeeMode,
  startingBaseFeeBps: 1000,
  endingBaseFeeBps: 25,
  numberOfPeriod: 50,
  priceMultiple: 100,
  schedulerExpirationDuration: 86_400,
});
```

**Notes**

- The params type is a union keyed on `baseFeeMode`, so TypeScript requires
  the fields of the chosen mode.
- Throws `InvalidBaseFeeMode` for an unknown mode; other errors come from the
  chosen builder.

---

### fixedBaseFeeParameters

**Function**

```typescript
fixedBaseFeeParameters(feeBps: number): BaseFeeConfigParameters
```

**Parameters**

```typescript
feeBps: number; // Integer in 1..=9900
```

**Returns**

The `baseFeeParameter` for `BaseFeeMode.Fixed`.

**Example**

```typescript
const baseFeeParameter = fixedBaseFeeParameters(25); // 0.25%
```

---

### timeSchedulerBaseFeeParameters

A fee that starts at `startingBaseFeeBps` at the activation point and settles
at about `endingBaseFeeBps` after `totalDuration`. Equivalent of the damm-v2
SDK's `getFeeTimeSchedulerParams`.

**Function**

```typescript
timeSchedulerBaseFeeParameters(params: TimeSchedulerBpsParams): BaseFeeConfigParameters
```

**Parameters**

```typescript
type TimeSchedulerBpsParams = {
  baseFeeMode:
    BaseFeeMode.TimeSchedulerLinear | BaseFeeMode.TimeSchedulerExponential;
  startingBaseFeeBps: number; // Integer in 1..=9900
  endingBaseFeeBps: number; // Integer in 1..=9900, below startingBaseFeeBps
  numberOfPeriod: number; // Non-zero u16
  totalDuration: number; // Slots or seconds, per the pool's activation type
};
```

**Returns**

The `baseFeeParameter` for the chosen time scheduler mode.

**Example**

```typescript
const baseFeeParameter = timeSchedulerBaseFeeParameters({
  baseFeeMode: BaseFeeMode.TimeSchedulerLinear,
  startingBaseFeeBps: 5000, // 50%
  endingBaseFeeBps: 100, // 1%
  numberOfPeriod: 10,
  totalDuration: 3600, // seconds on a timestamp-activated pool
});
```

**Notes**

- The starting fee must be above the ending fee; for a constant fee use
  `fixedBaseFeeParameters`.
- The period length is `floor(totalDuration / numberOfPeriod)`, so the fee
  settles at or before `totalDuration`.
- Linear reduction is floored, so the settled fee is at or above the ending
  fee. Exponential `reductionFactor` is whole basis points, so the settled
  fee is at or just above `endingBaseFeeBps`.
- Throws `InvalidParameters` if `reductionFactor` rounds to zero (too many
  periods for the fee range).

---

### marketCapSchedulerBaseFeeParameters

A fee that falls as the spot price rises above the initial price, settling at
about `endingBaseFeeBps` at `priceMultiple` or after
`schedulerExpirationDuration`, whichever comes first. Equivalent of the
damm-v2 SDK's `getFeeMarketCapSchedulerParams`.

**Function**

```typescript
marketCapSchedulerBaseFeeParameters(params: MarketCapSchedulerBpsParams): BaseFeeConfigParameters
```

**Parameters**

```typescript
type MarketCapSchedulerBpsParams = {
  baseFeeMode:
    | BaseFeeMode.MarketCapSchedulerLinear
    | BaseFeeMode.MarketCapSchedulerExponential;
  startingBaseFeeBps: number; // Integer in 1..=9900
  endingBaseFeeBps: number; // Integer in 1..=9900, below startingBaseFeeBps
  numberOfPeriod: number; // Non-zero u16
  priceMultiple: number; // Spot-price multiple of the initial price at which the fee settles, > 1
  schedulerExpirationDuration: number; // Slots or seconds after activation, per the pool's activation type
};
```

**Returns**

The `baseFeeParameter` for the chosen market cap scheduler mode.

**Example**

```typescript
const baseFeeParameter = marketCapSchedulerBaseFeeParameters({
  baseFeeMode: BaseFeeMode.MarketCapSchedulerLinear,
  startingBaseFeeBps: 1000, // 10%
  endingBaseFeeBps: 25, // 0.25%
  numberOfPeriod: 50,
  priceMultiple: 100,
  schedulerExpirationDuration: 86_400,
});
```

**Notes**

- The starting fee must be above the ending fee; for a constant fee use
  `fixedBaseFeeParameters`.
- The sqrt-price step is `floor((sqrt(priceMultiple) - 1) * 10000 /
numberOfPeriod)` bps, so the fee settles at or before `priceMultiple`.
  Throws `InvalidParameters` if the step rounds to zero.
- Reduction rounding is as for `timeSchedulerBaseFeeParameters`.

---

### encodeFixedBaseFeeData

**Function**

```typescript
encodeFixedBaseFeeData(cliffFeeNumerator): Uint8Array
```

**Parameters**

```typescript
cliffFeeNumerator: bigint | number; // The fee, over FEE_DENOMINATOR
```

**Returns**

`data` for `BaseFeeMode.Fixed`.

---

### encodeTimeSchedulerBaseFeeData

A fee that starts at `cliffFeeNumerator` at the activation point and steps
down every `periodFrequency` slots or seconds.

**Function**

```typescript
encodeTimeSchedulerBaseFeeData(params: TimeSchedulerParams): Uint8Array
```

**Parameters**

```typescript
type TimeSchedulerParams = {
  cliffFeeNumerator: bigint | number; // Fee at the activation point
  periodFrequency: bigint | number; // Period length, in slots or seconds per the activation type
  reductionFactor: bigint | number; // Linear: numerator removed per period; exponential: basis points removed per period
  numberOfPeriod: number; // Periods until the fee settles
};
```

**Returns**

`data` for `BaseFeeMode.TimeSchedulerLinear` or
`BaseFeeMode.TimeSchedulerExponential`.

**Example**

```typescript
const baseFeeParameter = {
  baseFeeMode: BaseFeeMode.TimeSchedulerLinear,
  data: encodeTimeSchedulerBaseFeeData({
    cliffFeeNumerator: 500_000_000, // 50%
    periodFrequency: 60, // seconds on a timestamp-activated pool
    reductionFactor: 49_000_000, // 4.9% per period
    numberOfPeriod: 10, // settles at 1%
  }),
};
```

**Notes**

- After `n` periods the fee is `cliffFeeNumerator - reductionFactor * n`
  (linear) or `cliffFeeNumerator * (1 - reductionFactor / 10000)^n`
  (exponential), with `n` capped at `numberOfPeriod`. Before the activation
  point the settled fee applies.
- Pool initialization rejects a zero `periodFrequency`, `reductionFactor`, or
  `numberOfPeriod`.

---

### encodeMarketCapSchedulerBaseFeeData

A fee that starts at `cliffFeeNumerator` and steps down as the sqrt price
rises above its initial value.

**Function**

```typescript
encodeMarketCapSchedulerBaseFeeData(params: MarketCapSchedulerParams): Uint8Array
```

**Parameters**

```typescript
type MarketCapSchedulerParams = {
  cliffFeeNumerator: bigint | number; // Fee at or below the initial price
  reductionFactor: bigint | number; // Linear: numerator removed per step; exponential: basis points removed per step
  sqrtPriceStepBps: number; // Sqrt-price rise per step, in basis points of the initial sqrt price
  schedulerExpirationDuration: number; // Slots or seconds after activation when the fee settles regardless of price
  numberOfPeriod: number; // Steps until the fee settles
};
```

**Returns**

`data` for `BaseFeeMode.MarketCapSchedulerLinear` or
`BaseFeeMode.MarketCapSchedulerExponential`.

**Notes**

- The step count is
  `(sqrtPrice - initSqrtPrice) * 10000 / initSqrtPrice / sqrtPriceStepBps`,
  capped at `numberOfPeriod`, and the fee per step follows the time
  scheduler's formulas. Before activation and after
  `activationPoint + schedulerExpirationDuration` the settled fee applies.
- Pool initialization rejects a zero `reductionFactor`, `sqrtPriceStepBps`,
  `schedulerExpirationDuration`, or `numberOfPeriod`.

---

### getBaseFeeNumerator

Evaluates a pool's base fee the way the program does.

**Function**

```typescript
getBaseFeeNumerator(baseFee, currentPoint, activationPoint, initSqrtPrice, currentSqrtPrice): bigint
```

**Parameters**

```typescript
baseFee: BaseFeeConfig; // poolState.feeConfig.baseFee
currentPoint: bigint; // Current slot or timestamp, per poolState.activationType
activationPoint: bigint; // poolState.activationPoint
initSqrtPrice: bigint; // poolState.initSqrtPrice
currentSqrtPrice: bigint; // poolState.sqrtPrice
```

**Returns**

The base fee numerator over `FEE_DENOMINATOR`. A swap adds the dynamic fee,
when enabled, and caps the total at `MAX_FEE_NUMERATOR`.

**Example**

```typescript
const poolState = await client.state.fetchPool(pool);
const clock = await readClock(rpc);
const currentPoint =
  poolState.activationType === ActivationType.Slot
    ? clock.slot
    : clock.timestamp;
const numerator = getBaseFeeNumerator(
  poolState.feeConfig.baseFee,
  currentPoint,
  poolState.activationPoint,
  poolState.initSqrtPrice,
  poolState.sqrtPrice,
);
```

**Notes**

- Throws `InvalidBaseFeeMode` for an unknown mode.

---

### openActivationParameters

**Function**

```typescript
openActivationParameters(): PoolActivationInfoParameters
```

**Returns**

An activation slot that allows swaps, deposits, and withdrawals from pool
creation.

---

### bondingCurveActivationParameters

**Function**

```typescript
bondingCurveActivationParameters(params: BondingCurveActivationParams): PoolActivationInfoParameters
```

**Parameters**

```typescript
type BondingCurveActivationParams = {
  targetIncreaseBps: bigint | number; // Target sqrt price in basis points of the initial one; above 10000 (20000 doubles it)
};
```

**Returns**

An activation slot that allows swaps from creation, and deposits and
withdrawals once a swap takes the sqrt price to
`initSqrtPrice * targetIncreaseBps / 10000`. The slot stays open after that.

**Example**

```typescript
const poolActivation = {
  whitelistedSwap: DEFAULT_ADDRESS,
  whitelistedAddLiquidity: creator.address, // seeds the pool before the target
  whitelistedRemoveLiquidity: DEFAULT_ADDRESS,
  activations: [
    openActivationParameters(),
    bondingCurveActivationParameters({ targetIncreaseBps: 20_000 }),
  ],
};
```

**Notes**

- Pool initialization requires a `whitelistedAddLiquidity` other than the
  default key, since nobody else can deposit before the target, and a target
  sqrt price no higher than that of `MAX_TICK_ID` aligned to the tick spacing.

---

### timeBasedActivationParameters

**Function**

```typescript
timeBasedActivationParameters(params: TimeBasedActivationParams): PoolActivationInfoParameters
```

**Parameters**

```typescript
type TimeBasedActivationParams = {
  swapPoint: bigint; // Slot or timestamp swaps open; must equal the pool's activationPoint
  addLiquidityPoint: bigint; // Slot or timestamp deposits open
  removeLiquidityPoint: bigint; // Slot or timestamp withdrawals open
};
```

**Returns**

An activation slot that opens each action at its point.

**Example**

```typescript
// activationType: ActivationType.Timestamp, activationPoint: swapPoint
const { timestamp } = await readClock(rpc);
const swapPoint = timestamp + 3_600n;
const activations = [
  openActivationParameters(),
  timeBasedActivationParameters({
    swapPoint,
    addLiquidityPoint: timestamp + 600n,
    removeLiquidityPoint: swapPoint,
  }),
];
```

**Notes**

- Pool initialization requires each point between now and now plus
  `MAX_TIME_BUFFER` seconds, or `MAX_SLOT_BUFFER` slots on a slot-activated
  pool.
- Throws `InvalidParameters` for a negative point or one above `2^40 - 1`.

---

## Dynamic Fee

`getDynamicFeeParams` returns the `dynamicFeeParameter` for pool
initialization. The variable fee stays within 20% of `baseFeeBps`. The
volatility cap defaults to a 15% price move
(`DYNAMIC_FEE_MAX_PRICE_CHANGE_BPS`); filter, decay and reduction are
`DYNAMIC_FEE_FILTER_PERIOD` (10 s), `DYNAMIC_FEE_DECAY_PERIOD` (120 s) and
`DYNAMIC_FEE_REDUCTION_FACTOR` (5,000, 50%).

### getDynamicFeeParams

**Function**

```typescript
getDynamicFeeParams(
  baseFeeBps: number,
  minDeltaTickForSignificantSwap: number,
  options?: DynamicFeeParamsOptions,
): DynamicFeeParameters
```

**Parameters**

```typescript
baseFeeBps: number; // Integer in 0..=10000
minDeltaTickForSignificantSwap: number; // Non-zero u16
type DynamicFeeParamsOptions = {
  maxPriceChangeBps?: number; // Integer in 1..=10000; default 1500
  maxVolatilityAccumulator?: number; // Non-zero u24; used instead of maxPriceChangeBps
};
```

**Returns**

The `dynamicFeeParameter` for `poolFees`.

**Example**

```typescript
const dynamicFeeParameter = getDynamicFeeParams(25, 1); // 0.25% base fee
```

**Notes**

- `variableFeeControl` is the largest value whose fee at the volatility cap
  is still within 20% of `baseFeeBps`.
- When `maxVolatilityAccumulator` is set, `maxPriceChangeBps` is ignored.
- Throws `InvalidParameters` when `baseFeeBps` is outside `0..=10000`,
  `minDeltaTickForSignificantSwap` is not a non-zero u16, `maxPriceChangeBps`
  is outside `1..=10000`, or the volatility cap or `variableFeeControl` does
  not fit in a u24.

---

## Types and Constants

### Errors

```typescript
class PoolError extends Error {
  readonly code: PoolErrorCode;
}

enum PoolErrorCode {
  MathOverflow = 6000,
  // ...
  UnexpectedCircuitBreakerState = 6055,
}
```

Builders and helpers throw `PoolError` for input they can reject before
sending. `PoolErrorCode` has the program's error numbering, so the custom
error code of a failed transaction maps to the same name.
`PoolError.message` names the argument that failed and its constraint.

```typescript
try {
  await client.pool.quoteExactIn({ pool, inputAmount, swapForY: true });
} catch (error) {
  if (
    error instanceof PoolError &&
    error.code === PoolErrorCode.LiquidityIsZero
  ) {
    // no liquidity in that direction
  }
}

// A failed transaction's InstructionError: [0, { Custom: 6020 }]
PoolErrorCode[6020]; // "NotConsumingFullAmountIn"
```

---

### Enums

| Enum                               | Values                                                                                                                                                                                                                                                   |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BaseFeeMode`                      | `Fixed`, `TimeSchedulerLinear`, `TimeSchedulerExponential`, `MarketCapSchedulerLinear`, `MarketCapSchedulerExponential`                                                                                                                                  |
| `CollectFeeMode`                   | `OutputToken` (fee in the output token), `OnlyY` (fee always in token Y)                                                                                                                                                                                 |
| `ActivationType`                   | `Slot`, `Timestamp`                                                                                                                                                                                                                                      |
| `ActivationMode`                   | `Open`, `BondingCurve`, `TimeBased`                                                                                                                                                                                                                      |
| `PoolType`                         | `Static`, `Dynamic`, `LaunchPool`                                                                                                                                                                                                                        |
| `PoolExtension`                    | `LiquidityMining`, `ActivationAccess`                                                                                                                                                                                                                    |
| `PoolStatus`                       | `Swap`, `AddLiquidity`: bits of `poolState.poolStatus`; a set bit disables the action                                                                                                                                                                    |
| `TokenProgramFlags`                | `TokenProgram`, `TokenProgram2022`                                                                                                                                                                                                                       |
| `StrategyType`                     | `Spot`, `Curve`, `BidAsk`, `Custom`, `Wave`                                                                                                                                                                                                              |
| `LiquidityLayout`                  | `Vertical`, `Horizontal`                                                                                                                                                                                                                                 |
| `LiquiditySide`                    | `Bid`, `Ask`, `Active`                                                                                                                                                                                                                                   |
| `Rounding`                         | `Up`, `Down`                                                                                                                                                                                                                                             |
| `PositionDelegatePermission`       | `AddLiquidity`, `RemoveLiquidity`, `ClaimFee`, `ClaimReward`, `UpdatePositionRange`                                                                                                                                                                      |
| `LimitOrderDelegatePermission`     | `CancelLimitOrder`                                                                                                                                                                                                                                       |
| `DynamicConfigPermission`          | `CreatePoolWithoutMintValidation`                                                                                                                                                                                                                        |
| `OperatorPermission`               | `CreateConfigKey`, `RemoveConfigKey`, `SetPoolStatus`, `InitializeReward`, `UpdateRewardAuthority`, `UpdatePartnerFee`, `CircuitBreaker`                                                                                                                 |
| `ActionGroup`                      | `Swap`, `AddLiquidity`, `RemoveLiquidity`, `OpenLimitOrder`, `CloseLimitOrder`, `ClaimFee`, `ClaimReward`, `PositionManagement`, `RewardManagement`, `CreatePool`, `Maintenance`: bits of `CircuitBreaker.disabledActions`; a set bit disables the group |
| `AccessRegistryOperatorPermission` | `CreateTokenBadge`, `CloseTokenBadge`                                                                                                                                                                                                                    |

Values are numbered from 0 in the order listed.

---

### Constants

| Constant                              | Value                                           |
| ------------------------------------- | ----------------------------------------------- |
| `DLMM_PRO_PROGRAM_ADDRESS`            | `dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n`   |
| `ACCESS_REGISTRY_PROGRAM_ADDRESS`     | `regUFehW9oycnaV2auYyfqyYjKG1W1uLNT7rtUeemQr`   |
| `DEFAULT_ADDRESS`                     | The all-zero address of a key that is not set   |
| `NATIVE_MINT`                         | The wrapped SOL mint                            |
| `WHITELISTED_QUOTE_MINTS`             | Wrapped SOL and USDC                            |
| `MIN_TICK_ID` / `MAX_TICK_ID`         | -443636 / 443636                                |
| `MIN_SQRT_PRICE` / `MAX_SQRT_PRICE`   | Q64.64 sqrt-price bounds (`bigint`)             |
| `MAX_TICK_SPACING`                    | 256                                             |
| `MAX_TICKS_PER_ARRAY`                 | 128                                             |
| `BITMAP_SIZE`                         | 512; the inline bitmap covers indexes -512..511 |
| `POSITION_MAX_RANGE`                  | 45 slots per position                           |
| `LIMIT_ORDER_MAX_TICK`                | 25 ticks per limit order                        |
| `MAX_LIQUIDITY_WEIGHT`                | 255                                             |
| `NUM_REWARDS`                         | 2 reward slots per pool                         |
| `CREATOR_REWARD_INDEX`                | 0                                               |
| `MIN_REWARD_DURATION`                 | 86,400 s (`bigint`)                             |
| `MAX_REWARD_DURATION`                 | 31,536,000 s (`bigint`)                         |
| `MAX_REWARD_START_DELAY`              | 2,592,000 s (`bigint`)                          |
| `MAX_VESTING_DURATION`                | 315,360,000 s (`bigint`)                        |
| `MAX_VESTING_DURATION_SLOT`           | 1,576,800,000 slots (`bigint`)                  |
| `MAX_TIME_BUFFER` / `MAX_SLOT_BUFFER` | 2,592,000 s / 12,960,000 slots                  |
| `MS_PER_SLOT`                         | 200 ms                                          |
| `MAX_OBSERVATION_LENGTH`              | 500                                             |
| `MAX_REFERENCE_AGE`                   | 3,600 s (`bigint`)                              |
| `DYNAMIC_FEE_FILTER_PERIOD`           | 10 s                                            |
| `DYNAMIC_FEE_DECAY_PERIOD`            | 120 s                                           |
| `DYNAMIC_FEE_REDUCTION_FACTOR`        | 5,000 (50%)                                     |
| `DYNAMIC_FEE_MAX_PRICE_CHANGE_BPS`    | 1,500 (15%)                                     |
| `FEE_DENOMINATOR`                     | 1,000,000,000 (`bigint`)                        |
| `MIN_FEE_NUMERATOR`                   | 100,000, 0.01% (`bigint`)                       |
| `MAX_FEE_NUMERATOR`                   | 990,000,000, 99% (`bigint`)                     |
| `MAX_BASIS_POINT`                     | 10,000                                          |
| `MM_PROTOCOL_FEE_BPS`                 | 1,000: protocol share of the market-maker fee   |
| `MM_LAUNCH_POOL_PROTOCOL_FEE_BPS`     | 2,000: the same on a launch pool                |
| `LIMIT_ORDER_PROTOCOL_FEE_BPS`        | 5,000: protocol share of the limit-order fee    |
| `LIMIT_ORDER_REFERRAL_FEE_BPS`        | 2,000: referral share of an order's fee         |
| `HOST_FEE_BPS`                        | 2,000: host share of the protocol fee           |
| `MAX_PARTNER_FEE_BPS`                 | 5,000                                           |
| `MAX_POSITION_DELEGATE_PERMISSION`    | 31                                              |
| `MAX_LIMIT_ORDER_DELEGATE_PERMISSION` | 1                                               |
| `Q64`                                 | 2^64 (`bigint`)                                 |

---

### IDL

The package exports both IDLs and their Anchor types:

```typescript
import {
  AccessRegistryIDL, // JSON
  DlmmProIDL, // JSON
  type AccessRegistryTypes,
  type DlmmProTypes,
} from "@meteora-ag/dlmm-pro-sdk";
```

The JSON files are also published as `@meteora-ag/dlmm-pro-sdk/idl/dlmm-pro`
and `@meteora-ag/dlmm-pro-sdk/idl/access-registry`. Account and instruction
types derived from the IDL, such as `Pool`, `TickRange`, and
`SwapExactInParameters`, are exported from the package root.
