package dlmmpro

import (
	"fmt"
	"math"
	"math/big"
)

// Layout is how the weights of a shape become ranges.
type Layout uint8

const (
	// LayoutVertical puts ranges side by side, one weight each.
	LayoutVertical Layout = iota
	// LayoutHorizontal stacks overlapping ranges, see [StackWeightLevels].
	LayoutHorizontal
)

// Side is where a column is from the current tick, and so which token funds it.
type Side uint8

const (
	// SideBid is a column below the price, which takes token Y.
	SideBid Side = iota
	// SideAsk is a column above the price, which takes token X.
	SideAsk
	// SideActive is the column of the price, which takes both.
	SideActive
)

// ShapeParams describe a liquidity shape.
type ShapeParams struct {
	Strategy Strategy
	// MinTickID and MaxTickID are the lower ticks of the first and the last
	// column. A custom shape takes its columns from Weights instead.
	MinTickID, MaxTickID int32
	TickSpacing          uint16
	CurrentTickID        int32
	// Weights are the columns of a [StrategyCustom] shape. Other strategies
	// ignore them.
	Weights []TickWeight
	Layout  Layout
	// MaxRanges, when set, lowers the weights until the shape fits in that many
	// ranges. Without it a shape of more than [MaxPositionRanges] ranges fails.
	MaxRanges int
}

// Column is the part of a shape that is one tick spacing wide.
type Column struct {
	TickRange
	Weight uint8
	Side   Side
}

// Shape is a deposit spread over ticks.
type Shape struct {
	TickSpacing   uint16
	CurrentTickID int32
	// Columns are what a chart of the shape shows. See [TickPrice] for their
	// prices.
	Columns []Column
	// Ranges are what a position holds. At every tick, the weights of the ranges
	// that cover it add up to the weight of its column.
	Ranges []WeightedRange
}

// BuildShape returns the columns and ranges of a liquidity shape. Weights above
// [MaxLiquidityWeight] are scaled down to it.
func BuildShape(params ShapeParams) (Shape, error) {
	if params.Layout > LayoutHorizontal {
		return Shape{}, fmt.Errorf("%w: layout %d", ErrInvalidParameter, params.Layout)
	}
	if params.MaxRanges < 0 || params.MaxRanges > MaxPositionRanges {
		return Shape{}, fmt.Errorf("%w: max ranges %d", ErrInvalidParameter, params.MaxRanges)
	}
	if err := checkTickSpacing(params.TickSpacing); err != nil {
		return Shape{}, err
	}
	if !IsUsableTick(params.MinTickID, params.TickSpacing) || !IsUsableTick(params.MaxTickID, params.TickSpacing) {
		return Shape{}, fmt.Errorf("%w: ticks %d and %d with tick spacing %d",
			ErrInvalidParameter, params.MinTickID, params.MaxTickID, params.TickSpacing)
	}
	weights, err := params.weights()
	if err != nil {
		return Shape{}, err
	}
	if weights, err = QuantizeWeights(weights, MaxLiquidityWeight); err != nil {
		return Shape{}, err
	}
	if last := weights[len(weights)-1].TickID; last+int32(params.TickSpacing) > MaxTickID {
		return Shape{}, fmt.Errorf("%w: the column at tick %d ends above %d", ErrInvalidParameter, last, MaxTickID)
	}
	weights, ranges, err := params.fit(weights)
	if err != nil {
		return Shape{}, err
	}

	columns := make([]Column, len(weights))
	for i, entry := range weights {
		r := TickRange{LowerID: entry.TickID, UpperID: entry.TickID + int32(params.TickSpacing)}
		side := SideActive
		if params.CurrentTickID < r.LowerID {
			side = SideAsk
		} else if params.CurrentTickID >= r.UpperID {
			side = SideBid
		}
		columns[i] = Column{TickRange: r, Weight: uint8(entry.Weight), Side: side}
	}
	return Shape{
		TickSpacing:   params.TickSpacing,
		CurrentTickID: params.CurrentTickID,
		Columns:       columns,
		Ranges:        ranges,
	}, nil
}

