package dlmmpro_test

import (
	"errors"
	"slices"
	"strconv"
	"testing"

	token2022 "github.com/gagliardetto/solana-go/programs/token-2022"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
)

func columnRows(columns []dlmmpro.Column) [][3]int32 {
	rows := make([][3]int32, len(columns))
	for i, c := range columns {
		rows[i] = [3]int32{c.LowerID, int32(c.Weight), int32(c.Side)}
	}
	return rows
}

func TestShapesMatchTypeScript(t *testing.T) {
	vectors := readVectors[struct {
		Shapes []struct {
			Strategy  dlmmpro.Strategy
			Layout    dlmmpro.Layout
			Spacing   uint16
			Min, Max  int32
			Current   int32
			MaxRanges int
			Weights   [][2]int64
			Want      struct {
				Error   bool
				Columns [][3]int32
				Ranges  [][3]int32
			}
		}
	}](t, "helpers.json")

	for i, v := range vectors.Shapes {
		name := vectorLabel("shape", i)
		shape, err := dlmmpro.BuildShape(dlmmpro.ShapeParams{
			Strategy:      v.Strategy,
			MinTickID:     v.Min,
			MaxTickID:     v.Max,
			TickSpacing:   v.Spacing,
			CurrentTickID: v.Current,
			Weights:       tickWeights(v.Weights),
			Layout:        v.Layout,
			MaxRanges:     v.MaxRanges,
		})
		if checkFailed(t, name, err, v.Want.Error) {
			continue
		}
		if got := columnRows(shape.Columns); !slices.Equal(got, v.Want.Columns) {
			t.Errorf("%s: columns %v, want %v", name, got, v.Want.Columns)
		}
		if got := rangeRows(shape.Ranges); !slices.Equal(got, v.Want.Ranges) {
			t.Errorf("%s: ranges %v, want %v", name, got, v.Want.Ranges)
		}
		for _, c := range shape.Columns {
			if c.UpperID != c.LowerID+int32(v.Spacing) {
				t.Errorf("%s: column %d ends at %d", name, c.LowerID, c.UpperID)
			}
		}
	}
}

func TestShapeRejectsUnknownOptions(t *testing.T) {
	valid := dlmmpro.ShapeParams{MinTickID: 0, MaxTickID: 10, TickSpacing: 10}
	if _, err := dlmmpro.BuildShape(valid); err != nil {
		t.Fatal(err)
	}
	for name, change := range map[string]func(*dlmmpro.ShapeParams){
		"strategy":   func(p *dlmmpro.ShapeParams) { p.Strategy = dlmmpro.StrategyWave + 1 },
		"layout":     func(p *dlmmpro.ShapeParams) { p.Layout = dlmmpro.LayoutHorizontal + 1 },
		"max ranges": func(p *dlmmpro.ShapeParams) { p.MaxRanges = -1 },
		"spacing":    func(p *dlmmpro.ShapeParams) { p.TickSpacing = 0 },
	} {
		params := valid
		change(&params)
		if _, err := dlmmpro.BuildShape(params); !errors.Is(err, dlmmpro.ErrInvalidParameter) {
			t.Errorf("%s: got %v", name, err)
		}
	}
}

func TestOrderTicksMatchTypeScript(t *testing.T) {
	vectors := readVectors[struct {
		Orders []struct {
			Current                      int32
			Spacing                      uint16
			Columns                      [][3]int32
			Ask, Relative, IncludeActive bool
			Unit, Total                  string
			Want                         struct {
				Error bool
				Ticks [][2]any
			}
		}
	}](t, "helpers.json")

	for i, v := range vectors.Orders {
		name := vectorLabel("order", i)
		shape := dlmmpro.Shape{TickSpacing: v.Spacing, CurrentTickID: v.Current}
		for _, row := range v.Columns {
			shape.Columns = append(shape.Columns, dlmmpro.Column{
				TickRange: dlmmpro.TickRange{LowerID: row[0], UpperID: row[0] + int32(v.Spacing)},
				Weight:    uint8(row[1]),
				Side:      dlmmpro.Side(row[2]),
			})
		}
		ticks, err := shape.OrderTicks(dlmmpro.ShapeOrderParams{
			IsAsk:             v.Ask,
			UnitAmount:        parseU64(t, v.Unit),
			TotalAmount:       parseU64(t, v.Total),
			Relative:          v.Relative,
			IncludeActiveTick: v.IncludeActive,
		})
		if checkFailed(t, name, err, v.Want.Error) {
			continue
		}
		want := make([]dlmmpro.OrderTick, len(v.Want.Ticks))
		for j, row := range v.Want.Ticks {
			want[j] = dlmmpro.OrderTick{TickID: int32(row[0].(float64)), Amount: parseU64(t, row[1].(string))}
		}
		if !slices.Equal(ticks, want) {
			t.Errorf("%s: got %v, want %v", name, ticks, want)
		}
	}
}

