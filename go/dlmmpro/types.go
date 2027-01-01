package dlmmpro

import (
	"math/big"

	bin "github.com/gagliardetto/binary"
	"github.com/gagliardetto/solana-go"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// Pool is a pool and the address it was read from.
type Pool struct {
	Address solana.PublicKey
	Data    dlmmproidl.Pool
	// Rewards has NumRewards entries for a pool with
	// [PoolExtensionLiquidityMining], and none for another. The mint of a reward
	// that is not set up is zero.
	Rewards []PoolReward
	// Activation is nil for a pool without [PoolExtensionActivationAccess].
	Activation *PoolActivation
}

// Has tells if the pool has an extension.
func (p Pool) Has(extension PoolExtension) bool {
	return PoolExtension(p.Data.Extensions)&extension != 0
}

// PoolReward is a reward that a pool pays to its positions.
type PoolReward struct {
	Mint, Vault solana.PublicKey
	// Authority can set the emission.
	Authority solana.PublicKey
	// EmissionPerSecond is Q64.64.
	EmissionPerSecond                         bin.Uint128
	OpenTime, EndTime                         uint64
	LastUpdateTime                            uint64
	CumulativeSecondsWithEmptyLiquidityReward uint64
	RewardGrowthGlobal                        bin.Uint128
	// TokenFlag is 0 for an SPL Token mint and 1 for a Token-2022 mint.
	TokenFlag uint8
	Padding   [15]uint8
}

// TickRange is a price range from the tick LowerID up to the tick UpperID.
type TickRange struct{ LowerID, UpperID int32 }

// WeightedRange is a range and its weight in a deposit. A range gets its weight
// times the multiplier of the deposit in liquidity.
type WeightedRange struct {
	TickRange
	Weight uint8
}

// Position is a position, its pool, and the address it was read from.
type Position struct {
	Address solana.PublicKey
	Pool    Pool
	Data    dlmmproidl.PositionArray
	// Ranges are numbered by their index. Removing a range moves the ones after
	// it down.
	Ranges []PositionRange
}

// PositionRange is the liquidity of a position in one range.
type PositionRange struct {
	UnlockedLiquidity        bin.Uint128
	PermanentLockedLiquidity bin.Uint128
	VestingLiquidity         bin.Uint128
	ReleasedVestingLiquidity bin.Uint128
	FeeGrowthCheckpointX     bin.Uint128
	FeeGrowthCheckpointY     bin.Uint128
	// PendingFeeX and PendingFeeY were earned up to the last refresh. See
	// [Client.FetchClaimableFees] for all of them.
	PendingFeeX, PendingFeeY uint64
	TickRange
	Padding [8]uint8
	// Rewards are zero in a pool without [PoolExtensionLiquidityMining].
	Rewards [NumRewards]PositionReward
}

// Liquidity returns a range's liquidity: unlocked, vesting and permanently
// locked.
func (r PositionRange) Liquidity() *big.Int {
	total := r.UnlockedLiquidity.BigInt()
	total.Add(total, r.VestingLiquidity.BigInt())
	return total.Add(total, r.PermanentLockedLiquidity.BigInt())
}

// PositionReward is what a range earned of one reward.
type PositionReward struct {
	GrowthInsideCheckpoint bin.Uint128
	PendingAmount          uint64
	Padding                [8]uint8
}

// LimitOrder is a limit order, its pool, and the address it was read from.
type LimitOrder struct {
	Address solana.PublicKey
	Pool    Pool
	Data    dlmmproidl.LimitOrder
	Ticks   []LimitOrderTick
}

// LimitOrderTick is the part of a limit order at one tick.
type LimitOrderTick struct {
	Amount uint64
	Age    uint64
	TickID int32
	// IsAsk is false after the order was canceled at the tick.
	IsAsk   bool
	Padding [3]uint8
}

// IsCanceled tells if the order was canceled at the tick.
func (t LimitOrderTick) IsCanceled() bool { return t.Amount == 0 && t.Age == 0 }

// OrderTick is a tick of a new limit order and the amount to sell there. In an
// order that is relative to the current tick, TickID is the distance to it in
// tick spacings.
type OrderTick struct {
	TickID int32
	Amount uint64
}

// TickBand is where the current tick, aligned down to the tick spacing, has to
// be for a relative limit order to open.
type TickBand struct{ MinID, MaxID int32 }

// TickArray is a tick array and the address it was read from.
type TickArray struct {
	Address solana.PublicKey
	Data    dlmmproidl.TickArray
	// Ticks are in ascending order.
	Ticks []Tick
}

// Tick is a tick that liquidity or limit orders can start from.
type Tick struct {
	SqrtPrice         bin.Uint128
	LiquidityNet      bin.Int128
	LiquidityGross    bin.Uint128
	FeeGrowthOutsideX bin.Uint128
	FeeGrowthOutsideY bin.Uint128
	RefCount          uint64
	ID                int32
	Padding           [3]uint8
	// LimitOrderIsAsk is the side of the tick's limit orders.
	LimitOrderIsAsk               bool
	OpenOrderAmount               uint64
	TotalProcessingOrderAmount    uint64
	ProcessedOrderRemainingAmount uint64
	OrderAge                      uint64
	FulfilledOrderAmountX         uint64
	FulfilledOrderAmountY         uint64
	LimitOrderFeeAskSide          uint64
	LimitOrderFeeBidSide          uint64
	// RewardGrowthOutside is zero in a pool without
	// [PoolExtensionLiquidityMining].
	RewardGrowthOutside [NumRewards]bin.Uint128
}

// Oracle is a pool's oracle and the address it was read from.
type Oracle struct {
	Address solana.PublicKey
	Data    dlmmproidl.Oracle
	// Observations are a ring, of which Data.Idx is the latest. One without a
	// timestamp was not written yet.
	Observations []Observation
}

// Observation is a sum of the pool's tick over time. The average tick between
// two observations is the difference of their sums over that of their
// timestamps.
type Observation struct {
	LastUpdatedTimestamp uint64
	TickCumulative       int64
}

// StaticConfig is a config that fixes the parameters of its pools, and the
// address it was read from.
type StaticConfig struct {
	Address solana.PublicKey
	Data    dlmmproidl.StaticConfig
}

// DynamicConfig is a config whose pools choose their parameters, and the address
// it was read from.
type DynamicConfig struct {
	Address solana.PublicKey
	Data    dlmmproidl.DynamicConfig
}

// PoolType is how a pool was created.
type PoolType uint8

const (
	PoolTypeStatic PoolType = iota
	PoolTypeDynamic
	PoolTypeLaunchPool
)

// PoolExtension is a set of a pool's extensions. Combine extensions with |.
type PoolExtension uint8

const (
	// PoolExtensionLiquidityMining lets the pool pay rewards.
	PoolExtensionLiquidityMining PoolExtension = 1 << iota
	// PoolExtensionActivationAccess restricts swaps and liquidity until the pool
	// is activated.
	PoolExtensionActivationAccess
)

// PoolStatus is a set of what is disabled in a pool.
type PoolStatus uint16

const (
	PoolStatusSwapDisabled PoolStatus = 1 << iota
	PoolStatusAddLiquidityDisabled
)

// ActivationType is the unit of a pool's activation point and fee schedule.
type ActivationType uint8

const (
	ActivationTypeSlot ActivationType = iota
	ActivationTypeTimestamp
)

// ActivationMode is a condition of a pool's activation.
type ActivationMode uint8

const (
	ActivationModeOpen ActivationMode = iota
	// ActivationModeBondingCurve keeps liquidity to the whitelist until the price
	// reaches a target.
	ActivationModeBondingCurve
	// ActivationModeTimeBased opens swaps, deposits and withdrawals at a point
	// each.
	ActivationModeTimeBased
)

// CollectFeeMode is the token that a pool collects its fees in.
type CollectFeeMode uint8

const (
	// CollectFeeModeOutputToken collects in the token that leaves the pool.
	CollectFeeModeOutputToken CollectFeeMode = iota
	CollectFeeModeOnlyY
)

// BaseFeeMode is how a pool's base fee moves.
type BaseFeeMode uint8

const (
	BaseFeeModeFixed BaseFeeMode = iota
	// BaseFeeModeTimeSchedulerLinear lowers the fee by a fixed step per period
	// after activation.
	BaseFeeModeTimeSchedulerLinear
	// BaseFeeModeTimeSchedulerExponential lowers the fee by a fixed share per
	// period after activation.
	BaseFeeModeTimeSchedulerExponential
	// BaseFeeModeMarketCapSchedulerLinear lowers the fee by a fixed step each
	// time the sqrt price rises by a fixed share of the initial one.
	BaseFeeModeMarketCapSchedulerLinear
	// BaseFeeModeMarketCapSchedulerExponential lowers the fee by a fixed share
	// each time the sqrt price rises by a fixed share of the initial one.
	BaseFeeModeMarketCapSchedulerExponential
)

// ActionGroup is a group of instructions that the circuit breaker can disable.
type ActionGroup uint8

const (
	ActionGroupSwap ActionGroup = iota
	// ActionGroupAddLiquidity also covers opening and expanding a position.
	ActionGroupAddLiquidity
	ActionGroupRemoveLiquidity
	ActionGroupOpenLimitOrder
	// ActionGroupCloseLimitOrder also covers canceling a limit order.
	ActionGroupCloseLimitOrder
	ActionGroupClaimFee
	ActionGroupClaimReward
	// ActionGroupPositionManagement covers closing and locking a position,
	// removing its ranges, and the delegates of positions and limit orders.
	ActionGroupPositionManagement
	ActionGroupRewardManagement
	ActionGroupCreatePool
	// ActionGroupMaintenance covers tick arrays, the bitmap extension, the oracle
	// length and the refresh of a position.
	ActionGroupMaintenance
)

// IsActionEnabled tells if the circuit breaker lets a group of instructions
// through.
func IsActionEnabled(breaker dlmmproidl.CircuitBreaker, action ActionGroup) bool {
	return breaker.DisabledActions>>action&1 == 0
}