// TickRanges returns the ranges of the shape the way [Client.OpenPosition] and
// [Client.ExpandPosition] take them.
func (s Shape) TickRanges() []TickRange {
	ranges := make([]TickRange, len(s.Ranges))
	for i, r := range s.Ranges {
		ranges[i] = r.TickRange
	}
	return ranges
}

// Weights returns the weights of the shape for [Client.AddLiquidityByWeight].
// first is the index that its first range has in the position, which is 0 for a
// position that was opened with the shape.
func (s Shape) Weights(first int) []RangeWeight {
	weights := make([]RangeWeight, len(s.Ranges))
	for i, r := range s.Ranges {
		weights[i] = RangeWeight{Index: first + i, Weight: r.Weight}
	}
	return weights
}

// fit returns the ranges of weights. With MaxRanges it lowers the weights until
// the ranges fit, and returns those.
func (p ShapeParams) fit(weights []TickWeight) ([]TickWeight, []WeightedRange, error) {
	ranges, err := p.ranges(weights)
	if err != nil {
		return nil, nil, err
	}
	limit := p.MaxRanges
	if limit == 0 {
		limit = MaxPositionRanges
	}
	fitted := weights
	if p.MaxRanges != 0 {
		for levels := min(int(maxWeight(weights))-1, limit); levels >= 1 && len(ranges) > limit; levels-- {
			if fitted, err = QuantizeWeights(weights, uint8(levels)); err != nil {
				return nil, nil, err
			}
			if ranges, err = p.ranges(fitted); err != nil {
				return nil, nil, err
			}
		}
	}
	if len(ranges) > limit {
		return nil, nil, fmt.Errorf("%w: the shape takes %d ranges, over %d", ErrInvalidParameter, len(ranges), limit)
	}
	return fitted, ranges, nil
}

// ranges expects weights in tick order, none over MaxLiquidityWeight.
func (p ShapeParams) ranges(weights []TickWeight) ([]WeightedRange, error) {
	if p.Layout == LayoutHorizontal {
		return StackWeightLevels(weights, p.TickSpacing)
	}
	// Adjacent columns of the same weight become one range.
	var ranges []WeightedRange
	for _, entry := range weights {
		if entry.Weight == 0 {
			continue
		}
		upper := entry.TickID + int32(p.TickSpacing)
		if n := len(ranges); n > 0 && ranges[n-1].UpperID == entry.TickID && uint64(ranges[n-1].Weight) == entry.Weight {
			ranges[n-1].UpperID = upper
			continue
		}
		ranges = append(ranges, WeightedRange{
			TickRange: TickRange{LowerID: entry.TickID, UpperID: upper},
			Weight:    uint8(entry.Weight),
		})
	}
	return ranges, nil
}

// RangeAmounts is what a range of a deposit takes.
type RangeAmounts struct {
	TickRange
	Liquidity *big.Int
	// AmountX and AmountY are what the pool has to receive, before transfer fees.
	AmountX, AmountY uint64
}

// ShapeAmounts returns the liquidity and the deposit of each range at a
// multiplier.
func ShapeAmounts(price PoolPrice, ranges []WeightedRange, multiplier *big.Int) ([]RangeAmounts, error) {
	if _, err := toU128("multiplier", multiplier); err != nil {
		return nil, err
	}
	amounts := make([]RangeAmounts, len(ranges))
	for i, r := range ranges {
		liquidity := new(big.Int).Mul(multiplier, big.NewInt(int64(r.Weight)))
		// A deposit is a signed change of liquidity.
		if liquidity.Cmp(maxI128) > 0 {
			return nil, fmt.Errorf("%w: liquidity of range %d to %d is too high", ErrInvalidParameter, r.LowerID, r.UpperID)
		}
		amountX, amountY, err := DepositAmounts(price, r.TickRange, liquidity)
		if err != nil {
			return nil, err
		}
		amounts[i] = RangeAmounts{TickRange: r.TickRange, Liquidity: liquidity, AmountX: amountX, AmountY: amountY}
	}
	return amounts, nil
}

