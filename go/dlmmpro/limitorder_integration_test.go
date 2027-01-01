//go:build integration

package dlmmpro_test

import (
	"errors"
	"fmt"
	"testing"

	"github.com/gagliardetto/solana-go"
	"github.com/gagliardetto/solana-go/programs/token"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

func openLimitOrder(t *testing.T, owner solana.PrivateKey, pool dlmmpro.Pool, isAsk bool, ticks []dlmmpro.OrderTick) dlmmpro.LimitOrder {
	t.Helper()
	nft := solana.NewWallet().PrivateKey
	address, instructions, err := client.OpenLimitOrder(t.Context(), dlmmpro.OpenLimitOrderParams{
		Pool: pool, Owner: owner.PublicKey(), NFTMint: nft.PublicKey(), IsAsk: isAsk, Ticks: ticks, MaxAmount: startingTokens / 2,
	})
	run(t, owner, nft)(instructions, err)
	return fetchLimitOrder(t, address)
}

// A filled order pays out the other token and a share of the fees, and what was
// not filled comes back.
func TestLimitOrder(t *testing.T) {
	t.Parallel()
	for pairName, pair := range tokenPairs {
		for _, isAsk := range []bool{true, false} {
			t.Run(fmt.Sprintf("%s, ask %t", pairName, isAsk), func(t *testing.T) {
				t.Parallel()
				ctx := t.Context()
				owner, trader, referral := newWallet(t), newWallet(t), newWallet(t)
				pool := createPool(t, trader, pair, poolSettings(t))
				fees := fetchTransferFees(t, pool)
				sold, soldFee, side := pool.Data.TokenYMint, fees.TokenY, int32(-1)
				if isAsk {
					sold, soldFee, side = pool.Data.TokenXMint, fees.TokenX, 1
				}
				program := programOf(pool, sold)
				account := createTokenAccount(t, owner, owner.PublicKey(), sold, program)
				send(t, trader, []solana.Instruction{withTokenProgram(t, token.NewMintToInstruction(50_000_000_000, sold, account, trader.PublicKey(), nil).Build(), program)})

				ticks := []dlmmpro.OrderTick{{TickID: 300 * side, Amount: 4_000_000_000}, {TickID: 20 * side, Amount: 1_000_000_000}, {TickID: 2_000 * side, Amount: 5_000_000_000}}
				nft := solana.NewWallet().PrivateKey
				cost := includeFee(t, soldFee, 10_000_000_000)
				before := accountBalance(t, account)
				address, instructions, err := client.OpenLimitOrder(ctx, dlmmpro.OpenLimitOrderParams{
					Pool: pool, Owner: owner.PublicKey(), NFTMint: nft.PublicKey(), IsAsk: isAsk, Ticks: ticks, MaxAmount: cost, Referral: referral.PublicKey(),
				})
				run(t, owner, nft)(instructions, err)
				if paid := before - accountBalance(t, account); paid != cost {
					t.Errorf("the order took %d, want %d", paid, cost)
				}
				order := fetchLimitOrder(t, address)
				if len(order.Ticks) != 3 || order.Data.Referral != referral.PublicKey() {
					t.Fatalf("limit order %+v", order)
				}

				// The swap fills the first tick and half of the second.
				limit := 301 * side
				state, err := client.FetchSwapState(ctx, dlmmpro.SwapStateParams{Pool: pool.Address, SwapForY: !isAsk})
				if err != nil {
					t.Fatal(err)
				}
				quote, err := dlmmpro.QuotePartialFill(dlmmpro.PartialFillQuoteParams{QuoteParams: dlmmpro.QuoteParams{State: state, AmountIn: 3_000_000_000}, TickIDLimit: &limit})
				if err != nil {
					t.Fatal(err)
				}
				run(t, trader)(client.SwapPartialFill(ctx, dlmmpro.SwapPartialFillParams{
					SwapParams: dlmmpro.SwapParams{State: state, User: trader.PublicKey(), AmountIn: 3_000_000_000}, TickIDLimit: &limit,
				}))

				referralAccount := createTokenAccount(t, referral, referral.PublicKey(), order.FeeMint(), programOf(pool, order.FeeMint()))
				var earned uint64
				for _, tickID := range []int32{20 * side, 300 * side} {
					had, referralHad := balanceOf(t, owner.PublicKey(), pool), accountBalance(t, referralAccount)
					signature := run(t, owner)(client.CancelLimitOrder(ctx, dlmmpro.CancelLimitOrderParams{
						LimitOrder: fetchLimitOrder(t, address), Owner: owner.PublicKey(), TickIDs: []int32{tickID}, ReferralTokenAccount: referralAccount,
					}))
					event := readEvent[dlmmproidl.EvtCancelLimitOrder](t, signature, dlmmproidl.EvtCancelLimitOrderDiscriminator)
					want := received(t, fees, poolBalance{event.OwnerAmountX, event.OwnerAmountY})
					if got := balanceOf(t, owner.PublicKey(), pool).minus(had); got != want || got.x == 0 || got.y == 0 {
						t.Errorf("the cancel at %d paid %+v, want %+v", tickID, got, want)
					}
					if accountBalance(t, referralAccount) == referralHad || event.ReferralFeesOnTokenX != (order.FeeMint() == pool.Data.TokenXMint) {
						t.Errorf("the referral got %d in all, in token X %t", accountBalance(t, referralAccount), event.ReferralFeesOnTokenX)
					}
					earned += event.OwnerFeeX + event.OwnerFeeY + event.ReferralFee
				}
				// Rounding keeps a unit per tick in the pool.
				if earned > quote.LimitOrderFee || earned+2 < quote.LimitOrderFee {
					t.Errorf("the order earned %d, quoted %d", earned, quote.LimitOrderFee)
				}

				order = fetchLimitOrder(t, address)
				canceled := 0
				for _, tick := range order.Ticks {
					if tick.IsCanceled() {
						canceled++
					}
				}
				if canceled != 2 {
					t.Errorf("%d ticks are canceled: %+v", canceled, order.Ticks)
				}
				run(t, owner)(client.CancelLimitOrder(ctx, dlmmpro.CancelLimitOrderParams{LimitOrder: order, Owner: owner.PublicKey()}))
				run(t, owner)(client.CloseLimitOrder(dlmmpro.CloseLimitOrderParams{LimitOrder: fetchLimitOrder(t, address), Owner: owner.PublicKey()}))
				if _, err := client.FetchLimitOrder(ctx, address); !errors.Is(err, dlmmpro.ErrAccountNotFound) {
					t.Errorf("fetching a closed limit order: %v", err)
				}
			})
		}
	}
}

func TestRelativeLimitOrder(t *testing.T) {
	t.Parallel()
	owner := newWallet(t)
	pool := createPool(t, owner, tokenPairs["SPL tokens"], poolSettings(t))
	// The price moves after the order was built, but stays in its band.
	band, err := dlmmpro.RelativeBand(pool.Data.TickCurrentId, pool.Data.TickSpacing, 1_300)
	if err != nil {
		t.Fatal(err)
	}
	shape, err := dlmmpro.BuildShape(dlmmpro.ShapeParams{
		Strategy: dlmmpro.StrategyBidAsk, MinTickID: -50, MaxTickID: 50, TickSpacing: pool.Data.TickSpacing, CurrentTickID: pool.Data.TickCurrentId,
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, isAsk := range []bool{true, false} {
		ticks, err := shape.OrderTicks(dlmmpro.ShapeOrderParams{IsAsk: isAsk, TotalAmount: 1_000_000_000, Relative: true})
		if err != nil {
			t.Fatal(err)
		}
		nft := solana.NewWallet().PrivateKey
		address, instructions, err := client.OpenLimitOrder(t.Context(), dlmmpro.OpenLimitOrderParams{
			Pool: pool, Owner: owner.PublicKey(), NFTMint: nft.PublicKey(), IsAsk: isAsk, Ticks: ticks, Band: &band, MaxAmount: 1_000_000_000,
		})
		if err != nil {
			t.Fatal(err)
		}
		const moved = 1_285
		run(t, owner)(client.SyncPoolPrice(t.Context(), dlmmpro.SyncPoolPriceParams{Pool: fetchPool(t, pool.Address), User: owner.PublicKey(), TickID: moved}))
		current := fetchPool(t, pool.Address).Data.TickCurrentId
		send(t, owner, instructions, nft)
		for i, tick := range fetchLimitOrder(t, address).Ticks {
			if want := dlmmpro.AlignTick(current, 10) + ticks[i].TickID*10; tick.TickID != want || tick.Amount != ticks[i].Amount {
				t.Errorf("tick %d is %+v, want %d at %d", i, tick, ticks[i].Amount, want)
			}
		}
	}
}

func TestLimitOrderDelegate(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	owner, delegate := newWallet(t), newWallet(t)
	pool := createSOLPool(t, owner)
	order := openLimitOrder(t, owner, pool, false, []dlmmpro.OrderTick{{TickID: -10, Amount: solana.LAMPORTS_PER_SOL}})
	run(t, owner)(client.UpdateLimitOrderDelegate(dlmmpro.UpdateLimitOrderDelegateParams{
		LimitOrder: order, Owner: owner.PublicKey(), Delegate: delegate.PublicKey(), Permission: dlmmpro.LimitOrderPermissionCancel,
	}))
	for name, fetch := range map[string]func() ([]dlmmpro.LimitOrder, error){
		"pool":  func() ([]dlmmpro.LimitOrder, error) { return client.FetchLimitOrdersByPool(ctx, pool.Address) },
		"owner": func() ([]dlmmpro.LimitOrder, error) { return client.FetchLimitOrdersByOwner(ctx, owner.PublicKey()) },
		"delegate": func() ([]dlmmpro.LimitOrder, error) {
			return client.FetchLimitOrdersByDelegate(ctx, delegate.PublicKey())
		},
	} {
		if orders, err := fetch(); err != nil || len(orders) != 1 || orders[0].Address != order.Address {
			t.Errorf("limit orders by %s = %+v, %v", name, orders, err)
		}
	}
	// A delegate cannot unwrap the owner's SOL.
	run(t, delegate)(client.CancelLimitOrder(ctx, dlmmpro.CancelLimitOrderParams{LimitOrder: order, Owner: owner.PublicKey(), Delegate: delegate.PublicKey()}))
	if got := tokenBalance(t, owner.PublicKey(), solana.WrappedSol, solana.TokenProgramID); got != solana.LAMPORTS_PER_SOL {
		t.Errorf("the owner has %d wrapped lamports", got)
	}
}
