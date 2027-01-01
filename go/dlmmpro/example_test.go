package dlmmpro_test

import (
	"context"
	"errors"
	"fmt"
	"log"
	"math/big"

	"github.com/gagliardetto/solana-go"
	"github.com/gagliardetto/solana-go/rpc"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
)

func ExampleClient_Swap() {
	ctx := context.Background()
	client := dlmmpro.NewClient(rpc.New(rpc.MainNetBeta_RPC))
	user := solana.MustPublicKeyFromBase58("YOUR_WALLET_ADDRESS")

	state, err := client.FetchSwapState(ctx, dlmmpro.SwapStateParams{
		Pool:     solana.MustPublicKeyFromBase58("POOL_ADDRESS"),
		SwapForY: true,
	})
	if err != nil {
		log.Fatal(err)
	}
	quote, err := dlmmpro.QuoteExactIn(dlmmpro.QuoteParams{State: state, AmountIn: 1_000_000, SlippageBps: 50})
	if errors.Is(err, dlmmpro.ErrInsufficientLiquidity) {
		log.Fatal("the pool cannot take that much")
	}
	if err != nil {
		log.Fatal(err)
	}
	instructions, err := client.Swap(ctx, dlmmpro.SwapParams{
		State:        state,
		User:         user,
		AmountIn:     1_000_000,
		MinAmountOut: quote.MinAmountOut,
	})
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(quote.AmountOut, len(instructions))
}

// Sells token X until the price is 1% lower.
func ExampleClient_SwapPartialFill() {
	ctx := context.Background()
	client := dlmmpro.NewClient(rpc.New(rpc.MainNetBeta_RPC))
	user := solana.MustPublicKeyFromBase58("YOUR_WALLET_ADDRESS")

	pool, err := client.FetchPool(ctx, solana.MustPublicKeyFromBase58("POOL_ADDRESS"))
	if err != nil {
		log.Fatal(err)
	}
	// A tick is a price step of 0.01%.
	limit := pool.Data.TickCurrentId - 100
	state, err := client.FetchSwapState(ctx, dlmmpro.SwapStateParams{Pool: pool.Address, SwapForY: true, TickIDLimit: &limit})
	if err != nil {
		log.Fatal(err)
	}
	quote, err := dlmmpro.QuotePartialFill(dlmmpro.PartialFillQuoteParams{
		QuoteParams: dlmmpro.QuoteParams{State: state, AmountIn: 1_000_000_000, SlippageBps: 50},
		TickIDLimit: &limit,
	})
	if err != nil {
		log.Fatal(err)
	}
	instructions, err := client.SwapPartialFill(ctx, dlmmpro.SwapPartialFillParams{
		SwapParams: dlmmpro.SwapParams{
			State:        state,
			User:         user,
			AmountIn:     1_000_000_000,
			MinAmountOut: quote.MinAmountOut,
		},
		TickIDLimit: &limit,
	})
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(quote.AmountIn, quote.AmountOut, len(instructions))
}

// Creates a pool whose fee drops from 50% to 1% over the first hour.
func ExampleClient_CreateLaunchPool() {
	ctx := context.Background()
	client := dlmmpro.NewClient(rpc.New(rpc.MainNetBeta_RPC))
	creator := solana.MustPublicKeyFromBase58("CREATOR_WALLET_ADDRESS")

	baseFee, err := dlmmpro.TimeSchedulerBaseFee(dlmmpro.TimeSchedulerParams{
		Mode:           dlmmpro.BaseFeeModeTimeSchedulerExponential,
		StartingFeeBps: 5_000,
		EndingFeeBps:   100,
		NumberOfPeriod: 60,
		TotalDuration:  3_600,
	})
	if err != nil {
		log.Fatal(err)
	}
	// A token with 6 decimals at 0.00002 SOL.
	sqrtPrice, err := dlmmpro.SqrtPriceFromPrice(big.NewRat(2, 100_000), 6, 9)
	if err != nil {
		log.Fatal(err)
	}
	pool, instructions, err := client.CreateLaunchPool(ctx, dlmmpro.CreateLaunchPoolParams{
		NewPoolParams: dlmmpro.NewPoolParams{
			TokenXMint: solana.MustPublicKeyFromBase58("TOKEN_MINT_ADDRESS"),
			TokenYMint: solana.WrappedSol,
			Creator:    creator,
			SqrtPrice:  sqrtPrice,
		},
		PoolSettings: dlmmpro.PoolSettings{
			BaseFee:        baseFee,
			TickSpacing:    100,
			CollectFeeMode: dlmmpro.CollectFeeModeOnlyY,
			ActivationType: dlmmpro.ActivationTypeTimestamp,
		},
	})
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(pool.Address, len(instructions))
}

