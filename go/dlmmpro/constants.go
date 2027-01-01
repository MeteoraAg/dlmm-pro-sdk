package dlmmpro

import (
	"math/big"

	"github.com/gagliardetto/solana-go"
)

const (
	// BasisPointMax is 100% in basis points.
	BasisPointMax = 10_000
	// FeeDenominator is 100% in the unit of a fee numerator.
	FeeDenominator = 1_000_000_000
	// MinFeeNumerator and MaxFeeNumerator bound the base fee of a pool: 0.01% and
	// 99%. The dynamic fee cannot raise a fee above the maximum.
	MinFeeNumerator = 100_000
	MaxFeeNumerator = 990_000_000

	// MinTickID and MaxTickID bound the price of a pool.
	MinTickID = -443_636
	MaxTickID = 443_636
	// MaxTickSpacing is the largest tick spacing of a pool. The smallest is 1.
	MaxTickSpacing = 256
	// TicksPerArray is how many usable ticks a tick array covers.
	TicksPerArray = 128

	// MaxPositionRanges is how many ranges a position can have.
	MaxPositionRanges = 45
	// MaxLimitOrderTicks is how many ticks a limit order can have.
	MaxLimitOrderTicks = 25
	// MaxOracleLength is how many observations an oracle can have.
	MaxOracleLength = 500
	// MaxLiquidityWeight is the largest weight of a range.
	MaxLiquidityWeight = 255

	// NumRewards is how many rewards a pool can have.
	NumRewards = 2
	// CreatorRewardIndex is the only reward that a pool's creator can set up.
	CreatorRewardIndex = 0
	// MinRewardDuration and MaxRewardDuration bound an emission, in seconds: a
	// day and a year.
	MinRewardDuration = 86_400
	MaxRewardDuration = 31_536_000
	// MaxRewardStartDelay is how many seconds ahead an emission can start.
	MaxRewardStartDelay = 2_592_000

	// MaxActivationDelay is how far ahead the points of a pool's activation can
	// be, in seconds.
	MaxActivationDelay = 2_592_000
	// MaxActivationDelaySlots is MaxActivationDelay for a pool that goes by slot.
	MaxActivationDelaySlots = MaxActivationDelay * 1_000 / millisecondsPerSlot
	// MaxVestingDuration is how long a vesting can last, in seconds.
	MaxVestingDuration = 10 * 365 * 86_400
	// MaxVestingDurationSlots is MaxVestingDuration for a pool that goes by slot.
	MaxVestingDurationSlots = MaxVestingDuration * 1_000 / millisecondsPerSlot

	// ProtocolFeeBps is the protocol's share of the fee on a fill from positions.
	// It is LaunchPoolProtocolFeeBps in a launch pool and
	// LimitOrderProtocolFeeBps on a fill from limit orders.
	ProtocolFeeBps           = 1_000
	LaunchPoolProtocolFeeBps = 2_000
	LimitOrderProtocolFeeBps = 5_000
	// HostFeeBps is a swap referral's share of the protocol fee.
	HostFeeBps = 2_000
	// LimitOrderReferralFeeBps is a limit order referral's share of the fees that
	// the order earned.
	LimitOrderReferralFeeBps = 2_000

	millisecondsPerSlot = 200

	// maxMultipleAccounts is how many accounts an RPC returns in one request.
	maxMultipleAccounts = 100
)

var (
	minSqrtPrice = big.NewInt(4_295_048_016)
	maxSqrtPrice = mustBigInt("79226673515401279992447579055")
)

// MinSqrtPrice returns the sqrt price of [MinTickID], as Q64.64.
func MinSqrtPrice() *big.Int { return new(big.Int).Set(minSqrtPrice) }

// MaxSqrtPrice returns the sqrt price of [MaxTickID], as Q64.64.
func MaxSqrtPrice() *big.Int { return new(big.Int).Set(maxSqrtPrice) }

var (
	// AccessRegistryProgramID is the program that holds the token badges.
	AccessRegistryProgramID = solana.MustPublicKeyFromBase58("regUFehW9oycnaV2auYyfqyYjKG1W1uLNT7rtUeemQr")

	usdcMint = solana.MustPublicKeyFromBase58("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v")
)

func mustBigInt(s string) *big.Int {
	x, ok := new(big.Int).SetString(s, 10)
	if !ok {
		panic("invalid integer " + s)
	}
	return x
}
