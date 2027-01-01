package dlmmpro

import (
	"fmt"
	"math/big"
)

// PriceFromSqrtPrice returns the price of a whole token X in whole tokens Y.
func PriceFromSqrtPrice(sqrtPrice *big.Int, decimalsX, decimalsY uint8) *big.Rat {
	price := new(big.Rat).SetFrac(new(big.Int).Mul(sqrtPrice, sqrtPrice), oneQ128)
	return price.Mul(price, decimalScale(decimalsX, decimalsY))
}

// SqrtPriceFromPrice returns the Q64.64 square root of a price of a whole token
// X in whole tokens Y, rounded down. It does not check that a pool can have the
// price.
func SqrtPriceFromPrice(price *big.Rat, decimalsX, decimalsY uint8) (*big.Int, error) {
	if price == nil || price.Sign() <= 0 {
		return nil, fmt.Errorf("%w: price is not positive", ErrInvalidParameter)
	}
	raw := new(big.Rat).Quo(price, decimalScale(decimalsX, decimalsY))
	scaled := mulDiv(raw.Num(), oneQ128, raw.Denom(), roundDown)
	return scaled.Sqrt(scaled), nil
}

// TickPrice returns the price at a tick of a whole token X in whole tokens Y.
func TickPrice(tickID int32, decimalsX, decimalsY uint8) (*big.Rat, error) {
	sqrtPrice, err := SqrtPriceAtTick(tickID)
	if err != nil {
		return nil, err
	}
	return PriceFromSqrtPrice(sqrtPrice, decimalsX, decimalsY), nil
}

// decimalScale returns 10^(decimalsX - decimalsY).
func decimalScale(decimalsX, decimalsY uint8) *big.Rat {
	powerOf10 := func(decimals uint8) *big.Int {
		return new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(decimals)), nil)
	}
	return new(big.Rat).SetFrac(powerOf10(decimalsX), powerOf10(decimalsY))
}
