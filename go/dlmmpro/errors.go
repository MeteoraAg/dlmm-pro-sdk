package dlmmpro

import "errors"

var (
	ErrAccountNotFound       = errors.New("account not found")
	ErrInvalidParameter      = errors.New("invalid parameter")
	ErrSwapDisabled          = errors.New("swap is disabled")
	ErrInsufficientLiquidity = errors.New("insufficient liquidity")
	ErrNothingFilled         = errors.New("nothing is filled")
	ErrNothingToClaim        = errors.New("nothing to claim")
	ErrMathOverflow          = errors.New("math overflow")
)
