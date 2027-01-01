package dlmmpro

import (
	"fmt"
	"math"
	"math/big"
	"sort"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

const (
	dynamicFeeFilterPeriod    = 10
	dynamicFeeDecayPeriod     = 120
	dynamicFeeReductionFactor = 5_000
	defaultMaxPriceChangeBps  = 1_500
	// maxReferenceAge is how long, in seconds, a pool keeps the price that its
	// volatility is measured from. A longer decay period is never reached.
	maxReferenceAge = 3_600

	maxU24 = 1<<24 - 1
	// variableFeeScale divides variableFeeControl * volatility^2 into a fee
	// numerator.
	variableFeeScale = 100_000_000_000
)

// FeeBpsToNumerator returns a fee in basis points as a numerator over
// [FeeDenominator].
func FeeBpsToNumerator(feeBps uint16) uint64 {
	return uint64(feeBps) * (FeeDenominator / BasisPointMax)
}

// FixedBaseFee returns a base fee that stays the same. It can be 1 to 9900
// basis points.
func FixedBaseFee(feeBps uint16) (BaseFee, error) {
	fee := BaseFee{Mode: BaseFeeModeFixed, CliffFeeNumerator: FeeBpsToNumerator(feeBps)}
	if err := fee.validate(); err != nil {
		return BaseFee{}, err
	}
	return fee, nil
}

// TimeSchedulerParams describe a base fee that drops over time.
type TimeSchedulerParams struct {
	// Mode is the linear or the exponential time scheduler.
	Mode                         BaseFeeMode
	StartingFeeBps, EndingFeeBps uint16
	NumberOfPeriod               uint16
	// TotalDuration is in slots or seconds, by the pool's activation type. The
	// fee settles earlier unless it is a multiple of NumberOfPeriod.
	TotalDuration uint64
}

// TimeSchedulerBaseFee returns a base fee that drops from the starting to the
// ending fee after activation. It does not end below the ending fee, but can end
// a little above it.
func TimeSchedulerBaseFee(params TimeSchedulerParams) (BaseFee, error) {
	if params.Mode != BaseFeeModeTimeSchedulerLinear && params.Mode != BaseFeeModeTimeSchedulerExponential {
		return BaseFee{}, fmt.Errorf("%w: base fee mode %d is not a time scheduler", ErrInvalidParameter, params.Mode)
	}
	fee, err := newScheduler(params.Mode, params.StartingFeeBps, params.EndingFeeBps, params.NumberOfPeriod)
	if err != nil {
		return BaseFee{}, err
	}
	if params.TotalDuration < uint64(params.NumberOfPeriod) {
		return BaseFee{}, fmt.Errorf("%w: total duration %d for %d periods",
			ErrInvalidParameter, params.TotalDuration, params.NumberOfPeriod)
	}
	fee.PeriodFrequency = params.TotalDuration / uint64(params.NumberOfPeriod)
	if err := fee.validate(); err != nil {
		return BaseFee{}, err
	}
	return fee, nil
}

// MarketCapSchedulerParams describe a base fee that drops as the price rises.
type MarketCapSchedulerParams struct {
	// Mode is the linear or the exponential market cap scheduler.
	Mode                         BaseFeeMode
	StartingFeeBps, EndingFeeBps uint16
	NumberOfPeriod               uint16
	// PriceMultiple is the price, as a multiple of the initial price, at which
	// the fee has reached the ending fee. It is above 1.
	PriceMultiple float64
	// SchedulerExpirationDuration is how long after activation, in slots or
	// seconds, the fee drops to the ending fee whatever the price is.
	SchedulerExpirationDuration uint32
}

// MarketCapSchedulerBaseFee returns a base fee that drops from the starting to
// the ending fee as the price rises.
func MarketCapSchedulerBaseFee(params MarketCapSchedulerParams) (BaseFee, error) {
	if params.Mode != BaseFeeModeMarketCapSchedulerLinear && params.Mode != BaseFeeModeMarketCapSchedulerExponential {
		return BaseFee{}, fmt.Errorf("%w: base fee mode %d is not a market cap scheduler", ErrInvalidParameter, params.Mode)
	}
	fee, err := newScheduler(params.Mode, params.StartingFeeBps, params.EndingFeeBps, params.NumberOfPeriod)
	if err != nil {
		return BaseFee{}, err
	}
	// A period is a step in sqrt price.
	step := math.Floor((math.Sqrt(params.PriceMultiple) - 1) * BasisPointMax / float64(params.NumberOfPeriod))
	if !(step >= 1 && step <= math.MaxUint32) {
		return BaseFee{}, fmt.Errorf("%w: price multiple %g does not make %d price steps",
			ErrInvalidParameter, params.PriceMultiple, params.NumberOfPeriod)
	}
	fee.SqrtPriceStepBps = uint32(step)
	fee.SchedulerExpirationDuration = params.SchedulerExpirationDuration
	if err := fee.validate(); err != nil {
		return BaseFee{}, err
	}
	return fee, nil
}

// newScheduler returns the fees and the reduction of a scheduler. The caller
// sets the length of a period.
func newScheduler(mode BaseFeeMode, startingBps, endingBps, periods uint16) (BaseFee, error) {
	if endingBps == 0 || startingBps <= endingBps || startingBps > BasisPointMax {
		return BaseFee{}, fmt.Errorf("%w: a scheduler cannot go from %d to %d bps", ErrInvalidParameter, startingBps, endingBps)
	}
	if periods == 0 {
		return BaseFee{}, fmt.Errorf("%w: number of periods is 0", ErrInvalidParameter)
	}
	fee := BaseFee{Mode: mode, CliffFeeNumerator: FeeBpsToNumerator(startingBps), NumberOfPeriod: periods}
	ending := FeeBpsToNumerator(endingBps)
	if fee.isLinear() {
		fee.ReductionFactor = (fee.CliffFeeNumerator - ending) / uint64(periods)
	} else {
		fee.ReductionFactor = fee.exponentialReductionTo(ending)
	}
	if fee.ReductionFactor == 0 {
		return BaseFee{}, fmt.Errorf("%w: %d periods are too many to go from %d to %d bps",
			ErrInvalidParameter, periods, startingBps, endingBps)
	}
	return fee, nil
}

// exponentialReductionTo returns the largest share per period with which the
// schedule does not end below ending.
func (f BaseFee) exponentialReductionTo(ending uint64) uint64 {
	tooLarge := sort.Search(BasisPointMax, func(reduction int) bool {
		f.ReductionFactor = uint64(reduction)
		lowest, err := f.MinNumerator()
		return err != nil || lowest < ending
	})
	return uint64(tooLarge - 1)
}

// DynamicFeeParams describe a dynamic fee that adds at most 20% of the base fee.
type DynamicFeeParams struct {
	BaseFeeBps uint16
	// MinDeltaTickForSignificantSwap is how many ticks a swap has to move the
	// price by to restart the filter period.
	MinDeltaTickForSignificantSwap uint16
	// MaxPriceChangeBps is the price change at which the dynamic fee is at its
	// highest. 0 means 1500.
	MaxPriceChangeBps uint16
	// MaxVolatilityAccumulator, when set, is used instead of the one that
	// MaxPriceChangeBps gives.
	MaxVolatilityAccumulator uint32
}

// NewDynamicFee returns the parameters of a dynamic fee.
func NewDynamicFee(params DynamicFeeParams) (*dlmmproidl.DynamicFeeParameters, error) {
	volatility := params.MaxVolatilityAccumulator
	if volatility == 0 {
		var err error
		if volatility, err = volatilityForPriceChange(params.MaxPriceChangeBps); err != nil {
			return nil, err
		}
	}
	if volatility == 0 || volatility > maxU24 {
		return nil, fmt.Errorf("%w: max volatility accumulator %d", ErrInvalidParameter, volatility)
	}
	if params.BaseFeeBps > BasisPointMax {
		return nil, fmt.Errorf("%w: base fee of %d bps", ErrInvalidParameter, params.BaseFeeBps)
	}
	highest := FeeBpsToNumerator(params.BaseFeeBps) * 20 / 100
	control, err := mulDivU64(highest, variableFeeScale, uint64(volatility)*uint64(volatility), roundDown)
	if err != nil || control > maxU24 {
		return nil, fmt.Errorf("%w: max volatility accumulator %d is too small for a base fee of %d bps",
			ErrInvalidParameter, volatility, params.BaseFeeBps)
	}
	fee := dlmmproidl.DynamicFeeParameters{
		MaxVolatilityAccumulator:       volatility,
		VariableFeeControl:             uint32(control),
		FilterPeriod:                   dynamicFeeFilterPeriod,
		DecayPeriod:                    dynamicFeeDecayPeriod,
		ReductionFactor:                dynamicFeeReductionFactor,
		MinDeltaTickForSignificantSwap: params.MinDeltaTickForSignificantSwap,
	}
	if err := validateDynamicFee(fee); err != nil {
		return nil, err
	}
	return &fee, nil
}

// volatilityForPriceChange returns the volatility accumulator of a swap that
// raises the price by a number of basis points. 0 means the default.
func volatilityForPriceChange(priceChangeBps uint16) (uint32, error) {
	if priceChangeBps == 0 {
		priceChangeBps = defaultMaxPriceChangeBps
	}
	if priceChangeBps > BasisPointMax {
		return 0, fmt.Errorf("%w: price change of %d bps", ErrInvalidParameter, priceChangeBps)
	}
	// The Q64.64 square root of the price ratio, rounded down.
	ratio := new(big.Int).Lsh(big.NewInt(BasisPointMax+int64(priceChangeBps)), 128)
	ratio.Sqrt(ratio.Quo(ratio, big.NewInt(BasisPointMax)))
	deltaTick := mulDiv(ratio, big.NewInt(2*BasisPointMax), oneQ64, roundDown).Uint64() - 2*BasisPointMax
	volatility := deltaTick * BasisPointMax
	if volatility > maxU24 {
		return 0, fmt.Errorf("%w: price change of %d bps is too large", ErrInvalidParameter, priceChangeBps)
	}
	return uint32(volatility), nil
}

// validateDynamicFee checks a dynamic fee by the rules for new pools.
func validateDynamicFee(fee dlmmproidl.DynamicFeeParameters) error {
	switch {
	case fee.MaxVolatilityAccumulator > maxU24 || fee.VariableFeeControl > maxU24:
		return fmt.Errorf("%w: max volatility accumulator %d and variable fee control %d have to fit in 24 bits",
			ErrInvalidParameter, fee.MaxVolatilityAccumulator, fee.VariableFeeControl)
	case fee.FilterPeriod == 0 || fee.FilterPeriod >= fee.DecayPeriod || fee.DecayPeriod > maxReferenceAge:
		return fmt.Errorf("%w: filter period %d and decay period %d",
			ErrInvalidParameter, fee.FilterPeriod, fee.DecayPeriod)
	case fee.ReductionFactor == 0 || fee.ReductionFactor >= BasisPointMax:
		return fmt.Errorf("%w: reduction factor %d", ErrInvalidParameter, fee.ReductionFactor)
	case fee.MinDeltaTickForSignificantSwap == 0:
		return fmt.Errorf("%w: min delta tick for a significant swap is 0", ErrInvalidParameter)
	}
	volatility := uint64(fee.MaxVolatilityAccumulator)
	highest, err := mulDivU64(uint64(fee.VariableFeeControl), volatility*volatility, variableFeeScale, roundUp)
	if err != nil || highest > MaxFeeNumerator {
		return fmt.Errorf("%w: the dynamic fee can go over %d", ErrInvalidParameter, MaxFeeNumerator)
	}
	return nil
}
