package dlmmpro

import (
	"errors"
	"fmt"
	"math/big"
	"math/bits"
)

// swapWalk is a swap on its way through the ticks of a pool.
type swapWalk struct {
	swapForY, feesOnInput bool
	// protocolFeeBps is the protocol's share of the fee on a fill from
	// positions.
	protocolFeeBps uint64

	// sqrtPrice and liquidity are replaced, never changed in place.
	sqrtPrice, liquidity *big.Int
	tickID               int32
	// amountIn arrived in the pool, and amountLeft of it is not used yet.
	amountIn, amountLeft uint64
	amountOut            uint64
	fees                 swapFees
	tickArrays           []int32
}

// swapFees is the trading fee of a swap, by where it came from and who gets it.
type swapFees struct {
	liquidity, order                     uint64
	protocolOnLiquidity, protocolOnOrder uint64
}

// walkSwap moves the price through the tick arrays of the state until the input
// is used up, or they end, or the price reaches tickIDLimit. It also returns the
// transfer fee on the input.
func walkSwap(params QuoteParams, tickIDLimit *int32) (*swapWalk, uint64, error) {
	state, pool := params.State, params.State.Pool
	amountIn, transferFee, err := takeTransferFee(state.transferFeeIn(), params.AmountIn)
	if err != nil {
		return nil, 0, err
	}
	if amountIn == 0 {
		return nil, 0, fmt.Errorf("%w: nothing of amount in %d arrives", ErrInvalidParameter, params.AmountIn)
	}
	from, err := currentTickArray(pool)
	if err != nil {
		return nil, 0, err
	}
	first, found, err := nextTickArray(pool, state.BitmapExtension, state.SwapForY, from)
	if err != nil {
		return nil, 0, err
	}
	// Without liquidity ahead, only a move to the tick id limit is left.
	if !found && tickIDLimit == nil {
		return nil, 0, fmt.Errorf("%w: none in the direction of the swap", ErrInsufficientLiquidity)
	}

	var arrays []TickArray
	if found {
		if arrays, err = crossedTickArrays(state, first); err != nil {
			return nil, 0, err
		}
	}

	feeNumerator, err := TradingFeeNumerator(pool, state.Clock)
	if err != nil {
		return nil, 0, err
	}
	walk := &swapWalk{
		swapForY:       state.SwapForY,
		feesOnInput:    !state.SwapForY && CollectFeeMode(pool.Data.CollectFeeMode) == CollectFeeModeOnlyY,
		protocolFeeBps: ProtocolFeeBps,
		sqrtPrice:      pool.Data.SqrtPrice.BigInt(),
		liquidity:      pool.Data.Liquidity.BigInt(),
		tickID:         pool.Data.TickCurrentId,
		amountIn:       amountIn,
		amountLeft:     amountIn,
	}
	if PoolType(pool.Data.PoolType) == PoolTypeLaunchPool {
		walk.protocolFeeBps = LaunchPoolProtocolFeeBps
	}
	if err := walk.cross(arrays, pool.Data.TickCurrentId, tickIDLimit, feeNumerator); err != nil {
		return nil, 0, err
	}
	if tickIDLimit == nil || walk.amountLeft == 0 || !isAhead(walk.swapForY, *tickIDLimit, walk.tickID) {
		return walk, transferFee, nil
	}

	// The loop stops on initialized ticks only. The rest of the way to the limit
	// is safe to go when every tick array with liquidity up to there was loaded.
	// That includes the one of the limit, as the bitmap does not tell where in it
	// the ticks are.
	next, more := first, found
	if len(arrays) > 0 {
		last := arrays[len(arrays)-1].Data.TickIndex
		next, more, err = nextTickArray(pool, state.BitmapExtension, state.SwapForY, last+swapStep(state.SwapForY))
		if err != nil {
			return nil, 0, err
		}
	}
	if !more || isPast(walk.swapForY, next, TickArrayIndex(*tickIDLimit, pool.Data.TickSpacing)) {
		if err := walk.moveTo(*tickIDLimit, feeNumerator); err != nil {
			return nil, 0, err
		}
	}
	return walk, transferFee, nil
}

