package dlmmpro_test

import (
	"context"
	"errors"
	"fmt"
	"math/big"
	"reflect"
	"slices"
	"testing"

	bin "github.com/gagliardetto/binary"
	"github.com/gagliardetto/solana-go"
	"github.com/gagliardetto/solana-go/sysvar"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// quoteVectors are results of the TypeScript SDK, from testdata/quotes.ts.
type quoteVectors struct {
	Slot, Timestamp, Epoch uint64 `json:",string"`
	Clock                  []byte
	Markets                []marketVector
	Fees                   []feeVector
	Walks                  []walkVector
	Ticks                  tickVectors
}

// marketVector is the accounts of a pool and quotes of swaps in it.
type marketVector struct {
	Name                          string
	Address                       solana.PublicKey
	Pool, Extension, MintX, MintY []byte
	Arrays                        map[int32][]byte
	Cases                         []swapVector
}

type swapVector struct {
	SwapForY, Partial, Referral, Whitelisted bool
	Slippage                                 uint16
	MaxTickArrays                            int
	Amount                                   uint64 `json:",string"`
	Limit, FetchLimit                        *int32
	Want                                     quoteVector
}

type quoteVector struct {
	Error         string
	AmountIn      uint64 `json:"in,string"`
	AmountOut     uint64 `json:"out,string"`
	MinAmountOut  uint64 `json:"min,string"`
	AmountLeft    uint64 `json:"left,string"`
	TransferIn    uint64 `json:"feeIn,string"`
	TransferOut   uint64 `json:"feeOut,string"`
	LiquidityFee  uint64 `json:"lp,string"`
	LimitOrderFee uint64 `json:"order,string"`
	ProtocolFee   uint64 `json:"protocol,string"`
	ReferralFee   uint64 `json:"referral,string"`
	PartnerFee    uint64 `json:"partner,string"`
	FeesInTokenX  bool   `json:"inX"`
	SqrtPrice     string
	TickID        int32
	Liquidity     string
	TickArrays    []int32 `json:"arrays"`
}

var vectorErrors = map[string]error{
	"parameter": dlmmpro.ErrInvalidParameter,
	"overflow":  dlmmpro.ErrMathOverflow,
	"liquidity": dlmmpro.ErrInsufficientLiquidity,
	"disabled":  dlmmpro.ErrSwapDisabled,
	"nothing":   dlmmpro.ErrNothingFilled,
}

func (m marketVector) rpc(t *testing.T, clock []byte) (*fakeRPC, dlmmpro.Pool) {
	t.Helper()
	fake := &fakeRPC{}
	fake.set(m.Address, dlmmproidl.ProgramID, m.Pool)
	pool, err := dlmmpro.NewClient(fake).FetchPool(context.Background(), m.Address)
	if err != nil {
		t.Fatal(err)
	}
	owner := func(flag uint8) solana.PublicKey {
		if flag == 0 {
			return solana.TokenProgramID
		}
		return solana.Token2022ProgramID
	}
	fake.set(pool.Data.TokenXMint, owner(pool.Data.TokenXFlag), m.MintX)
	fake.set(pool.Data.TokenYMint, owner(pool.Data.TokenYFlag), m.MintY)
	fake.set(solana.SysVarClockPubkey, solana.SystemProgramID, clock)
	if m.Extension != nil {
		address, err := dlmmpro.FindBitmapExtensionAddress(m.Address)
		if err != nil {
			t.Fatal(err)
		}
		fake.set(address, dlmmproidl.ProgramID, m.Extension)
	}
	for index, data := range m.Arrays {
		address, err := dlmmpro.FindTickArrayAddress(m.Address, index)
		if err != nil {
			t.Fatal(err)
		}
		fake.set(address, dlmmproidl.ProgramID, data)
	}
	return fake, pool
}

func TestQuotesMatchTypeScript(t *testing.T) {
	vectors := readVectors[quoteVectors](t, "quotes.json")
	for _, market := range vectors.Markets {
		t.Run(market.Name, func(t *testing.T) {
			fake, pool := market.rpc(t, vectors.Clock)
			client := dlmmpro.NewClient(fake)
			for i, swap := range market.Cases {
				label := fmt.Sprintf("case %d: amount %d, swap for y %t, partial %t, limit %s", i, swap.Amount, swap.SwapForY, swap.Partial, show(swap.Limit))
				fake.batches = nil
				state, err := client.FetchSwapState(context.Background(), dlmmpro.SwapStateParams{
					Pool:          market.Address,
					SwapForY:      swap.SwapForY,
					TickIDLimit:   swap.FetchLimit,
					MaxTickArrays: swap.MaxTickArrays,
				})
				if err != nil {
					checkError(t, label, err, swap.Want.Error)
					continue
				}
				if len(fake.batches) != 2 {
					t.Errorf("%s: %d requests", label, len(fake.batches))
				}
				params := dlmmpro.QuoteParams{
					State:       state,
					AmountIn:    swap.Amount,
					SlippageBps: swap.Slippage,
					HasReferral: swap.Referral,
				}
				if swap.Whitelisted && pool.Activation != nil {
					params.Swapper = pool.Activation.WhitelistedSwap
				}
				before := fmt.Sprintf("%v", state)
				quote := func() (dlmmpro.SwapQuote, error) {
					if swap.Partial {
						return dlmmpro.QuotePartialFill(dlmmpro.PartialFillQuoteParams{QuoteParams: params, TickIDLimit: swap.Limit})
					}
					return dlmmpro.QuoteExactIn(params)
				}
				got, err := quote()
				if fmt.Sprintf("%v", state) != before {
					t.Fatalf("%s: the quote changed the state", label)
				}
				if err != nil || swap.Want.Error != "" {
					checkError(t, label, err, swap.Want.Error)
					continue
				}
				if want := swap.Want.quote(); !reflect.DeepEqual(comparable(got), comparable(want)) {
					t.Errorf("%s:\n%+v, want\n%+v", label, comparable(got), comparable(want))
				}
			}
		})
	}
}

func checkError(t *testing.T, label string, err error, want string) {
	t.Helper()
	if want == "" || !errors.Is(err, vectorErrors[want]) {
		t.Errorf("%s: error %v, want %q", label, err, want)
	}
}

func show(tickID *int32) string {
	if tickID == nil {
		return "none"
	}
	return fmt.Sprint(*tickID)
}

func (v quoteVector) quote() dlmmpro.SwapQuote {
	sqrtPrice, _ := new(big.Int).SetString(v.SqrtPrice, 10)
	liquidity := new(big.Int)
	if v.Liquidity != "" {
		liquidity.SetString(v.Liquidity, 10)
	}
	return dlmmpro.SwapQuote{
		AmountIn: v.AmountIn, AmountOut: v.AmountOut, MinAmountOut: v.MinAmountOut, AmountLeft: v.AmountLeft,
		TransferFeeIn: v.TransferIn, TransferFeeOut: v.TransferOut,
		LiquidityFee: v.LiquidityFee, LimitOrderFee: v.LimitOrderFee, ProtocolFee: v.ProtocolFee,
		ReferralFee: v.ReferralFee, PartnerFee: v.PartnerFee, FeesInTokenX: v.FeesInTokenX,
		SqrtPrice: sqrtPrice, TickID: v.TickID, Liquidity: liquidity, TickArrays: v.TickArrays,
	}
}

// comparable is a quote with its big numbers as text.
func comparable(q dlmmpro.SwapQuote) any {
	sqrtPrice, liquidity, arrays := q.SqrtPrice.String(), q.Liquidity.String(), fmt.Sprint(q.TickArrays)
	q.SqrtPrice, q.Liquidity, q.TickArrays = nil, nil, nil
	return struct {
		dlmmpro.SwapQuote
		SqrtPriceText, LiquidityText, Arrays string
	}{q, sqrtPrice, liquidity, arrays}
}

type feeVector struct {
	Mode    uint8
	Data    []byte
	Dynamic struct {
		MaxVolatilityAccumulator, VariableFeeControl uint32
		FilterPeriod, DecayPeriod, ReductionFactor   uint16
		MinDeltaTickForSignificantSwap               uint16
		Initialized                                  uint8
	}
	SqrtPriceReference    string
	LastSignificantSwap   uint64 `json:",string"`
	LastReference         uint64 `json:",string"`
	VolatilityAccumulator uint32
	VolatilityReference   uint32
	InitSqrtPrice         string
	SqrtPrice             string
	ActivationType        uint8
	ActivationPoint       uint64 `json:",string"`
	Want                  uint64 `json:",string"`
}

func u128(t *testing.T, s string) bin.Uint128 {
	t.Helper()
	x, ok := new(big.Int).SetString(s, 10)
	if !ok {
		t.Fatalf("%q is not a number", s)
	}
	return bin.Uint128{Lo: x.Uint64(), Hi: new(big.Int).Rsh(x, 64).Uint64()}
}

func TestTradingFeeNumeratorMatchesTypeScript(t *testing.T) {
	vectors := readVectors[quoteVectors](t, "quotes.json")
	clock := sysvar.Clock{Slot: vectors.Slot, UnixTimestamp: int64(vectors.Timestamp), Epoch: vectors.Epoch}
	for i, v := range vectors.Fees {
		var pool dlmmpro.Pool
		pool.Data.FeeConfig.BaseFee = dlmmproidl.BaseFeeConfig{BaseFeeMode: v.Mode, Data: [31]uint8(v.Data)}
		pool.Data.FeeConfig.DynamicFee = dlmmproidl.DynamicFeeConfig{
			MaxVolatilityAccumulator: v.Dynamic.MaxVolatilityAccumulator,
			VariableFeeControl:       v.Dynamic.VariableFeeControl,
			FilterPeriod:             v.Dynamic.FilterPeriod,
			DecayPeriod:              v.Dynamic.DecayPeriod,
			ReductionFactor:          v.Dynamic.ReductionFactor,
			Initialized:              v.Dynamic.Initialized,
		}
		pool.Data.VariableFee = dlmmproidl.VariableFee{
			SqrtPriceReference:           u128(t, v.SqrtPriceReference),
			LastSignificantSwapTimestamp: v.LastSignificantSwap,
			LastReferenceTimestamp:       v.LastReference,
			VolatilityAccumulator:        v.VolatilityAccumulator,
			VolatilityReference:          v.VolatilityReference,
		}
		pool.Data.InitSqrtPrice = u128(t, v.InitSqrtPrice)
		pool.Data.SqrtPrice = u128(t, v.SqrtPrice)
		pool.Data.ActivationType = v.ActivationType
		pool.Data.ActivationPoint = v.ActivationPoint
		got, err := dlmmpro.TradingFeeNumerator(pool, clock)
		if err != nil || got != v.Want {
			t.Errorf("fee %d of mode %d: %d, %v, want %d", i, v.Mode, got, err, v.Want)
		}
	}
}

// walkVector is a pool's bitmaps, given by the tick arrays whose bits are set.
type walkVector struct {
	Spacing                uint16
	Current                int32
	Set                    []int32
	Flag                   uint8
	HasExtension, SwapForY bool
	Limit                  int
	TickIDLimit            *int32
	Want                   []int32
	Error                  string
}

func TestTickArraysForSwapMatchesTypeScript(t *testing.T) {
	for i, v := range readVectors[quoteVectors](t, "quotes.json").Walks {
		var pool dlmmpro.Pool
		pool.Data.TickCurrentId = v.Current
		pool.Data.TickSpacing = v.Spacing
		pool.Data.IsBitmapExtensionInitialized = v.Flag
		extension := new(dlmmproidl.TickArrayBitmapExtension)
		for _, index := range v.Set {
			switch {
			case index >= 512:
				setBit(extension.PositiveBitmap[:], int(index)-512)
			case index < -512:
				setBit(extension.NegativeBitmap[:], -int(index)-513)
			default:
				pool.Data.TickArrayBitmap[(index+512)/64] |= 1 << ((index + 512) % 64)
			}
		}
		if !v.HasExtension {
			extension = nil
		}
		got, err := dlmmpro.TickArraysForSwap(pool, extension, v.SwapForY, v.TickIDLimit, v.Limit)
		label := fmt.Sprintf("walk %d: from tick %d, swap for y %t, set %v", i, v.Current, v.SwapForY, v.Set)
		if err != nil || v.Error != "" {
			checkError(t, label, err, v.Error)
		} else if !slices.Equal(got, v.Want) {
			t.Errorf("%s: %v, want %v", label, got, v.Want)
		}
	}
}

func setBit(rows [][8]uint64, bit int) { rows[bit/512][bit%512/64] |= 1 << (bit % 64) }

func TestCanSwap(t *testing.T) {
	open := dlmmpro.Activation{}
	timeBased := func(swapPoint uint64) *dlmmpro.PoolActivation {
		return &dlmmpro.PoolActivation{
			WhitelistedSwap: key(7),
			Activations:     [2]dlmmpro.Activation{open, {Mode: dlmmpro.ActivationModeTimeBased, SwapPoint: swapPoint}},
		}
	}
	clock := sysvar.Clock{Slot: 50, UnixTimestamp: 1 << 33}
	tests := []struct {
		name           string
		status         dlmmpro.PoolStatus
		activationType dlmmpro.ActivationType
		activation     *dlmmpro.PoolActivation
		swapper        solana.PublicKey
		want           bool
		err            error
	}{
		{name: "no activation", activationType: dlmmpro.ActivationTypeTimestamp, want: true},
		{name: "swaps disabled", status: dlmmpro.PoolStatusSwapDisabled},
		{name: "deposits disabled", status: dlmmpro.PoolStatusAddLiquidityDisabled, want: true},
		{name: "on the point", activationType: dlmmpro.ActivationTypeTimestamp, activation: timeBased(1 << 33), want: true},
		{name: "before the point", activationType: dlmmpro.ActivationTypeTimestamp, activation: timeBased(1<<33 + 1)},
		{name: "slot pool before the point", activation: timeBased(51)},
		{name: "whitelisted", activation: timeBased(51), swapper: key(7), want: true},
		{name: "whitelisted but disabled", status: dlmmpro.PoolStatusSwapDisabled, activation: &dlmmpro.PoolActivation{WhitelistedSwap: key(7)}, swapper: key(7)},
		{name: "unknown activation type", activationType: 2, err: dlmmpro.ErrInvalidParameter},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			var pool dlmmpro.Pool
			pool.Data.PoolStatus = uint16(test.status)
			pool.Data.ActivationType = uint8(test.activationType)
			pool.Activation = test.activation
			got, err := dlmmpro.CanSwap(pool, clock, test.swapper)
			if got != test.want || !errors.Is(err, test.err) {
				t.Errorf("CanSwap = %t, %v, want %t, %v", got, err, test.want, test.err)
			}
		})
	}
}

