//go:build integration

package dlmmpro_test

import (
	"fmt"
	"math/big"
	"testing"

	"github.com/gagliardetto/solana-go"
	associatedtokenaccount "github.com/gagliardetto/solana-go/programs/associated-token-account"
	"github.com/gagliardetto/solana-go/rpc"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// swapStep is a swap of a test.
type swapStep struct {
	swapForY bool
	amount   uint64
	partial  bool
	limit    *int32
	referral bool
}

func TestSwapMatchesQuote(t *testing.T) {
	t.Parallel()
	for name, change := range poolVariants(t) {
		for pairName, pair := range tokenPairs {
			t.Run(name+", "+pairName, func(t *testing.T) {
				t.Parallel()
				trader := newWallet(t)
				settings := poolSettings(t)
				change(&settings)
				settings.Activation = nil
				pool := createPool(t, trader, pair, settings)
				addLadder(t, trader, pool)
				limitUp, limitDown, limitPast := int32(1_234), int32(-777), int32(-3_000)
				for _, step := range []swapStep{
					{swapForY: true, amount: 2},
					{swapForY: false, amount: 700_000_000, referral: true},
					{swapForY: true, amount: 5_000_000},
					{swapForY: false, amount: 30_000_000_000},
					{swapForY: true, amount: 45_000_000_000, referral: true},
					{swapForY: false, amount: 400_000_000_000, partial: true, limit: &limitUp},
					{swapForY: true, amount: 400_000_000_000, partial: true, limit: &limitDown, referral: true},
					{swapForY: true, amount: 1_234_567, partial: true},
					{swapForY: true, amount: 900_000_000_000, partial: true, limit: &limitPast},
					{swapForY: false, amount: 60_000_000_000},
				} {
					checkSwap(t, trader, pool.Address, step)
				}
			})
		}
	}
}

// addLadder adds liquidity around tick 0, with gaps and overlaps, and limit
// orders on both sides.
func addLadder(t *testing.T, owner solana.PrivateKey, pool dlmmpro.Pool) {
	t.Helper()
	position := openPosition(t, owner, pool,
		dlmmpro.TickRange{LowerID: -500, UpperID: 500},
		dlmmpro.TickRange{LowerID: -2_000, UpperID: 3_000},
		dlmmpro.TickRange{LowerID: -20, UpperID: 20},
		dlmmpro.TickRange{LowerID: 4_000, UpperID: 9_000},
	)
	var liquidity []dlmmpro.RangeLiquidity
	for i, amount := range []int64{2_000_000_000_000, 300_000_000_000, 9_000_000_000_000, 500_000_000_000} {
		liquidity = append(liquidity, dlmmpro.RangeLiquidity{Index: i, Liquidity: big.NewInt(amount)})
	}
	run(t, owner)(client.AddLiquidity(t.Context(), dlmmpro.AddLiquidityParams{
		PositionParams: dlmmpro.PositionParams{Position: position, Owner: owner.PublicKey()},
		Liquidity:      liquidity,
		MaxAmountX:     startingTokens / 2,
		MaxAmountY:     startingTokens / 2,
	}))
	openLimitOrder(t, owner, pool, true, []dlmmpro.OrderTick{{TickID: 30, Amount: 1_000_000_000}, {TickID: 500, Amount: 20_000_000}, {TickID: 1_230, Amount: 5_000_000_000}})
	openLimitOrder(t, owner, pool, false, []dlmmpro.OrderTick{{TickID: -400, Amount: 1}, {TickID: -30, Amount: 2_000_000_000}, {TickID: -2_500, Amount: 7_000_000_000}})
}

// checkSwap quotes and sends a swap, and compares the quote with the program's
// event, the pool and the trader's balances.
func checkSwap(t *testing.T, trader solana.PrivateKey, pool solana.PublicKey, step swapStep) {
	t.Helper()
	label := fmt.Sprintf("swap %+v", step)
	state, err := client.FetchSwapState(t.Context(), dlmmpro.SwapStateParams{Pool: pool, SwapForY: step.swapForY, TickIDLimit: step.limit})
	if err != nil {
		t.Fatalf("%s: %v", label, err)
	}
	quote := quoteSwap(t, state, step)
	params := dlmmpro.SwapParams{State: state, User: trader.PublicKey(), AmountIn: step.amount, MinAmountOut: quote.MinAmountOut}
	if step.referral {
		params.ReferralTokenAccount = createTokenAccount(t, trader, solana.NewWallet().PublicKey(), state.FeeMint(), programOf(state.Pool, state.FeeMint()))
	}
	mintIn, mintOut := state.Pool.Data.TokenYMint, state.Pool.Data.TokenXMint
	if step.swapForY {
		mintIn, mintOut = mintOut, mintIn
	}
	balance := func(mint solana.PublicKey) uint64 {
		return tokenBalance(t, trader.PublicKey(), mint, programOf(state.Pool, mint))
	}
	beforeIn, beforeOut := balance(mintIn), balance(mintOut)
	var signature solana.Signature
	if step.partial {
		signature = run(t, trader)(client.SwapPartialFill(t.Context(), dlmmpro.SwapPartialFillParams{
			SwapParams: params, TickIDLimit: step.limit, FeeLimit: dlmmproidl.FeeLimit{},
		}))
	} else {
		signature = run(t, trader)(client.Swap(t.Context(), params))
	}

	// Fees depend on the time, so quote again for when the swap executed.
	state.Clock.Slot, state.Clock.UnixTimestamp = executedAt(t, signature)
	quote = quoteSwap(t, state, step)
	event := readEvent[dlmmproidl.EvtSwap](t, signature, dlmmproidl.EvtSwapDiscriminator)
	got := dlmmpro.SwapQuote{
		AmountIn:      event.AmountIn,
		AmountOut:     event.AmountOut,
		MinAmountOut:  quote.MinAmountOut,
		AmountLeft:    event.AmountLeft,
		TransferFeeIn: event.TransferFeeIn, TransferFeeOut: event.TransferFeeOut,
		LiquidityFee: event.MmFee, LimitOrderFee: event.LimitOrderFee, ProtocolFee: event.ProtocolFee,
		ReferralFee: event.HostFee, PartnerFee: event.PartnerFee,
		FeesInTokenX: event.FeesOnTokenX,
		SqrtPrice:    event.PostSqrtPrice.BigInt(), TickID: event.PostTickId,
		Liquidity:  fetchPool(t, pool).Data.Liquidity.BigInt(),
		TickArrays: quote.TickArrays,
	}
	if fmt.Sprint(got) != fmt.Sprint(quote) {
		t.Errorf("%s:\n%+v, quoted\n%+v", label, got, quote)
	}
	if paid, received := beforeIn-balance(mintIn), balance(mintOut)-beforeOut; paid != quote.AmountIn || received != quote.AmountOut {
		t.Errorf("%s took %d and returned %d, quoted %d and %d", label, paid, received, quote.AmountIn, quote.AmountOut)
	}
	if step.referral {
		if referred := accountBalance(t, params.ReferralTokenAccount); referred == 0 || referred > quote.ReferralFee {
			t.Errorf("%s: the referral got %d, quoted %d before the transfer fee", label, referred, quote.ReferralFee)
		}
	}
}

func quoteSwap(t *testing.T, state dlmmpro.SwapState, step swapStep) dlmmpro.SwapQuote {
	t.Helper()
	params := dlmmpro.QuoteParams{State: state, AmountIn: step.amount, SlippageBps: 50, HasReferral: step.referral}
	var quote dlmmpro.SwapQuote
	var err error
	if step.partial {
		quote, err = dlmmpro.QuotePartialFill(dlmmpro.PartialFillQuoteParams{QuoteParams: params, TickIDLimit: step.limit})
	} else {
		quote, err = dlmmpro.QuoteExactIn(params)
	}
	if err != nil {
		t.Fatalf("quote %+v: %v", step, err)
	}
	return quote
}

func TestSwapSOLBalances(t *testing.T) {
	t.Parallel()
	// Another wallet pays the transaction fee, so that the trader's SOL changes by
	// the swap alone.
	trader, feePayer := newWallet(t), newWallet(t)
	receiver := solana.NewWallet().PublicKey()
	pool := createSOLPool(t, feePayer)
	run(t, feePayer)(client.AddLiquidityFromAmounts(t.Context(), dlmmpro.AddLiquidityFromAmountsParams{
		PositionParams: dlmmpro.PositionParams{
			Position: openPosition(t, feePayer, pool, dlmmpro.TickRange{LowerID: -10_000, UpperID: 10_000}),
			Owner:    feePayer.PublicKey(),
		},
		AmountX: 50 * solana.LAMPORTS_PER_SOL, AmountY: 50 * solana.LAMPORTS_PER_SOL,
	}))
	createTokenAccount(t, trader, trader.PublicKey(), pool.Data.TokenXMint, solana.TokenProgramID)

	state := fetchSwapState(t, pool.Address, false)
	before := solBalance(t, trader.PublicKey())
	const paid = solana.LAMPORTS_PER_SOL
	run(t, feePayer, trader)(client.Swap(t.Context(), dlmmpro.SwapParams{State: state, User: trader.PublicKey(), AmountIn: paid}))
	if got := before - solBalance(t, trader.PublicKey()); got != paid {
		t.Errorf("a swap took %d lamports, want %d", got, paid)
	}
	// What a partial fill leaves comes back as SOL.
	limit := int32(200)
	step := swapStep{amount: 20 * solana.LAMPORTS_PER_SOL, partial: true, limit: &limit}
	state = fetchSwapState(t, pool.Address, false)
	quote := quoteSwap(t, state, step)
	before = solBalance(t, trader.PublicKey())
	run(t, feePayer, trader)(client.SwapPartialFill(t.Context(), dlmmpro.SwapPartialFillParams{
		SwapParams: dlmmpro.SwapParams{State: state, User: trader.PublicKey(), AmountIn: step.amount}, TickIDLimit: step.limit,
	}))
	if got := before - solBalance(t, trader.PublicKey()); got != quote.AmountIn || quote.AmountLeft == 0 {
		t.Errorf("a partial fill took %d lamports, quoted %d and %d left", got, quote.AmountIn, quote.AmountLeft)
	}

	rent, err := validatorRPC.GetMinimumBalanceForRentExemption(t.Context(), 165, rpc.CommitmentConfirmed)
	if err != nil {
		t.Fatal(err)
	}
	const sold = 300_000_000
	for _, to := range []solana.PublicKey{trader.PublicKey(), receiver} {
		state := fetchSwapState(t, pool.Address, true)
		quote := quoteSwap(t, state, swapStep{swapForY: true, amount: sold})
		before := solBalance(t, trader.PublicKey())
		run(t, feePayer, trader)(client.Swap(t.Context(), dlmmpro.SwapParams{
			State: state, User: trader.PublicKey(), Payer: feePayer.PublicKey(), Receiver: to, AmountIn: sold, MinAmountOut: quote.AmountOut,
		}))
		if to == receiver {
			if got := tokenBalance(t, receiver, solana.WrappedSol, solana.TokenProgramID); got != quote.AmountOut {
				t.Errorf("the receiver has %d wrapped lamports, want %d", got, quote.AmountOut)
			}
		} else if got := solBalance(t, trader.PublicKey()) - before; got != quote.AmountOut+rent {
			t.Errorf("the trader received %d lamports, want %d and the rent of %d", got, quote.AmountOut, rent)
		}
	}
}

// A swap in a stretch without liquidity moves the price for free.
func TestSyncPoolPrice(t *testing.T) {
	t.Parallel()
	owner := newWallet(t)
	pool := createSOLPool(t, owner)
	for _, tickID := range []int32{5_000, -12_340, 7} {
		run(t, owner)(client.SyncPoolPrice(t.Context(), dlmmpro.SyncPoolPriceParams{
			Pool: fetchPool(t, pool.Address), User: owner.PublicKey(), TickID: tickID,
		}))
		if got := fetchPool(t, pool.Address).Data.TickCurrentId; got != tickID && got != tickID-1 {
			t.Errorf("the pool is at tick %d, want %d", got, tickID)
		}
	}
}

// createSOLPool creates a pool at tick 0 whose token Y is SOL.
func createSOLPool(t *testing.T, owner solana.PrivateKey) dlmmpro.Pool {
	t.Helper()
	pool, instructions, err := client.CreateLaunchPool(t.Context(), dlmmpro.CreateLaunchPoolParams{
		NewPoolParams: dlmmpro.NewPoolParams{
			TokenXMint: createMint(t, owner, solana.NewWallet().PrivateKey, mintExtension{}),
			TokenYMint: solana.WrappedSol,
			Creator:    owner.PublicKey(),
			SqrtPrice:  oneToOne,
		},
		PoolSettings: poolSettings(t),
	})
	run(t, owner)(instructions, err)
	return fetchPool(t, pool.Address)
}

func fetchSwapState(t *testing.T, pool solana.PublicKey, swapForY bool) dlmmpro.SwapState {
	t.Helper()
	state, err := client.FetchSwapState(t.Context(), dlmmpro.SwapStateParams{Pool: pool, SwapForY: swapForY})
	if err != nil {
		t.Fatal(err)
	}
	return state
}

func programOf(pool dlmmpro.Pool, mint solana.PublicKey) solana.PublicKey {
	if mint == pool.Data.TokenYMint {
		return tokenProgram(pool.Data.TokenYFlag)
	}
	return tokenProgram(pool.Data.TokenXFlag)
}

func tokenProgram(flag uint8) solana.PublicKey {
	if flag == 0 {
		return solana.TokenProgramID
	}
	return solana.Token2022ProgramID
}

// createTokenAccount creates the associated token account of owner.
func createTokenAccount(t *testing.T, payer solana.PrivateKey, owner, mint, program solana.PublicKey) solana.PublicKey {
	t.Helper()
	address, _, err := solana.FindAssociatedTokenAddressWithProgram(owner, mint, program)
	if err != nil {
		t.Fatal(err)
	}
	send(t, payer, []solana.Instruction{
		associatedtokenaccount.NewCreateIdempotentInstructionWithTokenProgram(payer.PublicKey(), owner, mint, program).Build(),
	})
	return address
}