// crossedTickArrays picks from the state the tick arrays that the swap goes
// through, starting with the one at index.
func crossedTickArrays(state SwapState, index int32) ([]TickArray, error) {
	var arrays []TickArray
	for i, array := range state.TickArrays {
		if array.Data.TickIndex != index {
			continue
		}
		if array.Data.Pool != state.Pool.Address {
			return nil, fmt.Errorf("%w: tick array %s is of another pool", ErrInvalidParameter, array.Address)
		}
		arrays = append(arrays, array)
		if i == len(state.TickArrays)-1 {
			break
		}
		next, found, err := nextTickArray(state.Pool, state.BitmapExtension, state.SwapForY, index+swapStep(state.SwapForY))
		if err != nil {
			return nil, err
		}
		if !found {
			break
		}
		index = next
	}
	return arrays, nil
}

// cross fills at the ticks of arrays that are ahead of currentTickID.
func (w *swapWalk) cross(arrays []TickArray, currentTickID int32, tickIDLimit *int32, feeNumerator uint64) error {
	for _, array := range arrays {
		w.tickArrays = append(w.tickArrays, array.Data.TickIndex)
		for i := range array.Ticks {
			tick := &array.Ticks[i]
			if w.swapForY {
				tick = &array.Ticks[len(array.Ticks)-1-i]
			}
			if !isAhead(w.swapForY, tick.ID, currentTickID) {
				continue
			}
			if tickIDLimit != nil && isPast(w.swapForY, tick.ID, *tickIDLimit) {
				return nil
			}
			if tick.LiquidityGross.BigInt().Sign() == 0 && tick.OpenOrderAmount == 0 && tick.ProcessedOrderRemainingAmount == 0 {
				continue
			}
			if err := w.fill(*tick, tick.SqrtPrice.BigInt(), feeNumerator); err != nil {
				return err
			}
			if w.amountLeft == 0 {
				return nil
			}
		}
	}
	return nil
}

// isAhead tells if a swap from currentTickID still has to cross tickID.
func isAhead(swapForY bool, tickID, currentTickID int32) bool {
	if swapForY {
		return tickID <= currentTickID
	}
	return tickID > currentTickID
}

// moveTo takes the price to a tick that holds nothing.
func (w *swapWalk) moveTo(tickID int32, feeNumerator uint64) error {
	sqrtPrice, err := SqrtPriceAtTick(tickID)
	if err != nil {
		return err
	}
	// Nothing is filled on the way, so it is free. A fee on the input that rounds
	// up to all that is left would otherwise be charged for nothing.
	if w.liquidity.Sign() == 0 || w.sqrtPrice.Cmp(sqrtPrice) == 0 {
		feeNumerator = 0
	}
	return w.fill(Tick{ID: tickID}, sqrtPrice, feeNumerator)
}