func TestFetchSwapStateInBatches(t *testing.T) {
	market := readVectors[quoteVectors](t, "quotes.json")
	fake, pool := market.Markets[0].rpc(t, market.Clock)
	state, err := dlmmpro.NewClient(fake).FetchSwapState(context.Background(), dlmmpro.SwapStateParams{Pool: pool.Address, SwapForY: true, MaxTickArrays: 200})
	if err != nil {
		t.Fatal(err)
	}
	addresses := state.TickArrayAddresses()
	if len(addresses) == 0 || len(addresses) != len(state.TickArrays) || addresses[0] != state.TickArrays[0].Address {
		t.Errorf("tick array addresses %v of %d tick arrays", addresses, len(state.TickArrays))
	}
}

func TestQuoteRefused(t *testing.T) {
	vectors := readVectors[quoteVectors](t, "quotes.json")
	fake, pool := vectors.Markets[0].rpc(t, vectors.Clock)
	state, err := dlmmpro.NewClient(fake).FetchSwapState(context.Background(), dlmmpro.SwapStateParams{Pool: pool.Address, SwapForY: true})
	if err != nil {
		t.Fatal(err)
	}
	foreign := state
	foreign.TickArrays = slices.Clone(state.TickArrays)
	foreign.TickArrays[0].Data.Pool = key(1)
	extended := state
	extended.BitmapExtension = &dlmmproidl.TickArrayBitmapExtension{Pool: key(1)}
	past := int32(dlmmpro.MaxTickID + 1)
	tests := []struct {
		name   string
		params dlmmpro.PartialFillQuoteParams
	}{
		{"no input", dlmmpro.PartialFillQuoteParams{QuoteParams: dlmmpro.QuoteParams{State: state}}},
		{"slippage over 100%", dlmmpro.PartialFillQuoteParams{QuoteParams: dlmmpro.QuoteParams{State: state, AmountIn: 1, SlippageBps: 10_001}}},
		{"tick array of another pool", dlmmpro.PartialFillQuoteParams{QuoteParams: dlmmpro.QuoteParams{State: foreign, AmountIn: 1}}},
		{"extension of another pool", dlmmpro.PartialFillQuoteParams{QuoteParams: dlmmpro.QuoteParams{State: extended, AmountIn: 1}}},
		{"limit outside the ticks", dlmmpro.PartialFillQuoteParams{QuoteParams: dlmmpro.QuoteParams{State: state, AmountIn: 1}, TickIDLimit: &past}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if _, err := dlmmpro.QuotePartialFill(test.params); !errors.Is(err, dlmmpro.ErrInvalidParameter) {
				t.Errorf("error = %v", err)
			}
		})
	}
}