// MultiplierFromAmounts returns the largest multiplier whose deposit, transfer
// fees included, is at most amountX and amountY. It assumes that no other
// position starts or ends at the ticks of the ranges: liquidity that is there
// already lowers how much a tick can take.
func MultiplierFromAmounts(price PoolPrice, tickSpacing uint16, ranges []WeightedRange,
	amountX, amountY uint64, fees TransferFees) (*big.Int, error) {
	highest, err := highestMultiplier(price, tickSpacing, ranges, amountX, amountY)
	if err != nil {
		return nil, err
	}
	low, high := new(big.Int), highest
	for low.Cmp(high) < 0 {
		// The middle, rounded up.
		middle := new(big.Int).Sub(high, low)
		middle.Rsh(middle.Add(middle, bigOne), 1).Add(middle, low)
		amounts, err := ShapeAmounts(price, ranges, middle)
		if err != nil {
			return nil, err
		}
		if fitsBudgets(amounts, amountX, amountY, fees) {
			low = middle
		} else {
			high = middle.Sub(middle, bigOne)
		}
	}
	if low.Sign() == 0 {
		return nil, fmt.Errorf("%w: amounts %d and %d are too small for the shape", ErrInvalidParameter, amountX, amountY)
	}
	return low, nil
}

// highestMultiplier returns a multiplier that no deposit of the amounts can be
// above.
func highestMultiplier(price PoolPrice, tickSpacing uint16, ranges []WeightedRange,
	amountX, amountY uint64) (*big.Int, error) {
	if err := checkTickSpacing(tickSpacing); err != nil {
		return nil, err
	}
	if len(ranges) == 0 || len(ranges) > MaxPositionRanges {
		return nil, fmt.Errorf("%w: %d ranges", ErrInvalidParameter, len(ranges))
	}
	if _, err := toU128("sqrt price", price.SqrtPrice); err != nil {
		return nil, err
	}
	highest := new(big.Int).Set(maxI128)
	atMost := func(liquidity *big.Int, weight uint64) {
		if share := new(big.Int).Quo(liquidity, bigU64(weight)); share.Cmp(highest) < 0 {
			highest = share
		}
	}
	// The weights of the ranges that start or end at each tick.
	tickWeights := map[int32]uint64{}
	for _, r := range ranges {
		if err := validateRange(r.TickRange, tickSpacing); err != nil {
			return nil, err
		}
		if r.Weight == 0 {
			return nil, fmt.Errorf("%w: range %d to %d has no weight", ErrInvalidParameter, r.LowerID, r.UpperID)
		}
		weight := uint64(r.Weight)
		tickWeights[r.LowerID] += weight
		tickWeights[r.UpperID] += weight
		atMost(maxI128, weight)

		lower, upper := sqrtPriceAtTick(r.LowerID), sqrtPriceAtTick(r.UpperID)
		if price.TickID < r.UpperID {
			from := price.SqrtPrice
			if price.TickID < r.LowerID {
				from = lower
			}
			if from.Cmp(upper) < 0 {
				atMost(liquidityFromX(from, upper, amountX), weight)
			}
		}
		if price.TickID >= r.LowerID {
			to := price.SqrtPrice
			if price.TickID >= r.UpperID {
				to = upper
			}
			if lower.Cmp(to) < 0 {
				atMost(liquidityFromY(lower, to, amountY), weight)
			}
		}
	}
	// A tick can take an equal share of the u128 range.
	usableTicks := 2*(MaxTickID/int64(tickSpacing)) + 1
	perTick := new(big.Int).Quo(maxU128, big.NewInt(usableTicks))
	for _, weight := range tickWeights {
		atMost(perTick, weight)
	}
	return highest, nil
}

func fitsBudgets(amounts []RangeAmounts, amountX, amountY uint64, fees TransferFees) bool {
	var totalX, totalY uint64
	for _, r := range amounts {
		var errX, errY error
		totalX, errX = addU64(totalX, r.AmountX)
		totalY, errY = addU64(totalY, r.AmountY)
		if errX != nil || errY != nil {
			return false
		}
	}
	requiredX, errX := includeTransferFee(fees.TokenX, totalX)
	requiredY, errY := includeTransferFee(fees.TokenY, totalY)
	return errX == nil && errY == nil && requiredX <= amountX && requiredY <= amountY
}

