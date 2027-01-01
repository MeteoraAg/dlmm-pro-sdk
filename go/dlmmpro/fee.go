package dlmmpro

import (
	"fmt"
	"math"
	"math/big"
	"math/bits"

	"github.com/gagliardetto/solana-go/sysvar"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// TradingFeeNumerator returns the fee that a swap of the pool pays at clock,
// base and dynamic, as a numerator over [FeeDenominator].
func TradingFeeNumerator(pool Pool, clock sysvar.Clock) (uint64, error) {
	point, err := poolPoint(pool, clock)
	if err != nil {
		return 0, err
	}
	baseFee, err := DecodeBaseFee(pool.Data.FeeConfig.BaseFee)
	if err != nil {
		return 0, fmt.Errorf("%w: %w", ErrInvalidParameter, err)
	}
	sqrtPrice := pool.Data.SqrtPrice.BigInt()
	base, err := baseFee.Numerator(point, pool.Data.ActivationPoint, sqrtPrice, pool.Data.InitSqrtPrice.BigInt())
	if err != nil {
		return 0, err
	}
	dynamic, err := dynamicFeeNumerator(pool, sqrtPrice, uint64(clock.UnixTimestamp))
	if err != nil {
		return 0, err
	}
	total, carry := bits.Add64(base, dynamic, 0)
	if carry != 0 {
		return MaxFeeNumerator, nil
	}
	return min(total, MaxFeeNumerator), nil
}

// poolPoint returns the current slot or time, as the pool counts.
func poolPoint(pool Pool, clock sysvar.Clock) (uint64, error) {
	activationType := ActivationType(pool.Data.ActivationType)
	if activationType > ActivationTypeTimestamp {
		return 0, fmt.Errorf("%w: activation type %d", ErrInvalidParameter, activationType)
	}
	return CurrentPoint(clock, activationType), nil
}

func dynamicFeeNumerator(pool Pool, sqrtPrice *big.Int, now uint64) (uint64, error) {
	config := pool.Data.FeeConfig.DynamicFee
	if config.Initialized == 0 {
		return 0, nil
	}
	accumulator, err := volatilityAccumulator(pool.Data.VariableFee, config, sqrtPrice, now)
	if err != nil {
		return 0, err
	}
	square := uint64(accumulator) * uint64(accumulator)
	return mulDivU64(uint64(config.VariableFeeControl), square, variableFeeScale, roundUp)
}

// volatilityAccumulator returns the volatility that a swap at now is charged
// for. The swap first moves the references, which depends on how long ago they
// and the last significant swap were.
func volatilityAccumulator(state dlmmproidl.VariableFee, config dlmmproidl.DynamicFeeConfig, sqrtPrice *big.Int, now uint64) (uint32, error) {
	referencePrice := state.SqrtPriceReference.BigInt()
	reference := uint64(state.VolatilityReference)
	since := func(then uint64) uint64 { return now - min(now, then) }
	if since(state.LastReferenceTimestamp) > maxReferenceAge {
		referencePrice, reference = sqrtPrice, 0
	} else if elapsed := since(max(state.LastReferenceTimestamp, state.LastSignificantSwapTimestamp)); elapsed >= uint64(config.FilterPeriod) {
		referencePrice, reference = sqrtPrice, 0
		if elapsed < uint64(config.DecayPeriod) {
			reference = uint64(state.VolatilityAccumulator) * uint64(config.ReductionFactor) / BasisPointMax
			if reference > math.MaxUint32 {
				return 0, ErrMathOverflow
			}
		}
	}

	delta, err := deltaTick(sqrtPrice, referencePrice)
	if err != nil {
		return 0, err
	}
	total := delta.Mul(delta, big.NewInt(BasisPointMax))
	total.Add(total, bigU64(reference))
	return uint32(minBig(total, big.NewInt(int64(config.MaxVolatilityAccumulator))).Uint64()), nil
}

// deltaTick approximates the ticks between two sqrt prices as
// 20000 * higher / lower - 20000.
func deltaTick(a, b *big.Int) (*big.Int, error) {
	lower, higher := a, b
	if a.Cmp(b) > 0 {
		lower, higher = b, a
	}
	if lower.Sign() == 0 {
		return nil, ErrMathOverflow
	}
	double := big.NewInt(2 * BasisPointMax)
	delta := minBig(new(big.Int).Mul(higher, double), maxU128)
	delta = new(big.Int).Quo(delta, lower)
	delta.Sub(delta, double)
	if delta.Sign() < 0 {
		delta.SetInt64(0)
	}
	return delta, nil
}