// fill swaps towards a tick at the target sqrt price, through the liquidity up to
// it and then through its limit orders. The price stays where the input ran out.
func (w *swapWalk) fill(tick Tick, target *big.Int, feeNumerator uint64) error {
	var fee uint64
	var err error
	available := w.amountLeft
	if w.feesOnInput {
		if fee, err = mulDivU64(available, feeNumerator, FeeDenominator, roundUp); err != nil {
			return err
		}
		if available, err = subU64(available, fee); err != nil {
			return err
		}
	}

	liquidityIn, liquidityOut, sqrtPrice, err := w.fillLiquidity(target, available)
	if err != nil {
		return err
	}
	orderIn, orderOut, err := w.fillOrders(tick, target, available-liquidityIn)
	if err != nil {
		return err
	}
	filledIn := liquidityIn + orderIn
	filledOut, err := addU64(liquidityOut, orderOut)
	if err != nil {
		return err
	}

	used := w.amountLeft
	if filledIn < available {
		used = filledIn
		if w.feesOnInput {
			if used, err = mulDivU64(filledIn, FeeDenominator, FeeDenominator-feeNumerator, roundUp); err != nil {
				return err
			}
			fee = used - filledIn
		}
	}
	out := filledOut
	liquidityShare, total := liquidityIn, filledIn
	if !w.feesOnInput {
		liquidityShare, total = liquidityOut, filledOut
		if fee, err = mulDivU64(filledOut, feeNumerator, FeeDenominator, roundUp); err != nil {
			return err
		}
		if out, err = subU64(filledOut, fee); err != nil {
			return err
		}
	}
	if w.amountLeft, err = subU64(w.amountLeft, used); err != nil {
		return err
	}
	if w.amountOut, err = addU64(w.amountOut, out); err != nil {
		return err
	}
	if err := w.fees.add(fee, liquidityShare, total, orderOut > 0, w.protocolFeeBps); err != nil {
		return err
	}
	return w.move(tick, target, sqrtPrice, orderOut)
}

// move sets the price, tick and liquidity after a fill towards tick that ended
// at sqrtPrice.
func (w *swapWalk) move(tick Tick, target, sqrtPrice *big.Int, orderOut uint64) error {
	if sqrtPrice.Cmp(target) != 0 {
		// A price that did not move keeps its tick: it does not tell from which
		// side the tick was reached.
		if sqrtPrice.Cmp(w.sqrtPrice) == 0 {
			return nil
		}
		tickID, err := TickAtSqrtPrice(sqrtPrice)
		if err != nil {
			return err
		}
		w.sqrtPrice = sqrtPrice
		if w.swapForY {
			w.tickID = max(tickID, tick.ID)
		} else {
			w.tickID = min(tickID, tick.ID-1)
		}
		return nil
	}

	w.sqrtPrice = target
	if w.amountLeft == 0 {
		orders, err := addU64(tick.OpenOrderAmount, tick.ProcessedOrderRemainingAmount)
		if err != nil {
			return err
		}
		// Stop on the tick without crossing it, so that the next swap this way
		// still fills its limit orders.
		if orders > orderOut {
			w.tickID = tick.ID
			if !w.swapForY {
				w.tickID--
			}
			return nil
		}
	}
	net := tick.LiquidityNet.BigInt()
	w.tickID = tick.ID
	if w.swapForY {
		net.Neg(net)
		w.tickID--
	}
	liquidity := net.Add(net, w.liquidity)
	if liquidity.Sign() < 0 || liquidity.Cmp(maxU128) > 0 {
		return fmt.Errorf("%w: liquidity at tick %d", ErrMathOverflow, tick.ID)
	}
	w.liquidity = liquidity
	return nil
}

// fillLiquidity swaps amountIn against the liquidity between the price and
// target. It returns what it used, what it got and the price it reached.
func (w *swapWalk) fillLiquidity(target *big.Int, amountIn uint64) (used, out uint64, sqrtPrice *big.Int, err error) {
	if w.liquidity.Sign() == 0 || target.Cmp(w.sqrtPrice) == 0 {
		return 0, 0, target, nil
	}
	lower, upper, amountInBetween, amountOutBetween := w.sqrtPrice, target, amountYBetween, amountXBetween
	if w.swapForY {
		lower, upper, amountInBetween, amountOutBetween = target, w.sqrtPrice, amountXBetween, amountYBetween
	}
	if lower.Sign() == 0 || lower.Cmp(upper) > 0 {
		return 0, 0, nil, fmt.Errorf("%w: the price and the ticks do not match", ErrMathOverflow)
	}
	used = amountIn
	if whole := amountInBetween(lower, upper, w.liquidity, roundUp); whole.IsUint64() && whole.Uint64() <= amountIn {
		used, sqrtPrice = whole.Uint64(), target
	} else {
		sqrtPrice = nextSqrtPrice(w.sqrtPrice, w.liquidity, amountIn, w.swapForY)
	}
	lower, upper = w.sqrtPrice, sqrtPrice
	if w.swapForY {
		lower, upper = sqrtPrice, w.sqrtPrice
	}
	out, err = toU64(amountOutBetween(lower, upper, w.liquidity, roundDown))
	return used, out, sqrtPrice, err
}

