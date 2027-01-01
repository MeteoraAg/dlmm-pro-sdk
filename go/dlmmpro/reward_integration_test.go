//go:build integration

package dlmmpro_test

import (
	"math/big"
	"testing"
	"time"

	"github.com/gagliardetto/solana-go"
	token2022 "github.com/gagliardetto/solana-go/programs/token-2022"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

const day = 86_400

// perSecond returns an emission as Q64.64.
func perSecond(amount int64) *big.Int { return new(big.Int).Lsh(big.NewInt(amount), 64) }

func TestReward(t *testing.T) {
	t.Parallel()
	for pairName, pair := range tokenPairs {
		t.Run(pairName, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			creator, funder := newWallet(t), newWallet(t)
			settings := poolSettings(t)
			settings.HasRewards = true
			pool := createPool(t, creator, tokenPairs["SPL tokens"], settings)
			mint := createMint(t, funder, badgedMint(t), pair[0])
			withReward, instructions, err := client.InitializeReward(ctx, dlmmpro.InitializeRewardParams{Pool: pool, Creator: creator.PublicKey(), Mint: mint})
			run(t, creator)(instructions, err)
			pool = checkPool(t, withReward)
			if pool.Rewards[0] != withReward.Rewards[0] {
				t.Errorf("reward %+v, want %+v", pool.Rewards[0], withReward.Rewards[0])
			}
			run(t, creator)(client.UpdateRewardAuthority(dlmmpro.UpdateRewardAuthorityParams{Pool: pool, Creator: creator.PublicKey(), NewAuthority: funder.PublicKey()}))

			position := openPosition(t, creator, pool, dlmmpro.TickRange{LowerID: -500, UpperID: 500})
			params := dlmmpro.PositionParams{Position: position, Owner: creator.PublicKey()}
			run(t, creator)(client.AddLiquidity(ctx, dlmmpro.AddLiquidityParams{
				PositionParams: params, Liquidity: []dlmmpro.RangeLiquidity{{Liquidity: big.NewInt(1_000_000_000)}}, MaxAmountX: startingTokens, MaxAmountY: startingTokens,
			}))
			openTime := chainTime(t) + 3
			emission := perSecond(2_000_000)
			amount, err := dlmmpro.RewardAmount(emission, day)
			if err != nil {
				t.Fatal(err)
			}
			var fee token2022.TransferFee
			if pair[0].fee != nil {
				fee = *pair[0].fee
			}
			cost := includeFee(t, fee, amount)
			program := tokenProgram(pool.Rewards[0].TokenFlag)
			before := tokenBalance(t, funder.PublicKey(), mint, program)
			run(t, funder)(client.SetRewardEmission(ctx, dlmmpro.SetRewardEmissionParams{
				Pool: fetchPool(t, pool.Address), Authority: funder.PublicKey(), OpenTime: &openTime, EndTime: openTime + day, EmissionPerSecond: emission, MaxAmount: cost,
			}))
			if paid := before - tokenBalance(t, funder.PublicKey(), mint, program); paid != cost {
				t.Errorf("the reward took %d, want %d", paid, cost)
			}

			for chainTime(t) < openTime+3 {
				time.Sleep(time.Second)
			}
			signature := run(t, creator)(client.ClaimReward(ctx, dlmmpro.ClaimRewardParams{PositionParams: params}))
			_, claimedAt := executedAt(t, signature)
			claimed := tokenBalance(t, creator.PublicKey(), mint, program)
			earned := uint64(claimedAt-int64(openTime)) * 2_000_000
			// The only position earns everything, less what rounding leaves.
			if want := must[uint64](t)(fee.CalculatePostFeeAmount(earned)); claimed > want || claimed+100 < want {
				t.Errorf("claimed %d, want %d", claimed, want)
			}
		})
	}
}

// What a reward emitted while the pool had no liquidity comes back once it is
// over, and then it can be funded again.
func TestWithdrawIneligibleRewards(t *testing.T) {
	t.Parallel()
	pool := fetchPool(t, endedRewardPool)
	authority := rewardAuthority
	fund(t, authority.PublicKey())
	reward := pool.Rewards[dlmmpro.CreatorRewardIndex]
	emitted, err := dlmmpro.RewardAmount(reward.EmissionPerSecond.BigInt(), reward.EndTime-reward.OpenTime)
	if err != nil {
		t.Fatal(err)
	}
	signature := run(t, authority)(client.WithdrawIneligibleRewards(t.Context(), dlmmpro.WithdrawIneligibleRewardsParams{
		Pool: pool, Authority: authority.PublicKey(), MinAmount: emitted,
	}))
	event := readEvent[dlmmproidl.EvtWithdrawIneligibleReward](t, signature, dlmmproidl.EvtWithdrawIneligibleRewardDiscriminator)
	if got := tokenBalance(t, authority.PublicKey(), reward.Mint, solana.TokenProgramID); got != emitted || event.RewardAmount != emitted {
		t.Errorf("got %d back, want %d", got, emitted)
	}
	run(t, authority)(client.SetRewardEmission(t.Context(), dlmmpro.SetRewardEmissionParams{
		Pool: pool, Authority: authority.PublicKey(), EndTime: chainTime(t) + day + 60, EmissionPerSecond: perSecond(1), MaxAmount: emitted,
	}))
	if got := fetchPool(t, pool.Address).Rewards[0]; got.EndTime <= reward.EndTime || got.OpenTime <= reward.EndTime {
		t.Errorf("reward from %d to %d after the one that ended at %d", got.OpenTime, got.EndTime, reward.EndTime)
	}
}