// ShapeOrderParams describe a limit order that follows a shape. Set UnitAmount
// or TotalAmount.
type ShapeOrderParams struct {
	// IsAsk sells token X above the current tick. Otherwise the order sells token
	// Y below it.
	IsAsk bool
	// UnitAmount is the amount per unit of weight.
	UnitAmount uint64
	// TotalAmount is split by the weights. The amount per unit is rounded down,
	// so less than the total weight of the order stays unspent.
	TotalAmount uint64
	// Relative gives the ticks as distances from the current tick, in tick
	// spacings.
	Relative bool
	// IncludeActiveTick adds the column of the price to a bid. An ask cannot use
	// it.
	IncludeActiveTick bool
}

// OrderTicks returns the ticks of a limit order on one side of the shape, at
// most [MaxLimitOrderTicks]. The order sells the sum of their amounts.
func (s Shape) OrderTicks(params ShapeOrderParams) ([]OrderTick, error) {
	if (params.UnitAmount == 0) == (params.TotalAmount == 0) {
		return nil, fmt.Errorf("%w: set the unit amount or the total amount", ErrInvalidParameter)
	}
	if err := checkTickSpacing(s.TickSpacing); err != nil {
		return nil, err
	}
	aligned := AlignTick(s.CurrentTickID, s.TickSpacing)
	var columns []Column
	var totalWeight uint64
	for _, column := range s.Columns {
		var onSide bool
		switch {
		case params.IsAsk:
			onSide = column.LowerID > s.CurrentTickID
		case params.IncludeActiveTick:
			onSide = column.LowerID <= aligned
		default:
			onSide = column.LowerID < aligned
		}
		if onSide && column.Weight > 0 {
			columns = append(columns, column)
			totalWeight += uint64(column.Weight)
		}
	}
	if len(columns) == 0 || len(columns) > MaxLimitOrderTicks {
		return nil, fmt.Errorf("%w: the shape has %d columns on the side of the order, not 1 to %d",
			ErrInvalidParameter, len(columns), MaxLimitOrderTicks)
	}
	unit := params.UnitAmount
	if unit == 0 {
		if unit = params.TotalAmount / totalWeight; unit == 0 {
			return nil, fmt.Errorf("%w: total amount %d is below the total weight %d",
				ErrInvalidParameter, params.TotalAmount, totalWeight)
		}
	}
	if unit > math.MaxUint64/totalWeight {
		return nil, ErrMathOverflow
	}
	ticks := make([]OrderTick, len(columns))
	for i, column := range columns {
		tickID := column.LowerID
		if params.Relative {
			tickID = (tickID - aligned) / int32(s.TickSpacing)
		}
		ticks[i] = OrderTick{TickID: tickID, Amount: unit * uint64(column.Weight)}
	}
	return ticks, nil
}

// RelativeBand returns the band of a relative limit order: the current tick,
// aligned down to the tick spacing, give or take slippageTicks, which is a
// multiple of the spacing.
func RelativeBand(currentTickID int32, tickSpacing uint16, slippageTicks int32) (TickBand, error) {
	if err := checkTickSpacing(tickSpacing); err != nil {
		return TickBand{}, err
	}
	if slippageTicks < 0 || slippageTicks%int32(tickSpacing) != 0 {
		return TickBand{}, fmt.Errorf("%w: slippage of %d ticks with tick spacing %d",
			ErrInvalidParameter, slippageTicks, tickSpacing)
	}
	aligned := int64(floorDiv(currentTickID, int32(tickSpacing))) * int64(tickSpacing)
	lowest, highest := aligned-int64(slippageTicks), aligned+int64(slippageTicks)
	if lowest < math.MinInt32 || highest > math.MaxInt32 {
		return TickBand{}, fmt.Errorf("%w: slippage of %d ticks leaves the range of a tick",
			ErrInvalidParameter, slippageTicks)
	}
	return TickBand{MinID: int32(lowest), MaxID: int32(highest)}, nil
}
