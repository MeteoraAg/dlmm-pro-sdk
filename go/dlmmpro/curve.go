package dlmmpro

import (
	"fmt"
	"math/big"
)

// PoolPrice is where the price of a pool is.
type PoolPrice struct {
	// SqrtPrice is Q64.64.
	SqrtPrice *big.Int
	// TickID is the highest tick whose liquidity is in use. It is one below the
	// tick of the price when the price came down to that tick.
	TickID int32
}

// Price returns the current price of the pool.
func (p Pool) Price() PoolPrice {
	return PoolPrice{SqrtPrice: p.Data.SqrtPrice.BigInt(), TickID: p.Data.TickCurrentId}
}

// PriceAt returns the price of a pool that is created at a Q64.64 sqrt price.
func PriceAt(sqrtPrice *big.Int) (PoolPrice, error) {
	tickID, err := TickAtSqrtPrice(sqrtPrice)
	return PoolPrice{SqrtPrice: sqrtPrice, TickID: tickID}, err
}

// LiquidityFromAmounts returns the most liquidity that amounts can pay for in a
// range. The amounts are what arrives in the pool, after transfer fees.
func LiquidityFromAmounts(price PoolPrice, r TickRange, amountX, amountY uint64) (*big.Int, error) {
	if _, err := toU128("sqrt price", price.SqrtPrice); err != nil {
		return nil, err
	}
	lower, upper, err := r.sqrtPrices()
	if err != nil {
		return nil, err
	}
	var liquidity *big.Int
	switch {
	case price.TickID < r.LowerID:
		liquidity = liquidityFromX(lower, upper, amountX)
	case price.TickID >= r.UpperID:
		liquidity = liquidityFromY(lower, upper, amountY)
	case price.SqrtPrice.Cmp(lower) <= 0:
		liquidity = liquidityFromX(price.SqrtPrice, upper, amountX)
	case price.SqrtPrice.Cmp(upper) >= 0:
		liquidity = liquidityFromY(lower, price.SqrtPrice, amountY)
	default:
		liquidity = minBig(
			liquidityFromX(price.SqrtPrice, upper, amountX),
			liquidityFromY(lower, price.SqrtPrice, amountY),
		)
	}
	if liquidity.Sign() == 0 {
		return nil, fmt.Errorf("%w: the amounts are too small for range %d to %d", ErrInvalidParameter, r.LowerID, r.UpperID)
	}
	return liquidity, nil
}

// DepositAmounts returns what the pool has to receive for liquidity in a range.
func DepositAmounts(price PoolPrice, r TickRange, liquidity *big.Int) (amountX, amountY uint64, err error) {
	return rangeAmounts(price, r, liquidity, roundUp)
}

// WithdrawAmounts returns what the pool pays out for liquidity in a range.
func WithdrawAmounts(price PoolPrice, r TickRange, liquidity *big.Int) (amountX, amountY uint64, err error) {
	return rangeAmounts(price, r, liquidity, roundDown)
}

func rangeAmounts(price PoolPrice, r TickRange, liquidity *big.Int, rounding rounding) (amountX, amountY uint64, err error) {
	if _, err := toU128("liquidity", liquidity); err != nil {
		return 0, 0, err
	}
	if _, err := toU128("sqrt price", price.SqrtPrice); err != nil {
		return 0, 0, err
	}
	lower, upper, err := r.sqrtPrices()
	if err != nil {
		return 0, 0, err
	}
	// Token X covers the range above the price and token Y the range below it.
	middle := price.SqrtPrice
	if price.TickID < r.LowerID {
		middle = lower
	} else if price.TickID >= r.UpperID {
		middle = upper
	}
	if middle.Cmp(lower) < 0 || middle.Cmp(upper) > 0 {
		return 0, 0, fmt.Errorf("%w: the tick and the sqrt price do not match", ErrInvalidParameter)
	}
	if amountX, err = toU64(amountXBetween(middle, upper, liquidity, rounding)); err != nil {
		return 0, 0, err
	}
	amountY, err = toU64(amountYBetween(lower, middle, liquidity, rounding))
	return amountX, amountY, err
}

func (r TickRange) sqrtPrices() (lower, upper *big.Int, err error) {
	if r.LowerID >= r.UpperID {
		return nil, nil, fmt.Errorf("%w: range %d to %d", ErrInvalidParameter, r.LowerID, r.UpperID)
	}
	if lower, err = SqrtPriceAtTick(r.LowerID); err != nil {
		return nil, nil, err
	}
	upper, err = SqrtPriceAtTick(r.UpperID)
	return lower, upper, err
}

// amountXBetween returns L * 2^64 * (upper - lower) / (lower * upper).
func amountXBetween(lower, upper, liquidity *big.Int, r rounding) *big.Int {
	width := new(big.Int).Sub(upper, lower)
	return mulDiv(width.Lsh(width, 64), liquidity, new(big.Int).Mul(lower, upper), r)
}

// amountYBetween returns L * (upper - lower) / 2^64.
func amountYBetween(lower, upper, liquidity *big.Int, r rounding) *big.Int {
	return mulDiv(liquidity, new(big.Int).Sub(upper, lower), oneQ64, r)
}

// liquidityFromX returns amount * lower * upper / (upper - lower) / 2^64.
func liquidityFromX(lower, upper *big.Int, amount uint64) *big.Int {
	width := new(big.Int).Sub(upper, lower)
	liquidity := mulDiv(bigU64(amount), new(big.Int).Mul(lower, upper), width, roundDown)
	return liquidity.Rsh(liquidity, 64)
}

// liquidityFromY returns amount * 2^64 / (upper - lower).
func liquidityFromY(lower, upper *big.Int, amount uint64) *big.Int {
	return mulDiv(bigU64(amount), oneQ64, new(big.Int).Sub(upper, lower), roundDown)
}

// nextSqrtPrice returns the price after amountIn moved it against liquidity,
// which is not 0.
func nextSqrtPrice(sqrtPrice, liquidity *big.Int, amountIn uint64, swapForY bool) *big.Int {
	if swapForY {
		// L * P / (L + in * P)
		shifted := new(big.Int).Lsh(liquidity, 64)
		denominator := new(big.Int).Mul(bigU64(amountIn), sqrtPrice)
		return mulDiv(shifted, sqrtPrice, denominator.Add(denominator, shifted), roundUp)
	}
	// P + in / L
	next := mulDiv(bigU64(amountIn), oneQ64, liquidity, roundDown)
	return minBig(next.Add(next, sqrtPrice), maxU128)
}