func ExampleClient_OpenPosition() {
	ctx := context.Background()
	client := dlmmpro.NewClient(rpc.New(rpc.MainNetBeta_RPC))
	owner := solana.MustPublicKeyFromBase58("YOUR_WALLET_ADDRESS")

	pool, err := client.FetchPool(ctx, solana.MustPublicKeyFromBase58("POOL_ADDRESS"))
	if err != nil {
		log.Fatal(err)
	}
	spacing := int32(pool.Data.TickSpacing)
	current := dlmmpro.AlignTick(pool.Data.TickCurrentId, pool.Data.TickSpacing)
	nft := solana.NewWallet().PrivateKey
	position, instructions, err := client.OpenPosition(dlmmpro.OpenPositionParams{
		Pool:    pool,
		Owner:   owner,
		NFTMint: nft.PublicKey(),
		Ranges:  []dlmmpro.TickRange{{LowerID: current - 10*spacing, UpperID: current + 10*spacing}},
	})
	if err != nil {
		log.Fatal(err)
	}
	deposit, err := client.AddLiquidityFromAmounts(ctx, dlmmpro.AddLiquidityFromAmountsParams{
		PositionParams: dlmmpro.PositionParams{Position: position, Owner: owner},
		AmountX:        1_000_000,
		AmountY:        1_000_000,
	})
	if err != nil {
		log.Fatal(err)
	}
	// The transaction is signed by the owner and nft.
	fmt.Println(position.Address, len(instructions)+len(deposit))
}

// Claims the fees of every position that has some.
func ExampleClient_ClaimFees() {
	ctx := context.Background()
	client := dlmmpro.NewClient(rpc.New(rpc.MainNetBeta_RPC))
	owner := solana.MustPublicKeyFromBase58("YOUR_WALLET_ADDRESS")

	positions, err := client.FetchPositionsByOwner(ctx, owner)
	if err != nil {
		log.Fatal(err)
	}
	for _, position := range positions {
		fees, err := client.FetchClaimableFees(ctx, position)
		if err != nil {
			log.Fatal(err)
		}
		if fees.X == 0 && fees.Y == 0 {
			continue
		}
		instructions, err := client.ClaimFees(ctx, dlmmpro.ClaimFeesParams{
			PositionParams: dlmmpro.PositionParams{Position: position, Owner: owner},
		})
		if err != nil {
			log.Fatal(err)
		}
		fmt.Println(fees.X, fees.Y, len(instructions))
	}
}

func ExamplePriceFromSqrtPrice() {
	sqrtPrice := new(big.Int).Lsh(big.NewInt(3), 63) // 1.5 as Q64.64
	fmt.Println(dlmmpro.PriceFromSqrtPrice(sqrtPrice, 9, 6).FloatString(2))
	// Output: 2250.00
}

func ExampleBuildShape() {
	shape, err := dlmmpro.BuildShape(dlmmpro.ShapeParams{
		Strategy:    dlmmpro.StrategyBidAsk,
		MinTickID:   -30,
		MaxTickID:   30,
		TickSpacing: 10,
	})
	if err != nil {
		log.Fatal(err)
	}
	for _, column := range shape.Columns {
		fmt.Println(column.LowerID, column.Weight)
	}
	// Output:
	// -30 4
	// -20 3
	// -10 2
	// 0 1
	// 10 2
	// 20 3
	// 30 4
}
