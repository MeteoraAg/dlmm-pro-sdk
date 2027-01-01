package dlmmpro_test

import (
	"bytes"
	"errors"
	"testing"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// encodedVector is the data of a base fee or an activation, or an error.
type encodedVector struct {
	Error bool
	Data  string
}

func checkBaseFee(t *testing.T, label string, fee dlmmpro.BaseFee, err error, want encodedVector) {
	t.Helper()
	if checkFailed(t, label, err, want.Error) {
		return
	}
	parameters, err := fee.Parameters()
	if err != nil {
		t.Errorf("%s: %v", label, err)
		return
	}
	if parameters.BaseFeeMode != uint8(fee.Mode) || !bytes.Equal(parameters.Data[:], parseHex(t, want.Data)) {
		t.Errorf("%s: got mode %d and %x, want %s", label, parameters.BaseFeeMode, parameters.Data, want.Data)
	}
}

func TestBaseFeeConstructorsMatchTypeScript(t *testing.T) {
	vectors := readVectors[struct {
		Fixed []struct {
			Bps  uint16
			Want encodedVector
		}
		TimeScheduler []struct {
			Mode          dlmmpro.BaseFeeMode
			Start, End, N uint16
			Duration      string
			Want          encodedVector
		}
		MarketCap []struct {
			Mode          dlmmpro.BaseFeeMode
			Start, End, N uint16
			Multiple      float64
			Expiration    uint32
			Want          encodedVector
		}
	}](t, "helpers.json")

	for _, v := range vectors.Fixed {
		fee, err := dlmmpro.FixedBaseFee(v.Bps)
		checkBaseFee(t, "fixed", fee, err, v.Want)
	}
	for i, v := range vectors.TimeScheduler {
		fee, err := dlmmpro.TimeSchedulerBaseFee(dlmmpro.TimeSchedulerParams{
			Mode:           v.Mode,
			StartingFeeBps: v.Start,
			EndingFeeBps:   v.End,
			NumberOfPeriod: v.N,
			TotalDuration:  parseU64(t, v.Duration),
		})
		checkBaseFee(t, vectorLabel("time scheduler", i), fee, err, v.Want)
	}
	for i, v := range vectors.MarketCap {
		fee, err := dlmmpro.MarketCapSchedulerBaseFee(dlmmpro.MarketCapSchedulerParams{
			Mode:                        v.Mode,
			StartingFeeBps:              v.Start,
			EndingFeeBps:                v.End,
			NumberOfPeriod:              v.N,
			PriceMultiple:               v.Multiple,
			SchedulerExpirationDuration: v.Expiration,
		})
		checkBaseFee(t, vectorLabel("market cap scheduler", i), fee, err, v.Want)
	}
}

func TestDynamicFeeMatchesTypeScript(t *testing.T) {
	vectors := readVectors[struct {
		Dynamic []struct {
			Bps, MinDelta, MaxPriceChange uint16
			MaxVolatility                 uint32
			Want                          struct {
				Error bool
				dlmmproidl.DynamicFeeParameters
			}
		}
		DynamicValidation []struct {
			Fee   dlmmproidl.DynamicFeeParameters
			Error bool
		}
	}](t, "helpers.json")

	for i, v := range vectors.Dynamic {
		name := vectorLabel("dynamic fee", i)
		fee, err := dlmmpro.NewDynamicFee(dlmmpro.DynamicFeeParams{
			BaseFeeBps:                     v.Bps,
			MinDeltaTickForSignificantSwap: v.MinDelta,
			MaxPriceChangeBps:              v.MaxPriceChange,
			MaxVolatilityAccumulator:       v.MaxVolatility,
		})
		if !checkFailed(t, name, err, v.Want.Error) && *fee != v.Want.DynamicFeeParameters {
			t.Errorf("%s: got %+v, want %+v", name, *fee, v.Want.DynamicFeeParameters)
		}
	}
	for i, v := range vectors.DynamicValidation {
		checkFailed(t, vectorLabel("dynamic fee validation", i), dlmmpro.ValidateDynamicFee(v.Fee), v.Error)
	}
}

func TestSchedulerModes(t *testing.T) {
	_, timeErr := dlmmpro.TimeSchedulerBaseFee(dlmmpro.TimeSchedulerParams{
		Mode: dlmmpro.BaseFeeModeFixed, StartingFeeBps: 100, EndingFeeBps: 10, NumberOfPeriod: 10, TotalDuration: 100,
	})
	_, capErr := dlmmpro.MarketCapSchedulerBaseFee(dlmmpro.MarketCapSchedulerParams{
		Mode: dlmmpro.BaseFeeModeTimeSchedulerLinear, StartingFeeBps: 100, EndingFeeBps: 10, NumberOfPeriod: 10,
		PriceMultiple: 2, SchedulerExpirationDuration: 100,
	})
	for _, err := range []error{timeErr, capErr} {
		if !errors.Is(err, dlmmpro.ErrInvalidParameter) {
			t.Errorf("got %v", err)
		}
	}
}
