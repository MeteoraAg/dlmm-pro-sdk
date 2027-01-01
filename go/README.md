# DLMM Pro Go SDK

Go client for the Meteora DLMM Pro program, built on
[solana-go](https://github.com/gagliardetto/solana-go).

```bash
go get github.com/MeteoraAg/dlmm-pro-sdk/go@latest
```

It has two packages:

- `dlmmpro` is the client: account readers, instruction builders, quotes,
  liquidity shapes, and price, fee and slippage helpers.
- `dlmmproidl` is generated from the program's IDL: account, event and error
  types, and a builder for each single instruction.

The function reference is on
[pkg.go.dev](https://pkg.go.dev/github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro).

## Client

```go
import (
	"github.com/gagliardetto/solana-go"
	"github.com/gagliardetto/solana-go/rpc"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
)

rpcClient := rpc.New(rpc.MainNetBeta_RPC)
client := dlmmpro.NewClient(rpcClient)
```

Reads use the `confirmed` commitment. Pass
`dlmmpro.WithCommitment(rpc.CommitmentFinalized)` to change it.

Builders take accounts that were read before, such as a pool or a position, and
return `[]solana.Instruction`. They create missing token accounts and tick
arrays, wrap the SOL that is paid, and unwrap the SOL that is received. SOL that
the wallet holds wrapped already is not counted, and is unwrapped too.

Nothing is sent, so add the instructions to a transaction, sign it and send it:

```go
func send(ctx context.Context, rpcClient *rpc.Client, wsClient *ws.Client, instructions []solana.Instruction, payer solana.PrivateKey, signers ...solana.PrivateKey) (solana.Signature, error) {
	latest, err := rpcClient.GetLatestBlockhash(ctx, rpc.CommitmentConfirmed)
	if err != nil {
		return solana.Signature{}, err
	}
	transaction, err := solana.NewTransaction(instructions, latest.Value.Blockhash, solana.TransactionPayer(payer.PublicKey()))
	if err != nil {
		return solana.Signature{}, err
	}
	signers = append(signers, payer)
	_, err = transaction.Sign(func(key solana.PublicKey) *solana.PrivateKey {
		for i := range signers {
			if signers[i].PublicKey() == key {
				return &signers[i]
			}
		}
		return nil
	})
	if err != nil {
		return solana.Signature{}, err
	}
	return sendandconfirm.SendAndConfirmTransactionWithBlockhashLifetime(ctx, rpcClient, wsClient, transaction,
		latest.Value.LastValidBlockHeight, rpc.CommitmentConfirmed,
		rpc.TransactionOpts{PreflightCommitment: rpc.CommitmentConfirmed})
}
```

`sendandconfirm` is
`github.com/gagliardetto/solana-go/rpc/sendAndConfirmTransaction`, and
`ws.Connect` opens the `wsClient`. The examples below use this `send`, and leave
out `if err != nil { return err }` after each call.

## Swap

```go
state, err := client.FetchSwapState(ctx, dlmmpro.SwapStateParams{
	Pool:     poolAddress,
	SwapForY: true, // sells token X
})
quote, err := dlmmpro.QuoteExactIn(dlmmpro.QuoteParams{
	State:       state,
	AmountIn:    1_000_000,
	SlippageBps: 50, // 0.5%
})
instructions, err := client.Swap(ctx, dlmmpro.SwapParams{
	State:        state,
	User:         user.PublicKey(),
	AmountIn:     1_000_000,
	MinAmountOut: quote.MinAmountOut,
})
signature, err := send(ctx, rpcClient, wsClient, instructions, user)
```

`QuoteExactIn` returns `dlmmpro.ErrInsufficientLiquidity` when the swap cannot
use the whole input. `QuotePartialFill` and `SwapPartialFill` fill what they can,
up to a price limit if there is one.

## Create a pool

```go
config, err := client.FetchStaticConfig(ctx, configAddress)

// 1.5 token Y for a token X, with 9 and 6 decimals.
sqrtPrice, err := dlmmpro.SqrtPriceFromPrice(big.NewRat(3, 2), 9, 6)

pool, instructions, err := client.CreatePool(ctx, dlmmpro.CreatePoolParams{
	NewPoolParams: dlmmpro.NewPoolParams{
		TokenXMint: tokenX,
		TokenYMint: tokenY,
		Creator:    creator.PublicKey(),
		SqrtPrice:  sqrtPrice,
	},
	Config: config,
})
signature, err := send(ctx, rpcClient, wsClient, instructions, creator)
```

`CreateLaunchPool` and `CreateCustomPool` create a pool with its own fees, tick
spacing and activation. The base fee comes from `FixedBaseFee`,
`TimeSchedulerBaseFee` or `MarketCapSchedulerBaseFee`, and the dynamic fee from
`NewDynamicFee`.

## Open a position

A position holds liquidity in up to 45 price ranges. The tick at each end is a
multiple of the pool's tick spacing. `OpenPosition` returns the position, so the
deposit can go into the same transaction:

```go
pool, err := client.FetchPool(ctx, poolAddress)
spacing := int32(pool.Data.TickSpacing)
current := dlmmpro.AlignTick(pool.Data.TickCurrentId, pool.Data.TickSpacing)

nft := solana.NewWallet().PrivateKey
position, instructions, err := client.OpenPosition(dlmmpro.OpenPositionParams{
	Pool:    pool,
	Owner:   owner.PublicKey(),
	NFTMint: nft.PublicKey(),
	Ranges:  []dlmmpro.TickRange{{LowerID: current - 10*spacing, UpperID: current + 10*spacing}},
})
deposit, err := client.AddLiquidityFromAmounts(ctx, dlmmpro.AddLiquidityFromAmountsParams{
	PositionParams: dlmmpro.PositionParams{Position: position, Owner: owner.PublicKey()},
	Range:          0,
	AmountX:        1_000_000,
	AmountY:        1_000_000,
})
signature, err := send(ctx, rpcClient, wsClient, append(instructions, deposit...), owner, nft)
```

To spread a deposit over many ranges, build a shape:

```go
shape, err := dlmmpro.BuildShape(dlmmpro.ShapeParams{
	Strategy:      dlmmpro.StrategyCurve,
	MinTickID:     current - 5*spacing,
	MaxTickID:     current + 5*spacing,
	TickSpacing:   pool.Data.TickSpacing,
	CurrentTickID: pool.Data.TickCurrentId,
})
position, instructions, err := client.OpenPosition(dlmmpro.OpenPositionParams{
	Pool:    pool,
	Owner:   owner.PublicKey(),
	NFTMint: nft.PublicKey(),
	Ranges:  shape.TickRanges(),
})
signature, err := send(ctx, rpcClient, wsClient, instructions, owner, nft)

fees, err := client.FetchTransferFees(ctx, pool)
multiplier, err := dlmmpro.MultiplierFromAmounts(pool.Price(), pool.Data.TickSpacing, shape.Ranges, 1_000_000, 1_000_000, fees)
deposit, err := client.AddLiquidityByWeight(ctx, dlmmpro.AddLiquidityByWeightParams{
	PositionParams: dlmmpro.PositionParams{Position: position, Owner: owner.PublicKey()},
	Multiplier:     multiplier,
	Weights:        shape.Weights(0),
	MaxAmountX:     1_000_000,
	MaxAmountY:     1_000_000,
})
signature, err := send(ctx, rpcClient, wsClient, deposit, owner)
```

## Claim fees and withdraw

```go
positions, err := client.FetchPositionsByOwner(ctx, owner.PublicKey())
params := dlmmpro.PositionParams{Position: positions[0], Owner: owner.PublicKey()}

fees, err := client.FetchClaimableFees(ctx, positions[0])
claim, err := client.ClaimFees(ctx, dlmmpro.ClaimFeesParams{PositionParams: params})
signature, err := send(ctx, rpcClient, wsClient, claim, owner)

withdrawal, err := client.RemoveLiquidityByShare(ctx, dlmmpro.RemoveLiquidityByShareParams{
	PositionParams: params,
	Bps:            dlmmpro.BasisPointMax, // all of it
})
signature, err := send(ctx, rpcClient, wsClient, withdrawal, owner)
```

`CompoundFees` claims and deposits the fees again in one transaction, and
`ClosePosition` returns the rent of an empty position.

## Limit orders

An ask sells token X above the current tick. A bid sells token Y at the current
tick and below.

```go
nft := solana.NewWallet().PrivateKey
address, instructions, err := client.OpenLimitOrder(ctx, dlmmpro.OpenLimitOrderParams{
	Pool:      pool,
	Owner:     owner.PublicKey(),
	NFTMint:   nft.PublicKey(),
	IsAsk:     true,
	Ticks:     []dlmmpro.OrderTick{{TickID: current + 5*spacing, Amount: 1_000_000}},
	MaxAmount: 1_000_000,
})
signature, err := send(ctx, rpcClient, wsClient, instructions, owner, nft)

// Later, filled or not.
order, err := client.FetchLimitOrder(ctx, address)
canceled, err := client.CancelLimitOrder(ctx, dlmmpro.CancelLimitOrderParams{
	LimitOrder: order,
	Owner:      owner.PublicKey(),
})
closed, err := client.CloseLimitOrder(dlmmpro.CloseLimitOrderParams{
	LimitOrder: order,
	Owner:      owner.PublicKey(),
})
signature, err := send(ctx, rpcClient, wsClient, append(canceled, closed...), owner)
```

`CancelLimitOrder` pays out what was filled and what was not.

## Errors

Errors wrap `dlmmpro.ErrInvalidParameter`, `dlmmpro.ErrInsufficientLiquidity` and
the others in the package, for `errors.Is`. The program's own errors are
`dlmmproidl.DlmmProError`.

## Development

Run from the root of the repository:

```bash
pnpm generate:go                          # dlmmproidl and the test vectors
cd go
go test ./...                             # offline, against the TypeScript SDK's quotes and shapes
go test -tags integration ./...           # also on a local validator
```

The integration tests need `solana-test-validator` 4.1.2 or later. They run the
programs in `tests/fixtures`.
