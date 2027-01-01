package dlmmpro_test

import (
	"errors"
	"math/big"
	"slices"
	"testing"

	"github.com/gagliardetto/solana-go"
	"github.com/gagliardetto/solana-go/sysvar"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

var usdc = solana.MustPublicKeyFromBase58("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v")

// poolMints returns an RPC with the clock and SPL Token mints.
func poolMints(t *testing.T, mints ...solana.PublicKey) *fakeRPC {
	t.Helper()
	fake := &fakeRPC{}
	fake.set(solana.SysVarClockPubkey, solana.SystemProgramID, encode(t, sysvar.Clock{Slot: 50, UnixTimestamp: 70}))
	for _, mint := range mints {
		fake.set(mint, solana.TokenProgramID, splMint())
	}
	return fake
}

func setBadge(t *testing.T, fake *fakeRPC, mint solana.PublicKey) solana.PublicKey {
	t.Helper()
	badge := must[solana.PublicKey](t)(dlmmpro.FindTokenBadgeAddress(mint))
	fake.set(badge, dlmmpro.AccessRegistryProgramID, []byte{1})
	return badge
}

func sqrtPriceAt(t *testing.T, tickID int32) *big.Int {
	t.Helper()
	return must[*big.Int](t)(dlmmpro.SqrtPriceAtTick(tickID))
}

func customPool(t *testing.T) dlmmpro.CreateCustomPoolParams {
	t.Helper()
	return dlmmpro.CreateCustomPoolParams{
		NewPoolParams: dlmmpro.NewPoolParams{TokenXMint: key(11), TokenYMint: key(12), Creator: key(30), SqrtPrice: sqrtPriceAt(t, 0)},
		PoolSettings: dlmmpro.PoolSettings{
			BaseFee:     dlmmpro.BaseFee{Mode: dlmmpro.BaseFeeModeFixed, CliffFeeNumerator: 10_000_000},
			TickSpacing: 1,
		},
		Config: dlmmpro.DynamicConfig{Address: key(50), Data: dlmmproidl.DynamicConfig{PoolCreatorAuthority: key(51), PartnerFeeBps: 25}},
	}
}

func TestCreatePoolRefused(t *testing.T) {
	tests := []struct {
		name   string
		change func(*dlmmpro.CreateCustomPoolParams, *fakeRPC)
		want   error
	}{
		{"one token twice", func(p *dlmmpro.CreateCustomPoolParams, _ *fakeRPC) { p.TokenYMint = p.TokenXMint }, dlmmpro.ErrInvalidParameter},
		{"no creator", func(p *dlmmpro.CreateCustomPoolParams, _ *fakeRPC) { p.Creator = solana.PublicKey{} }, dlmmpro.ErrInvalidParameter},
		{"fees in a token without a badge", func(p *dlmmpro.CreateCustomPoolParams, _ *fakeRPC) { p.CollectFeeMode = dlmmpro.CollectFeeModeOnlyY }, dlmmpro.ErrInvalidParameter},
		{"no price", func(p *dlmmpro.CreateCustomPoolParams, _ *fakeRPC) { p.SqrtPrice = nil }, dlmmpro.ErrInvalidParameter},
		{"no tick spacing", func(p *dlmmpro.CreateCustomPoolParams, _ *fakeRPC) { p.TickSpacing = 0 }, dlmmpro.ErrInvalidParameter},
		{"tick spacing too wide", func(p *dlmmpro.CreateCustomPoolParams, _ *fakeRPC) { p.TickSpacing = dlmmpro.MaxTickSpacing + 1 }, dlmmpro.ErrInvalidParameter},
		{"unknown collect fee mode", func(p *dlmmpro.CreateCustomPoolParams, _ *fakeRPC) { p.CollectFeeMode = 2 }, dlmmpro.ErrInvalidParameter},
		{"unknown activation type", func(p *dlmmpro.CreateCustomPoolParams, _ *fakeRPC) { p.ActivationType = 2 }, dlmmpro.ErrInvalidParameter},
		{"missing mint", func(p *dlmmpro.CreateCustomPoolParams, f *fakeRPC) { delete(f.accounts, p.TokenXMint) }, dlmmpro.ErrAccountNotFound},
		{"mint of another program", func(p *dlmmpro.CreateCustomPoolParams, f *fakeRPC) {
			f.set(p.TokenXMint, solana.SystemProgramID, splMint())
		}, dlmmpro.ErrInvalidParameter},
	}
	for _, test := range tests {
		params := customPool(t)
		fake := poolMints(t, params.TokenXMint, params.TokenYMint)
		test.change(&params, fake)
		if _, _, err := dlmmpro.NewClient(fake).CreateCustomPool(t.Context(), params); !errors.Is(err, test.want) {
			t.Errorf("%s: error %v, want %v", test.name, err, test.want)
		}
	}
}

// All fees can be collected in SOL, USDC, or a token with a badge.
func TestCreatePoolQuoteToken(t *testing.T) {
	for _, test := range []struct {
		name   string
		quote  solana.PublicKey
		badged bool
	}{{"SOL", solana.WrappedSol, false}, {"USDC", usdc, false}, {"badge", key(12), true}} {
		params := customPool(t)
		params.TokenYMint, params.CollectFeeMode = test.quote, dlmmpro.CollectFeeModeOnlyY
		fake := poolMints(t, params.TokenXMint, params.TokenYMint)
		badge := dlmmproidl.ProgramID
		if test.badged {
			badge = setBadge(t, fake, test.quote)
		}
		_, instructions, err := dlmmpro.NewClient(fake).CreateCustomPool(t.Context(), params)
		if err != nil {
			t.Errorf("%s: %v", test.name, err)
			continue
		}
		_, accounts := programCall[*dlmmproidl.InitializePoolWithDynamicConfig](t, instructions)
		// Token badges of X and Y.
		if accounts[9].PublicKey != dlmmproidl.ProgramID || accounts[10].PublicKey != badge {
			t.Errorf("%s: badges %s and %s", test.name, accounts[9].PublicKey, accounts[10].PublicKey)
		}
	}
}

// The initial price of a pool decides if it needs the bitmap extension.
func TestCreatePoolExtensionAndSettings(t *testing.T) {
	for _, test := range []struct {
		tick      int32
		extension bool
	}{{512*128 - 1, false}, {512 * 128, true}, {-512 * 128, false}, {-512*128 - 1, true}} {
		params := customPool(t)
		// One unit over the price of a tick is still in that tick.
		params.SqrtPrice = new(big.Int).Add(sqrtPriceAt(t, test.tick), big.NewInt(1))
		params.HasRewards = true
		params.Activation = &dlmmpro.PoolActivation{Activations: [2]dlmmpro.Activation{{}, {
			Mode: dlmmpro.ActivationModeTimeBased, SwapPoint: 60, AddLiquidityPoint: 60, RemoveLiquidityPoint: 60,
		}}}
		pool, instructions, err := dlmmpro.NewClient(poolMints(t, key(11), key(12))).CreateCustomPool(t.Context(), params)
		if err != nil {
			t.Fatalf("tick %d: %v", test.tick, err)
		}
		create, accounts := programCall[*dlmmproidl.InitializePoolWithDynamicConfig](t, instructions)
		want := dlmmproidl.ProgramID
		if test.extension {
			want = must[solana.PublicKey](t)(dlmmpro.FindBitmapExtensionAddress(pool.Address))
		}
		if accounts[4].PublicKey != want || (pool.Data.IsBitmapExtensionInitialized != 0) != test.extension {
			t.Errorf("tick %d: extension %s", test.tick, accounts[4].PublicKey)
		}
		// The returned pool is as the other builders need it.
		if pool.Data.TickCurrentId != test.tick || pool.Data.ActivationPoint != 60 || pool.Data.PartnerFeeBps != 25 ||
			pool.Data.PoolPartner.Partner != key(51) || len(pool.Rewards) != dlmmpro.NumRewards || pool.Activation != params.Activation {
			t.Errorf("tick %d: pool %+v", test.tick, pool)
		}
		if create.Parameters.Extensions != uint8(dlmmpro.PoolExtensionLiquidityMining|dlmmpro.PoolExtensionActivationAccess) {
			t.Errorf("tick %d: extensions %b", test.tick, create.Parameters.Extensions)
		}
		if !accounts[13].IsSigner {
			t.Errorf("tick %d: the authority of the dynamic config does not sign", test.tick)
		}
	}
}

func TestCreateStaticPool(t *testing.T) {
	for _, authority := range []solana.PublicKey{{}, key(51)} {
		params := customPool(t)
		config := dlmmpro.StaticConfig{Address: key(50), Data: dlmmproidl.StaticConfig{
			TickSpacing: 1, ActivationType: uint8(dlmmpro.ActivationTypeTimestamp), PoolCreatorAuthority: authority,
		}}
		fake := poolMints(t, key(11), key(12))
		// The token program of each side is that of its mint.
		fake.set(key(11), solana.Token2022ProgramID, splMint())
		pool, instructions, err := dlmmpro.NewClient(fake).CreatePool(t.Context(), dlmmpro.CreatePoolParams{NewPoolParams: params.NewPoolParams, Config: config})
		if err != nil {
			t.Fatal(err)
		}
		_, accounts := programCall[*dlmmproidl.InitializePoolWithStaticConfig](t, instructions)
		if accounts[13].IsSigner != !authority.IsZero() {
			t.Errorf("authority %s: signer %t", authority, accounts[13].IsSigner)
		}
		if got := addresses(accounts[14:16]); !slices.Equal(got, []solana.PublicKey{solana.Token2022ProgramID, solana.TokenProgramID}) {
			t.Errorf("token programs %v", got)
		}
		if pool.Data.ActivationPoint != 70 || pool.Data.TokenXFlag != 1 || pool.Data.TokenYFlag != 0 || pool.Rewards != nil {
			t.Errorf("pool %+v", pool)
		}
	}
}

func TestCreateStaticPoolNeedsConfigData(t *testing.T) {
	_, _, err := dlmmpro.NewClient(poolMints(t, key(11), key(12))).CreatePool(t.Context(), dlmmpro.CreatePoolParams{
		NewPoolParams: customPool(t).NewPoolParams, Config: dlmmpro.StaticConfig{Address: key(50)},
	})
	if !errors.Is(err, dlmmpro.ErrInvalidParameter) {
		t.Errorf("error %v", err)
	}
}

// A launch pool asks its payer to hold both tokens, of which one lamport of SOL
// is enough.
func TestCreateLaunchPool(t *testing.T) {
	params := customPool(t)
	params.TokenYMint = solana.WrappedSol
	_, instructions, err := dlmmpro.NewClient(poolMints(t, params.TokenXMint, params.TokenYMint)).CreateLaunchPool(t.Context(), dlmmpro.CreateLaunchPoolParams{
		NewPoolParams: params.NewPoolParams, PoolSettings: params.PoolSettings,
	})
	if err != nil {
		t.Fatal(err)
	}
	_, accounts := programCall[*dlmmproidl.InitializeLaunchPool](t, instructions)
	want := []solana.PublicKey{
		userAccount(t, key(30), key(11), solana.TokenProgramID),
		userAccount(t, key(30), solana.WrappedSol, solana.TokenProgramID),
	}
	if got := addresses(accounts[15:17]); !slices.Equal(got, want) {
		t.Errorf("token accounts %v, want %v", got, want)
	}
	if wraps, closes := solUse(t, instructions); wraps != 1 || !closes {
		t.Errorf("wraps %d, closes %t", wraps, closes)
	}
}
