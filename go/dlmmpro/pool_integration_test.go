//go:build integration

package dlmmpro_test

import (
	"slices"
	"testing"

	"github.com/gagliardetto/solana-go"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
)

func TestPoolAccounts(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	payer := newWallet(t)
	settings := poolSettings(t)
	settings.TickSpacing = 1
	pool := createPool(t, payer, tokenPairs["SPL tokens"], settings)

	run(t, payer)(client.InitializeTickArray(dlmmpro.InitializeTickArrayParams{Pool: pool.Address, Index: -2, Payer: payer.PublicKey()}))
	arrays, err := client.FetchTickArrays(ctx, pool, -2)
	if err != nil || len(arrays) != 1 || arrays[0].Data.TickIndex != -2 || len(arrays[0].Ticks) != 0 {
		t.Errorf("tick arrays %+v, %v", arrays, err)
	}

	// The order that needs the extension is in the same transaction.
	extended, extend, err := client.InitializeBitmapExtension(dlmmpro.InitializeBitmapExtensionParams{Pool: pool, Payer: payer.PublicKey()})
	if err != nil {
		t.Fatal(err)
	}
	nft := solana.NewWallet().PrivateKey
	_, open, err := client.OpenLimitOrder(ctx, dlmmpro.OpenLimitOrderParams{
		Pool: extended, Owner: payer.PublicKey(), NFTMint: nft.PublicKey(), IsAsk: true,
		Ticks: []dlmmpro.OrderTick{{TickID: 400_000, Amount: 1_000_000}}, MaxAmount: 1_000_000,
	})
	if err != nil {
		t.Fatal(err)
	}
	send(t, payer, slices.Concat(extend, open), nft)
	if extension, err := client.FetchBitmapExtension(ctx, pool.Address); err != nil || extension.Pool != pool.Address {
		t.Errorf("bitmap extension %+v, %v", extension, err)
	}

	before, err := client.FetchOracle(ctx, pool.Address)
	if err != nil {
		t.Fatal(err)
	}
	run(t, payer)(client.IncreaseOracleLength(dlmmpro.IncreaseOracleLengthParams{Pool: pool.Address, Payer: payer.PublicKey(), Length: 20}))
	after, err := client.FetchOracle(ctx, pool.Address)
	if err != nil || len(after.Observations) != len(before.Observations)+20 {
		t.Errorf("the oracle has %d observations, had %d, %v", len(after.Observations), len(before.Observations), err)
	}

	for name, fetch := range map[string]func() ([]dlmmpro.Pool, error){
		"token X": func() ([]dlmmpro.Pool, error) { return client.FetchPoolsByTokenX(ctx, pool.Data.TokenXMint) },
		"token Y": func() ([]dlmmpro.Pool, error) { return client.FetchPoolsByTokenY(ctx, pool.Data.TokenYMint) },
	} {
		if pools, err := fetch(); err != nil || len(pools) != 1 || pools[0].Address != pool.Address {
			t.Errorf("pools by %s: %+v, %v", name, pools, err)
		}
	}
	if badge, err := client.FetchTokenBadge(ctx, pool.Data.TokenXMint); err != nil || badge.TokenMint != pool.Data.TokenXMint {
		t.Errorf("token badge %+v, %v", badge, err)
	}
}

func TestPartnerFee(t *testing.T) {
	t.Parallel()
	for pairName, pair := range tokenPairs {
		t.Run(pairName, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			owner := newWallet(t)
			pool, instructions, err := client.CreateCustomPool(ctx, dlmmpro.CreateCustomPoolParams{
				NewPoolParams: dlmmpro.NewPoolParams{
					TokenXMint: createMint(t, owner, badgedMint(t), pair[0]), TokenYMint: createMint(t, owner, badgedMint(t), pair[1]),
					Creator: owner.PublicKey(), SqrtPrice: oneToOne,
				},
				PoolSettings: poolSettings(t),
				Config:       partnerConfig,
			})
			run(t, owner, configAuthority)(instructions, err)
			addLadder(t, owner, pool)
			checkSwap(t, owner, pool.Address, swapStep{swapForY: true, amount: 5_000_000_000})
			checkSwap(t, owner, pool.Address, swapStep{amount: 5_000_000_000, referral: true})

			pool = fetchPool(t, pool.Address)
			fees := fetchTransferFees(t, pool)
			receiver := newWallet(t)
			partial, none := pool.Data.PoolPartner.PendingFeeX/3, uint64(0)
			params := dlmmpro.ClaimPartnerFeeParams{Pool: pool, Partner: configAuthority.PublicKey(), Payer: owner.PublicKey(), Receiver: receiver.PublicKey()}
			some := params
			some.MaxAmountX, some.MaxAmountY = &partial, &none
			run(t, owner, configAuthority)(client.ClaimPartnerFee(ctx, some))
			if got := balanceOf(t, receiver.PublicKey(), pool); partial == 0 || got != received(t, fees, poolBalance{x: partial}) {
				t.Errorf("a claim of %d of token X paid %+v", partial, got)
			}
			had := balanceOf(t, receiver.PublicKey(), pool)
			run(t, owner, configAuthority)(client.ClaimPartnerFee(ctx, params))
			want := received(t, fees, poolBalance{pool.Data.PoolPartner.PendingFeeX - partial, pool.Data.PoolPartner.PendingFeeY})
			if got := balanceOf(t, receiver.PublicKey(), pool).minus(had); got != want || want.y == 0 {
				t.Errorf("the rest paid %+v, want %+v", got, want)
			}
		})
	}
}