func TestOrderTicksTakesOneAmount(t *testing.T) {
	shape, err := dlmmpro.BuildShape(dlmmpro.ShapeParams{MinTickID: 10, MaxTickID: 50, TickSpacing: 10})
	if err != nil {
		t.Fatal(err)
	}
	for _, params := range []dlmmpro.ShapeOrderParams{{IsAsk: true}, {IsAsk: true, UnitAmount: 1, TotalAmount: 10}} {
		if _, err := shape.OrderTicks(params); !errors.Is(err, dlmmpro.ErrInvalidParameter) {
			t.Errorf("%+v: got %v", params, err)
		}
	}
}

func TestRelativeBandMatchesTypeScript(t *testing.T) {
	vectors := readVectors[struct {
		Bands []struct {
			Current, Slippage int32
			Spacing           uint16
			Want              struct {
				Error    bool
				Min, Max int32
			}
		}
	}](t, "helpers.json")

	for i, v := range vectors.Bands {
		name := vectorLabel("band", i)
		band, err := dlmmpro.RelativeBand(v.Current, v.Spacing, v.Slippage)
		if !checkFailed(t, name, err, v.Want.Error) && band != (dlmmpro.TickBand{MinID: v.Want.Min, MaxID: v.Want.Max}) {
			t.Errorf("%s: got %+v, want %+v", name, band, v.Want)
		}
	}
}

func TestMultiplierMatchesTypeScript(t *testing.T) {
	vectors := readVectors[struct {
		Multipliers []struct {
			Spacing    uint16
			Ranges     [][3]int32
			Tick       int32
			Sqrt, X, Y string
			Fees       [2][2]any
			Multiplier string
			Amounts    struct {
				Error  bool
				Ranges [][3]string
			}
			Want struct {
				Error      bool
				Multiplier string
			}
		}
	}](t, "helpers.json")

	for i, v := range vectors.Multipliers {
		price := dlmmpro.PoolPrice{SqrtPrice: parseBig(t, v.Sqrt), TickID: v.Tick}
		ranges := make([]dlmmpro.WeightedRange, len(v.Ranges))
		for j, row := range v.Ranges {
			ranges[j] = dlmmpro.WeightedRange{
				TickRange: dlmmpro.TickRange{LowerID: row[0], UpperID: row[1]},
				Weight:    uint8(row[2]),
			}
		}
		fee := func(row [2]any) token2022.TransferFee {
			return token2022.TransferFee{TransferFeeBasisPoints: uint16(row[0].(float64)), MaximumFee: parseU64(t, row[1].(string))}
		}

		name := vectorLabel("multiplier", i)
		multiplier, err := dlmmpro.MultiplierFromAmounts(price, v.Spacing, ranges, parseU64(t, v.X), parseU64(t, v.Y),
			dlmmpro.TransferFees{TokenX: fee(v.Fees[0]), TokenY: fee(v.Fees[1])})
		if !checkFailed(t, name, err, v.Want.Error) && multiplier.String() != v.Want.Multiplier {
			t.Errorf("%s: got %s, want %s", name, multiplier, v.Want.Multiplier)
		}

		name = vectorLabel("shape amounts", i)
		amounts, err := dlmmpro.ShapeAmounts(price, ranges, parseBig(t, v.Multiplier))
		if checkFailed(t, name, err, v.Amounts.Error) {
			continue
		}
		got := make([][3]string, len(amounts))
		for j, a := range amounts {
			got[j] = [3]string{a.Liquidity.String(), strconv.FormatUint(a.AmountX, 10), strconv.FormatUint(a.AmountY, 10)}
			if a.TickRange != ranges[j].TickRange {
				t.Errorf("%s: range %d is %+v", name, j, a.TickRange)
			}
		}
		if !slices.Equal(got, v.Amounts.Ranges) {
			t.Errorf("%s: got %v, want %v", name, got, v.Amounts.Ranges)
		}
	}
}
