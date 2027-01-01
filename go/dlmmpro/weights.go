package dlmmpro

import (
	"cmp"
	"fmt"
	"math"
	"slices"
)

// Strategy is how a deposit is spread over the ticks of a shape.
type Strategy uint8

const (
	// StrategySpot gives every tick the same weight.
	StrategySpot Strategy = iota
	// StrategyCurve weighs the ticks near the price the most.
	StrategyCurve
	// StrategyBidAsk weighs the ticks at the edges the most.
	StrategyBidAsk
	// StrategyCustom takes the weights of the caller.
	StrategyCustom
	// StrategyWave is flat over the half nearest the price, then rises in steps
	// to twice that at the edges.
	StrategyWave
)

// TickWeight is the weight of the column that starts at a tick and is one tick
// spacing wide.
type TickWeight struct {
	TickID int32
	Weight uint64
}

const (
	waveBaseWeight = 4
	waveEdgeWeight = 8
)

// QuantizeWeights scales weights down so that the largest is levels. A weight
// that is not 0 stays at least 1. Weights that are at most levels already stay
// as they are.
func QuantizeWeights(weights []TickWeight, levels uint8) ([]TickWeight, error) {
	if levels == 0 {
		return nil, fmt.Errorf("%w: weight levels is 0", ErrInvalidParameter)
	}
	largest := maxWeight(weights)
	if largest == 0 {
		return nil, fmt.Errorf("%w: no weight is positive", ErrInvalidParameter)
	}
	quantized := slices.Clone(weights)
	if largest <= uint64(levels) {
		return quantized, nil
	}
	for i, entry := range quantized {
		if entry.Weight != 0 {
			share := float64(entry.Weight) / float64(largest)
			quantized[i].Weight = max(1, uint64(math.Round(share*float64(levels))))
		}
	}
	return quantized, nil
}

// StackWeightLevels turns weights into overlapping ranges whose weights add up,
// at every tick, to the weight of the tick. There is a range for each run of
// ticks at or above each weight, lowest weight first. A run that is the same at
// the next weight stays one range.
func StackWeightLevels(weights []TickWeight, tickSpacing uint16) ([]WeightedRange, error) {
	if err := checkTickSpacing(tickSpacing); err != nil {
		return nil, err
	}
	ordered := sortedWeights(weights)
	levels := make([]uint64, 0, len(ordered))
	for _, entry := range ordered {
		if entry.Weight > 0 {
			levels = append(levels, entry.Weight)
		}
	}
	slices.Sort(levels)

	var ranges []TickRange
	var totals []uint64
	previous := map[TickRange]int{}
	var below uint64
	for _, level := range slices.Compact(levels) {
		current := map[TickRange]int{}
		for _, run := range runsAtLevel(ordered, level, tickSpacing) {
			i, unchanged := previous[run]
			if !unchanged {
				i = len(ranges)
				ranges = append(ranges, run)
				totals = append(totals, 0)
			}
			totals[i] += level - below
			current[run] = i
		}
		previous, below = current, level
	}

	stacked := make([]WeightedRange, len(ranges))
	for i, r := range ranges {
		if totals[i] > MaxLiquidityWeight {
			return nil, fmt.Errorf("%w: weight %d is over %d", ErrInvalidParameter, totals[i], MaxLiquidityWeight)
		}
		stacked[i] = WeightedRange{TickRange: r, Weight: uint8(totals[i])}
	}
	return stacked, nil
}

// runsAtLevel returns the runs of adjacent ticks whose weight is at least level.
func runsAtLevel(ordered []TickWeight, level uint64, tickSpacing uint16) []TickRange {
	var runs []TickRange
	for _, entry := range ordered {
		if entry.Weight < level {
			continue
		}
		upper := entry.TickID + int32(tickSpacing)
		if n := len(runs); n > 0 && runs[n-1].UpperID == entry.TickID {
			runs[n-1].UpperID = upper
			continue
		}
		runs = append(runs, TickRange{LowerID: entry.TickID, UpperID: upper})
	}
	return runs
}

func sortedWeights(weights []TickWeight) []TickWeight {
	ordered := slices.Clone(weights)
	slices.SortStableFunc(ordered, func(a, b TickWeight) int { return cmp.Compare(a.TickID, b.TickID) })
	return ordered
}

func maxWeight(weights []TickWeight) uint64 {
	var largest uint64
	for _, entry := range weights {
		largest = max(largest, entry.Weight)
	}
	return largest
}

// weights returns the weight of each column of a shape, in tick order. The ticks
// of the shape have to be usable.
func (p ShapeParams) weights() ([]TickWeight, error) {
	if p.Strategy == StrategyCustom {
		return p.customWeights()
	}
	if p.Strategy > StrategyWave {
		return nil, fmt.Errorf("%w: strategy %d", ErrInvalidParameter, p.Strategy)
	}
	if p.MinTickID > p.MaxTickID {
		return nil, fmt.Errorf("%w: min tick %d is above max tick %d", ErrInvalidParameter, p.MinTickID, p.MaxTickID)
	}
	spacing := int64(p.TickSpacing)
	last := (int64(p.MaxTickID) - int64(p.MinTickID)) / spacing
	// The column of the price, or the edge column nearest to it.
	offset := max(int64(p.CurrentTickID)-int64(p.MinTickID), 0)
	active := min(offset/spacing, last)
	peak := min(max(active, last-active)+1, MaxLiquidityWeight)

	weights := make([]TickWeight, last+1)
	for i := range weights {
		index := int64(i)
		distance, span := active-index, active
		if index > active {
			distance, span = index-active, last-active
		}
		weights[i] = TickWeight{
			TickID: p.MinTickID + int32(index*spacing),
			Weight: p.Strategy.weight(float64(distance), float64(span), float64(peak)),
		}
	}
	return weights, nil
}

// weight returns the weight of a column that is distance columns from the
// active one, on a side that is span columns long.
func (s Strategy) weight(distance, span, peak float64) uint64 {
	switch s {
	case StrategyCurve:
		if span == 0 {
			return uint64(peak)
		}
		return uint64(math.Round(peak - (peak-1)*distance/span))
	case StrategyBidAsk:
		if span == 0 {
			return 1
		}
		return uint64(math.Round(1 + (peak-1)*distance/span))
	case StrategyWave:
		if span == 0 {
			return waveBaseWeight
		}
		return max(waveBaseWeight, uint64(math.Ceil(waveEdgeWeight*distance/span)))
	}
	return 1
}

func (p ShapeParams) customWeights() ([]TickWeight, error) {
	if len(p.Weights) == 0 {
		return nil, fmt.Errorf("%w: a custom shape needs weights", ErrInvalidParameter)
	}
	weights := sortedWeights(p.Weights)
	for i, entry := range weights {
		if !IsUsableTick(entry.TickID, p.TickSpacing) {
			return nil, fmt.Errorf("%w: tick %d cannot be used with tick spacing %d",
				ErrInvalidParameter, entry.TickID, p.TickSpacing)
		}
		if i > 0 && entry.TickID == weights[i-1].TickID {
			return nil, fmt.Errorf("%w: tick %d has two weights", ErrInvalidParameter, entry.TickID)
		}
	}
	return weights, nil
}
