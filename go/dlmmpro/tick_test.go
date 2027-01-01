package dlmmpro_test

import (
	"math/big"
	"testing"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
)

type tickVectors struct {
	Prices []struct {
		Tick      int32
		SqrtPrice string
		// At is the tick one below the sqrt price, at it and one above. nil is
		// for a price outside the ticks.
		At []*int32
	}
	// Aligned rows are a tick, a tick spacing, the tick array index, the aligned
	// tick and 1 for a usable tick.
	Aligned [][5]int32
}

func TestTickMathMatchesTypeScript(t *testing.T) {
	vectors := readVectors[quoteVectors](t, "quotes.json").Ticks
	for _, v := range vectors.Prices {
		got, err := dlmmpro.SqrtPriceAtTick(v.Tick)
		if v.SqrtPrice == "" {
			if err == nil {
				t.Errorf("sqrt price at tick %d: %s, want an error", v.Tick, got)
			}
			continue
		}
		if err != nil || got.String() != v.SqrtPrice {
			t.Errorf("sqrt price at tick %d: %v, %v, want %s", v.Tick, got, err, v.SqrtPrice)
			continue
		}
		for i, want := range v.At {
			price := new(big.Int).Add(got, big.NewInt(int64(i-1)))
			tick, err := dlmmpro.TickAtSqrtPrice(price)
			if (err != nil) != (want == nil) || want != nil && tick != *want {
				t.Errorf("tick at sqrt price %s: %d, %v, want %s", price, tick, err, show(want))
			}
		}
	}
	for _, v := range vectors.Aligned {
		tick, spacing := v[0], uint16(v[1])
		index := dlmmpro.TickArrayIndex(tick, spacing)
		aligned := dlmmpro.AlignTick(tick, spacing)
		usable := dlmmpro.IsUsableTick(tick, spacing)
		if index != v[2] || aligned != v[3] || usable != (v[4] == 1) {
			t.Errorf("tick %d with spacing %d: array %d, aligned %d, usable %t, want %v", tick, spacing, index, aligned, usable, v[2:])
		}
	}
}
