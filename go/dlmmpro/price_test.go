package dlmmpro_test

import (
	"errors"
	"math/big"
	"testing"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
)

func TestTickPriceMatchesTypeScript(t *testing.T) {
	vectors := readVectors[struct {
		Prices []struct {
			Tick int32
			X, Y uint8
			Want struct {
				Error   bool
				Raw, UI string
			}
		}
	}](t, "helpers.json")

	for i, v := range vectors.Prices {
		for _, c := range []struct {
			x, y uint8
			want string
		}{{0, 0, v.Want.Raw}, {v.X, v.Y, v.Want.UI}} {
			name := vectorLabel("price", i)
			got, err := dlmmpro.TickPrice(v.Tick, c.x, c.y)
			if checkFailed(t, name, err, v.Want.Error) {
				continue
			}
			want, ok := new(big.Rat).SetString(c.want)
			if !ok {
				t.Fatalf("invalid price %q", c.want)
			}
			// The same to 15 significant digits.
			difference := new(big.Rat).Sub(got, want)
			if difference.Abs(difference).Quo(difference, want).Cmp(big.NewRat(1, 1e15)) > 0 {
				t.Errorf("%s at tick %d: got %s, want %s", name, v.Tick, got.FloatString(20), c.want)
			}
		}
	}
}

func TestSqrtPriceFromPrice(t *testing.T) {
	oneQ64 := new(big.Int).Lsh(big.NewInt(1), 64)
	for _, c := range []struct {
		price *big.Rat
		x, y  uint8
		want  *big.Int
	}{
		{big.NewRat(1, 1), 6, 6, oneQ64},
		{big.NewRat(4, 1), 0, 0, new(big.Int).Lsh(big.NewInt(2), 64)},
		{big.NewRat(100, 1), 8, 6, oneQ64},
	} {
		got, err := dlmmpro.SqrtPriceFromPrice(c.price, c.x, c.y)
		if err != nil || got.Cmp(c.want) != 0 {
			t.Errorf("price %s: got %s, %v, want %s", c.price, got, err, c.want)
		}
		if back := dlmmpro.PriceFromSqrtPrice(got, c.x, c.y); back.Cmp(c.price) != 0 {
			t.Errorf("price %s: came back as %s", c.price, back)
		}
	}
	for _, price := range []*big.Rat{nil, new(big.Rat), big.NewRat(-1, 1)} {
		if _, err := dlmmpro.SqrtPriceFromPrice(price, 6, 6); !errors.Is(err, dlmmpro.ErrInvalidParameter) {
			t.Errorf("price %v: got %v", price, err)
		}
	}
}

func TestRewardAmountMatchesTypeScript(t *testing.T) {
	vectors := readVectors[struct {
		Rewards []struct {
			Emission, Seconds string
			Want              struct {
				Error  bool
				Amount string
			}
		}
	}](t, "helpers.json")

	for i, v := range vectors.Rewards {
		name := vectorLabel("reward", i)
		got, err := dlmmpro.RewardAmount(parseBig(t, v.Emission), parseU64(t, v.Seconds))
		if !checkFailed(t, name, err, v.Want.Error) && got != parseU64(t, v.Want.Amount) {
			t.Errorf("%s: got %d, want %s", name, got, v.Want.Amount)
		}
	}
}
