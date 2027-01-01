package dlmmpro_test

import (
	"errors"
	"slices"
	"testing"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
)

func tickWeights(rows [][2]int64) []dlmmpro.TickWeight {
	weights := make([]dlmmpro.TickWeight, len(rows))
	for i, row := range rows {
		weights[i] = dlmmpro.TickWeight{TickID: int32(row[0]), Weight: uint64(row[1])}
	}
	return weights
}

func rangeRows(ranges []dlmmpro.WeightedRange) [][3]int32 {
	rows := make([][3]int32, len(ranges))
	for i, r := range ranges {
		rows[i] = [3]int32{r.LowerID, r.UpperID, int32(r.Weight)}
	}
	return rows
}

func TestWeightsMatchTypeScript(t *testing.T) {
	vectors := readVectors[struct {
		Weights []struct {
			Spacing   uint16
			Levels    uint8
			Weights   [][2]int64
			Quantized struct {
				Error   bool
				Weights [][2]int64
			}
			Stacked struct {
				Error  bool
				Ranges [][3]int32
			}
		}
	}](t, "helpers.json")

	for i, v := range vectors.Weights {
		name := vectorLabel("quantize", i)
		quantized, err := dlmmpro.QuantizeWeights(tickWeights(v.Weights), v.Levels)
		if !checkFailed(t, name, err, v.Quantized.Error) && !slices.Equal(quantized, tickWeights(v.Quantized.Weights)) {
			t.Errorf("%s: got %v, want %v", name, quantized, v.Quantized.Weights)
		}
		name = vectorLabel("stack", i)
		ranges, err := dlmmpro.StackWeightLevels(tickWeights(v.Weights), v.Spacing)
		if !checkFailed(t, name, err, v.Stacked.Error) && !slices.Equal(rangeRows(ranges), v.Stacked.Ranges) {
			t.Errorf("%s: got %v, want %v", name, rangeRows(ranges), v.Stacked.Ranges)
		}
	}
}

func TestStackWeightLevelsRefused(t *testing.T) {
	for name, test := range map[string]struct {
		weight  int64
		spacing uint16
	}{"heavy range": {256, 1}, "no tick spacing": {1, 0}} {
		_, err := dlmmpro.StackWeightLevels(tickWeights([][2]int64{{0, test.weight}}), test.spacing)
		if !errors.Is(err, dlmmpro.ErrInvalidParameter) {
			t.Errorf("%s: error %v", name, err)
		}
	}
}