// fillOrders swaps amountIn against the limit orders of a tick that are on the
// other side of the swap. Orders that are already being filled go first.
func (w *swapWalk) fillOrders(tick Tick, sqrtPrice *big.Int, amountIn uint64) (used, out uint64, err error) {
	if amountIn == 0 || w.swapForY == tick.LimitOrderIsAsk {
		return 0, 0, nil
	}
	price := new(big.Int).Mul(sqrtPrice, sqrtPrice)
	for _, amount := range []uint64{tick.ProcessedOrderRemainingAmount, tick.OpenOrderAmount} {
		if amount == 0 {
			continue
		}
		in, filled, err := fillOrder(price, amount, amountIn-used, w.swapForY)
		if err != nil {
			return 0, 0, err
		}
		used += in
		if out, err = addU64(out, filled); err != nil {
			return 0, 0, err
		}
	}
	return used, out, nil
}

// fillOrder buys up to amount of limit orders at a Q128.128 price.
func fillOrder(price *big.Int, amount, amountIn uint64, swapForY bool) (used, out uint64, err error) {
	if price.Sign() == 0 {
		return 0, 0, fmt.Errorf("%w: a tick without a price", ErrMathOverflow)
	}
	var whole *big.Int
	if swapForY {
		whole = div(new(big.Int).Lsh(bigU64(amount), 128), price, roundUp)
	} else {
		whole = mulDiv(price, bigU64(amount), oneQ128, roundUp)
	}
	if whole.IsUint64() && whole.Uint64() <= amountIn {
		return whole.Uint64(), amount, nil
	}
	var part *big.Int
	if swapForY {
		part = mulDiv(price, bigU64(amountIn), oneQ128, roundDown)
	} else {
		part = div(new(big.Int).Lsh(bigU64(amountIn), 128), price, roundDown)
	}
	out, err = toU64(part)
	return amountIn, out, err
}

// add splits the fee of one fill. liquidityShare of total was filled from
// positions and the rest from limit orders.
func (f *swapFees) add(fee, liquidityShare, total uint64, ordersFilled bool, protocolFeeBps uint64) error {
	// A fee that takes the whole input leaves nothing to share it by.
	if total == 0 {
		return accumulate(&f.protocolOnLiquidity, fee)
	}
	fromLiquidity, err := mulDivU64(fee, liquidityShare, total, roundUp)
	if err != nil {
		return err
	}
	fromOrders := fee - fromLiquidity
	protocol := bpsOf(fromLiquidity, protocolFeeBps)
	// Orders that filled for no output pay no maker.
	orderProtocol := fromOrders
	if ordersFilled {
		orderProtocol = bpsOf(fromOrders, LimitOrderProtocolFeeBps)
	}
	return errors.Join(
		accumulate(&f.liquidity, fromLiquidity-protocol),
		accumulate(&f.protocolOnLiquidity, protocol),
		accumulate(&f.order, fromOrders-orderProtocol),
		accumulate(&f.protocolOnOrder, orderProtocol),
	)
}

func accumulate(total *uint64, amount uint64) (err error) {
	*total, err = addU64(*total, amount)
	return err
}

// bpsOf returns a share of at most 100% of amount, rounded down.
func bpsOf(amount, bps uint64) uint64 {
	high, low := bits.Mul64(amount, bps)
	share, _ := bits.Div64(high, low, BasisPointMax)
	return share
}
