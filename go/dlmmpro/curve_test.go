package dlmmpro_test

import (
	"errors"
	"math/big"
	"testing"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
)

type amountsVector struct {
	Error bool
	X, Y  string
}

func TestDepositsMatchTypeScript(t *testing.T) {
	vectors := readVectors[struct {
		Liquidity []struct {
			Lower, Upper, Tick    int32
			Sqrt, X, Y, Liquidity string
			FromAmounts           struct {
				Error     bool
				Liquidity string
			}
			Deposit, Withdraw amountsVector
		}
	}](t, "helpers.json")

	for i, v := range vectors.Liquidity {
		price := dlmmpro.PoolPrice{SqrtPrice: parseBig(t, v.Sqrt), TickID: v.Tick}
		r := dlmmpro.TickRange{LowerID: v.Lower, UpperID: v.Upper}

		name := vectorLabel("liquidity from amounts", i)
		liquidity, err := dlmmpro.LiquidityFromAmounts(price, r, parseU64(t, v.X), parseU64(t, v.Y))
		if !checkFailed(t, name, err, v.FromAmounts.Error) && liquidity.String() != v.FromAmounts.Liquidity {
			t.Errorf("%s: got %s, want %s", name, liquidity, v.FromAmounts.Liquidity)
		}

		amount := parseBig(t, v.Liquidity)
		x, y, err := dlmmpro.DepositAmounts(price, r, amount)
		name = vectorLabel("deposit", i)
		if !checkFailed(t, name, err, v.Deposit.Error) && (x != parseU64(t, v.Deposit.X) || y != parseU64(t, v.Deposit.Y)) {
			t.Errorf("%s: got %d and %d, want %s and %s", name, x, y, v.Deposit.X, v.Deposit.Y)
		}
		x, y, err = dlmmpro.WithdrawAmounts(price, r, amount)
		name = vectorLabel("withdrawal", i)
		if !checkFailed(t, name, err, v.Withdraw.Error) && (x != parseU64(t, v.Withdraw.X) || y != parseU64(t, v.Withdraw.Y)) {
			t.Errorf("%s: got %d and %d, want %s and %s", name, x, y, v.Withdraw.X, v.Withdraw.Y)
		}
	}
}

func TestDepositsNeedPrice(t *testing.T) {
	r := dlmmpro.TickRange{LowerID: -10, UpperID: 10}
	_, liquidityErr := dlmmpro.LiquidityFromAmounts(dlmmpro.PoolPrice{}, r, 1, 1)
	_, _, amountsErr := dlmmpro.DepositAmounts(dlmmpro.PoolPrice{}, r, big.NewInt(1))
	for _, err := range []error{liquidityErr, amountsErr} {
		if !errors.Is(err, dlmmpro.ErrInvalidParameter) {
			t.Errorf("error %v", err)
		}
	}
}
