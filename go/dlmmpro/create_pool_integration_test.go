//go:build integration

package dlmmpro_test

import (
	"bytes"
	"math/big"
	"reflect"
	"slices"
	"testing"

	"github.com/gagliardetto/solana-go"
	token2022 "github.com/gagliardetto/solana-go/programs/token-2022"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// oneToOne is the sqrt price of tick 0.
var oneToOne = new(big.Int).Lsh(big.NewInt(1), 64)

// tokenPairs are the kinds of token X and token Y that pools are tested with.
var tokenPairs = map[string][2]mintExtension{
	"SPL tokens": {},
	"transfer fees": {
		{fee: &token2022.TransferFee{TransferFeeBasisPoints: 250, MaximumFee: 40_000_000}},
		{fee: &token2022.TransferFee{TransferFeeBasisPoints: 100, MaximumFee: 1_000_000_000_000}},
	},
	"transfer hooks": {{hasHook: true}, {hasHook: true}},
}

func fixedFee(t *testing.T, feeBps uint16) dlmmpro.BaseFee {
	t.Helper()
	fee, err := dlmmpro.FixedBaseFee(feeBps)
	if err != nil {
		t.Fatal(err)
	}
	return fee
}

func poolSettings(t *testing.T) dlmmpro.PoolSettings {
	t.Helper()
	return dlmmpro.PoolSettings{
		BaseFee:        fixedFee(t, 100),
		TickSpacing:    10,
		ActivationType: dlmmpro.ActivationTypeTimestamp,
	}
}

// createPool creates a launch pool for two new tokens that owner has.
func createPool(t *testing.T, owner solana.PrivateKey, pair [2]mintExtension, settings dlmmpro.PoolSettings) dlmmpro.Pool {
	t.Helper()
	pool, instructions, err := client.CreateLaunchPool(t.Context(), dlmmpro.CreateLaunchPoolParams{
		NewPoolParams: dlmmpro.NewPoolParams{
			TokenXMint: createMint(t, owner, badgedMint(t), pair[0]),
			TokenYMint: createMint(t, owner, badgedMint(t), pair[1]),
			Creator:    owner.PublicKey(),
			SqrtPrice:  oneToOne,
		},
		PoolSettings: settings,
	})
	run(t, owner)(instructions, err)
	return checkPool(t, pool)
}

// checkPool compares a pool that a builder returned with the one on chain, and
// returns the latter.
func checkPool(t *testing.T, want dlmmpro.Pool) dlmmpro.Pool {
	t.Helper()
	got := fetchPool(t, want.Address)
	// Without a point of its own, a pool activates when its transaction runs.
	if late := got.Data.ActivationPoint - want.Data.ActivationPoint; late <= 60 {
		want.Data.ActivationPoint = got.Data.ActivationPoint
	}
	if !reflect.DeepEqual(got.Activation, want.Activation) || len(got.Rewards) != len(want.Rewards) {
		t.Errorf("activation %+v and %d rewards, want %+v and %d", got.Activation, len(got.Rewards), want.Activation, len(want.Rewards))
	}
	if gotData, wantData := encodeAccount(&got.Data), encodeAccount(&want.Data); !bytes.Equal(gotData, wantData) {
		t.Errorf("pool:\n%+v, want\n%+v", got.Data, want.Data)
	}
	return got
}

func TestCreatePoolWithStaticConfig(t *testing.T) {
	t.Parallel()
	for name, config := range map[string]dlmmpro.StaticConfig{"public": publicConfig, "with an authority and rewards": rewardConfig} {
		for pairName, pair := range tokenPairs {
			t.Run(name+", "+pairName, func(t *testing.T) {
				t.Parallel()
				creator := newWallet(t)
				pool, instructions, err := client.CreatePool(t.Context(), dlmmpro.CreatePoolParams{
					NewPoolParams: dlmmpro.NewPoolParams{
						TokenXMint: createMint(t, creator, badgedMint(t), pair[0]),
						TokenYMint: createMint(t, creator, badgedMint(t), pair[1]),
						Creator:    creator.PublicKey(),
						SqrtPrice:  oneToOne,
					},
					Config: config,
				})
				var signers []solana.PrivateKey
				if !config.Data.PoolCreatorAuthority.IsZero() {
					signers = append(signers, configAuthority)
				}
				run(t, creator, signers...)(instructions, err)
				checkPool(t, pool)
			})
		}
	}
}

// poolVariants change the settings of a pool.
func poolVariants(t *testing.T) map[string]func(*dlmmpro.PoolSettings) {
	t.Helper()
	now := chainTime(t)
	whitelist := solana.NewWallet().PublicKey()
	return map[string]func(*dlmmpro.PoolSettings){
		"defaults": func(*dlmmpro.PoolSettings) {},
		"time scheduler, fees in token Y": func(s *dlmmpro.PoolSettings) {
			s.BaseFee = must[dlmmpro.BaseFee](t)(dlmmpro.TimeSchedulerBaseFee(dlmmpro.TimeSchedulerParams{
				Mode:           dlmmpro.BaseFeeModeTimeSchedulerExponential,
				StartingFeeBps: 5_000, EndingFeeBps: 100, NumberOfPeriod: 100, TotalDuration: 36_000,
			}))
			s.CollectFeeMode = dlmmpro.CollectFeeModeOnlyY
		},
		"market cap scheduler, dynamic fee, rewards": func(s *dlmmpro.PoolSettings) {
			s.BaseFee = must[dlmmpro.BaseFee](t)(dlmmpro.MarketCapSchedulerBaseFee(dlmmpro.MarketCapSchedulerParams{
				Mode:           dlmmpro.BaseFeeModeMarketCapSchedulerLinear,
				StartingFeeBps: 500, EndingFeeBps: 50, NumberOfPeriod: 50, PriceMultiple: 4, SchedulerExpirationDuration: 86_400,
			}))
			s.DynamicFee = must[*dlmmproidl.DynamicFeeParameters](t)(dlmmpro.NewDynamicFee(dlmmpro.DynamicFeeParams{BaseFeeBps: 500, MinDeltaTickForSignificantSwap: 10}))
			s.HasRewards = true
		},
		"by slot": func(s *dlmmpro.PoolSettings) { s.ActivationType = dlmmpro.ActivationTypeSlot },
		"bonding curve, then time based": func(s *dlmmpro.PoolSettings) {
			s.Activation = &dlmmpro.PoolActivation{
				WhitelistedSwap:         whitelist,
				WhitelistedAddLiquidity: whitelist,
				Activations: [2]dlmmpro.Activation{
					{Mode: dlmmpro.ActivationModeBondingCurve, TargetIncreaseBps: 20_000},
					{Mode: dlmmpro.ActivationModeTimeBased, SwapPoint: now + 7_200, AddLiquidityPoint: now + 7_300, RemoveLiquidityPoint: now + 7_400},
				},
			}
		},
	}
}

func TestCreatePoolWithSettings(t *testing.T) {
	t.Parallel()
	for name, change := range poolVariants(t) {
		for pairName, pair := range tokenPairs {
			t.Run(name+", "+pairName, func(t *testing.T) {
				t.Parallel()
				creator := newWallet(t)
				settings := poolSettings(t)
				change(&settings)
				pool := createPool(t, creator, pair, settings)

				custom, instructions, err := client.CreateCustomPool(t.Context(), dlmmpro.CreateCustomPoolParams{
					NewPoolParams: dlmmpro.NewPoolParams{
						TokenXMint: pool.Data.TokenXMint,
						TokenYMint: pool.Data.TokenYMint,
						Creator:    creator.PublicKey(),
						SqrtPrice:  oneToOne,
					},
					PoolSettings: settings,
					Config:       partnerConfig,
				})
				run(t, creator, configAuthority)(instructions, err)
				if checkPool(t, custom).Data.PoolPartner.Partner != configAuthority.PublicKey() {
					t.Error("the config authority is not the partner")
				}
			})
		}
	}
}

// A pool at a price that the bitmap in the pool does not cover gets the bitmap
// extension. The first deposit is in the same transaction.
func TestCreateOuterPoolWithPosition(t *testing.T) {
	t.Parallel()
	owner := newWallet(t)
	const tickID = 400_000
	sqrtPrice, err := dlmmpro.SqrtPriceAtTick(tickID)
	if err != nil {
		t.Fatal(err)
	}
	settings := poolSettings(t)
	settings.TickSpacing = 1
	pool, create, err := client.CreateLaunchPool(t.Context(), dlmmpro.CreateLaunchPoolParams{
		NewPoolParams: dlmmpro.NewPoolParams{
			TokenXMint: createMint(t, owner, badgedMint(t), mintExtension{}),
			TokenYMint: solana.WrappedSol,
			Creator:    owner.PublicKey(),
			SqrtPrice:  sqrtPrice,
		},
		PoolSettings: settings,
	})
	if err != nil {
		t.Fatal(err)
	}
	nft := solana.NewWallet().PrivateKey
	position, open, err := client.OpenPosition(dlmmpro.OpenPositionParams{
		Pool: pool, Owner: owner.PublicKey(), NFTMint: nft.PublicKey(),
		Ranges: []dlmmpro.TickRange{{LowerID: tickID - 100, UpperID: tickID + 100}},
	})
	if err != nil {
		t.Fatal(err)
	}
	add, err := client.AddLiquidityFromAmounts(t.Context(), dlmmpro.AddLiquidityFromAmountsParams{
		PositionParams: dlmmpro.PositionParams{Position: position, Owner: owner.PublicKey()},
		AmountX:        1_000, AmountY: solana.LAMPORTS_PER_SOL,
	})
	if err != nil {
		t.Fatal(err)
	}
	send(t, owner, slices.Concat(create, open, add), nft)

	got := fetchPool(t, pool.Address)
	if got.Data.Liquidity.BigInt().Sign() == 0 || got.Data.IsBitmapExtensionInitialized != 1 {
		t.Errorf("liquidity %s, bitmap extension %d", got.Data.Liquidity, got.Data.IsBitmapExtensionInitialized)
	}
	extension, err := client.FetchBitmapExtension(t.Context(), pool.Address)
	if err != nil {
		t.Fatal(err)
	}
	indexes, err := dlmmpro.TickArraysForSwap(got, extension, true, nil, 3)
	if err != nil || len(indexes) == 0 {
		t.Errorf("tick arrays %v, %v", indexes, err)
	}
}

func TestFetchConfigs(t *testing.T) {
	t.Parallel()
	static, err := client.FetchAllStaticConfigs(t.Context())
	if err != nil || len(static) != 2 {
		t.Errorf("%d static configs, %v", len(static), err)
	}
	dynamic, err := client.FetchAllDynamicConfigs(t.Context())
	if err != nil || len(dynamic) != 1 || dynamic[0].Data.PartnerFeeBps != partnerConfig.Data.PartnerFeeBps {
		t.Errorf("dynamic configs %+v, %v", dynamic, err)
	}
	breaker, err := client.FetchCircuitBreaker(t.Context())
	if err != nil || !dlmmpro.IsActionEnabled(breaker, dlmmpro.ActionGroupSwap) {
		t.Errorf("circuit breaker %+v, %v", breaker, err)
	}
}

func chainTime(t *testing.T) uint64 {
	t.Helper()
	clock, err := client.FetchClock(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	return uint64(clock.UnixTimestamp)
}
