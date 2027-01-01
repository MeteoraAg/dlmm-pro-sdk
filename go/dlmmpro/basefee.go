package dlmmpro

import (
	"fmt"
	"math/big"

	bin "github.com/gagliardetto/binary"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// BaseFee is a pool's base fee schedule. Fees are numerators over
// [FeeDenominator].
type BaseFee struct {
	Mode BaseFeeMode
	// CliffFeeNumerator is the fee at the start, and the fee of a fixed one.
	CliffFeeNumerator uint64
	NumberOfPeriod    uint16
	// ReductionFactor is the step per period: a fee numerator in the linear
	// modes, and basis points in the exponential ones.
	ReductionFactor uint64
	// PeriodFrequency is the length of a period of a time scheduler.
	PeriodFrequency uint64
	// SqrtPriceStepBps is the rise in sqrt price that ends a period of a market
	// cap scheduler.
	SqrtPriceStepBps uint32
	// SchedulerExpirationDuration is how long after activation a market cap
	// scheduler runs, before the fee drops to its lowest.
	SchedulerExpirationDuration uint32
}

type fixedFeeLayout struct {
	CliffFeeNumerator uint64
	Padding           [23]uint8
}

type timeSchedulerLayout struct {
	CliffFeeNumerator uint64
	PeriodFrequency   uint64
	ReductionFactor   uint64
	NumberOfPeriod    uint16
	Padding           [5]uint8
}

type marketCapSchedulerLayout struct {
	CliffFeeNumerator           uint64
	ReductionFactor             uint64
	SqrtPriceStepBps            uint32
	SchedulerExpirationDuration uint32
	NumberOfPeriod              uint16
	Padding                     [5]uint8
}

// DecodeBaseFee decodes the base fee schedule of a pool or a static config.
func DecodeBaseFee(config dlmmproidl.BaseFeeConfig) (BaseFee, error) {
	fee := BaseFee{Mode: BaseFeeMode(config.BaseFeeMode)}
	decoder := bin.NewBorshDecoder(config.Data[:])
	var err error
	switch fee.Mode {
	case BaseFeeModeFixed:
		var layout fixedFeeLayout
		err = decoder.Decode(&layout)
		fee.CliffFeeNumerator = layout.CliffFeeNumerator
	case BaseFeeModeTimeSchedulerLinear, BaseFeeModeTimeSchedulerExponential:
		var layout timeSchedulerLayout
		err = decoder.Decode(&layout)
		fee.CliffFeeNumerator = layout.CliffFeeNumerator
		fee.PeriodFrequency = layout.PeriodFrequency
		fee.ReductionFactor = layout.ReductionFactor
		fee.NumberOfPeriod = layout.NumberOfPeriod
	case BaseFeeModeMarketCapSchedulerLinear, BaseFeeModeMarketCapSchedulerExponential:
		var layout marketCapSchedulerLayout
		err = decoder.Decode(&layout)
		fee.CliffFeeNumerator = layout.CliffFeeNumerator
		fee.ReductionFactor = layout.ReductionFactor
		fee.SqrtPriceStepBps = layout.SqrtPriceStepBps
		fee.SchedulerExpirationDuration = layout.SchedulerExpirationDuration
		fee.NumberOfPeriod = layout.NumberOfPeriod
	default:
		return BaseFee{}, fmt.Errorf("unknown base fee mode %d", config.BaseFeeMode)
	}
	if err != nil {
		return BaseFee{}, fmt.Errorf("decode base fee: %w", err)
	}
	return fee, nil
}

// Parameters checks the schedule by the rules for new pools and returns it as
// the instructions that create a pool take it.
func (f BaseFee) Parameters() (dlmmproidl.BaseFeeConfigParameters, error) {
	if err := f.validate(); err != nil {
		return dlmmproidl.BaseFeeConfigParameters{}, err
	}
	var layout any
	switch {
	case f.Mode == BaseFeeModeFixed:
		layout = fixedFeeLayout{CliffFeeNumerator: f.CliffFeeNumerator}
	case f.isTimeScheduler():
		layout = timeSchedulerLayout{
			CliffFeeNumerator: f.CliffFeeNumerator,
			PeriodFrequency:   f.PeriodFrequency,
			ReductionFactor:   f.ReductionFactor,
			NumberOfPeriod:    f.NumberOfPeriod,
		}
	default:
		layout = marketCapSchedulerLayout{
			CliffFeeNumerator:           f.CliffFeeNumerator,
			ReductionFactor:             f.ReductionFactor,
			SqrtPriceStepBps:            f.SqrtPriceStepBps,
			SchedulerExpirationDuration: f.SchedulerExpirationDuration,
			NumberOfPeriod:              f.NumberOfPeriod,
		}
	}
	data, err := bin.MarshalBorsh(layout)
	if err != nil {
		return dlmmproidl.BaseFeeConfigParameters{}, fmt.Errorf("encode base fee: %w", err)
	}
	return dlmmproidl.BaseFeeConfigParameters{BaseFeeMode: uint8(f.Mode), Data: [31]uint8(data)}, nil
}

func (f BaseFee) isTimeScheduler() bool {
	return f.Mode == BaseFeeModeTimeSchedulerLinear || f.Mode == BaseFeeModeTimeSchedulerExponential
}

func (f BaseFee) isLinear() bool {
	return f.Mode == BaseFeeModeTimeSchedulerLinear || f.Mode == BaseFeeModeMarketCapSchedulerLinear
}

func (f BaseFee) validate() error {
	switch {
	case f.Mode > BaseFeeModeMarketCapSchedulerExponential:
		return fmt.Errorf("%w: base fee mode %d", ErrInvalidParameter, f.Mode)
	case f.Mode == BaseFeeModeFixed:
	case f.NumberOfPeriod == 0 || f.ReductionFactor == 0:
		return fmt.Errorf("%w: a fee scheduler needs periods and a reduction", ErrInvalidParameter)
	case f.isTimeScheduler():
		if f.PeriodFrequency == 0 {
			return fmt.Errorf("%w: a time scheduler needs the length of its periods", ErrInvalidParameter)
		}
	case f.SqrtPriceStepBps == 0 || f.SchedulerExpirationDuration == 0:
		return fmt.Errorf("%w: a market cap scheduler needs a price step and an expiration", ErrInvalidParameter)
	}
	lowest, err := f.MinNumerator()
	if err != nil {
		return fmt.Errorf("%w: the base fee drops below 0", ErrInvalidParameter)
	}
	if lowest < MinFeeNumerator || f.CliffFeeNumerator > MaxFeeNumerator {
		return fmt.Errorf("%w: the base fee goes from %d to %d, outside %d to %d",
			ErrInvalidParameter, f.CliffFeeNumerator, lowest, MinFeeNumerator, MaxFeeNumerator)
	}
	return nil
}

// Numerator returns the fee at a point and price. Before activation, when only
// whitelisted wallets can trade, it is the lowest fee of the schedule.
func (f BaseFee) Numerator(currentPoint, activationPoint uint64, sqrtPrice, initSqrtPrice *big.Int) (uint64, error) {
	return f.numeratorAt(f.period(currentPoint, activationPoint, sqrtPrice, initSqrtPrice))
}

// MinNumerator returns the fee at the end of the schedule.
func (f BaseFee) MinNumerator() (uint64, error) { return f.numeratorAt(f.NumberOfPeriod) }

func (f BaseFee) period(currentPoint, activationPoint uint64, sqrtPrice, initSqrtPrice *big.Int) uint16 {
	if currentPoint < activationPoint {
		return f.NumberOfPeriod
	}
	elapsed := currentPoint - activationPoint
	if f.isTimeScheduler() {
		if f.PeriodFrequency == 0 {
			return f.NumberOfPeriod
		}
		return uint16(min(elapsed/f.PeriodFrequency, uint64(f.NumberOfPeriod)))
	}
	if elapsed > uint64(f.SchedulerExpirationDuration) || f.SqrtPriceStepBps == 0 || initSqrtPrice.Sign() == 0 {
		return f.NumberOfPeriod
	}
	rise := new(big.Int).Sub(sqrtPrice, initSqrtPrice)
	if rise.Sign() <= 0 {
		return 0
	}
	riseBps := mulDiv(rise, big.NewInt(BasisPointMax), initSqrtPrice, roundDown)
	passed := riseBps.Quo(riseBps, big.NewInt(int64(f.SqrtPriceStepBps)))
	return uint16(minBig(passed, big.NewInt(int64(f.NumberOfPeriod))).Uint64())
}

func (f BaseFee) numeratorAt(period uint16) (uint64, error) {
	if f.Mode == BaseFeeModeFixed {
		return f.CliffFeeNumerator, nil
	}
	if f.isLinear() {
		reduction, err := mulDivU64(uint64(period), f.ReductionFactor, 1, roundDown)
		if err != nil {
			return 0, err
		}
		return subU64(f.CliffFeeNumerator, reduction)
	}
	if f.ReductionFactor > BasisPointMax {
		return 0, ErrMathOverflow
	}
	reduction := mulDiv(bigU64(f.ReductionFactor), oneQ64, big.NewInt(BasisPointMax), roundDown)
	remaining := powQ64(reduction.Sub(oneQ64, reduction), period)
	if remaining.Sign() == 0 {
		return 0, ErrMathOverflow
	}
	return toU64(mulDiv(bigU64(f.CliffFeeNumerator), remaining, oneQ64, roundDown))
}
