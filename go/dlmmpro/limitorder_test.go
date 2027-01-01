package dlmmpro_test

import (
	"encoding/binary"
	"errors"
	"math"
	"slices"
	"testing"

	"github.com/gagliardetto/solana-go"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

func openOrder(t *testing.T, params dlmmpro.OpenLimitOrderParams) ([]solana.Instruction, error) {
	t.Helper()
	if params.Owner.IsZero() {
		params.Owner = key(30)
	}
	params.NFTMint, params.MaxAmount = key(21), max(params.MaxAmount, 100)
	_, instructions, err := dlmmpro.NewClient(&fakeRPC{}).OpenLimitOrder(t.Context(), params)
	return instructions, err
}

func TestOrderTickArrays(t *testing.T) {
	for _, test := range []struct {
		name    string
		spacing uint16
		ticks   []int32
		band    *dlmmpro.TickBand
		want    []int32
	}{
		{"absolute", 1, []int32{128, 127, 0, -1}, nil, []int32{-1, 0, 1}},
		{"absolute at a wider spacing", 10, []int32{1_280, 1_270, -10}, nil, []int32{-1, 0, 1}},
		{"relative", 10, []int32{128, 127, -1}, &dlmmpro.TickBand{}, []int32{-1, 0, 1}},
		{"relative in a band", 1, []int32{0}, &dlmmpro.TickBand{MinID: -10, MaxID: 300}, []int32{-1, 0, 1, 2}},
		// A tick past the last one cannot get an order.
		{"relative at the highest price", 1, []int32{5, 0}, &dlmmpro.TickBand{MinID: dlmmpro.MaxTickID, MaxID: dlmmpro.MaxTickID}, []int32{3_465}},
		{"relative at the lowest price", 1, []int32{0, -5}, &dlmmpro.TickBand{MinID: dlmmpro.MinTickID, MaxID: dlmmpro.MinTickID}, []int32{-3_466}},
	} {
		params := dlmmpro.OpenLimitOrderParams{Pool: testPool(test.spacing), IsAsk: true, Band: test.band}
		for _, tick := range test.ticks {
			params.Ticks = append(params.Ticks, dlmmpro.OrderTick{TickID: tick, Amount: 1})
		}
		instructions, err := openOrder(t, params)
		if err != nil {
			t.Fatalf("%s: %v", test.name, err)
		}
		open, accounts := programCall[*dlmmproidl.OpenLimitOrder](t, instructions)
		checkTickArrays(t, accounts, 18, params.Pool.Address, true, test.want...)
		if !slices.IsSortedFunc(open.Parameters.Ticks, func(a, b dlmmproidl.TickLimitOrderAmount) int { return int(a.Id - b.Id) }) {
			t.Errorf("%s: ticks %v are not sorted", test.name, open.Parameters.Ticks)
		}
	}
}

// testOrder returns an order with a tick in each of the given tick arrays of a
// pool with tick spacing 1.
func testOrder(pool dlmmpro.Pool, isAsk bool, arrays ...int32) dlmmpro.LimitOrder {
	order := dlmmpro.LimitOrder{Address: key(22), Pool: pool, Data: dlmmproidl.LimitOrder{Pool: pool.Address, NftMint: key(21)}}
	for _, array := range arrays {
		order.Ticks = append(order.Ticks, dlmmpro.LimitOrderTick{TickID: array * 128, Amount: 1, IsAsk: isAsk})
	}
	return order
}

// The bitmap extension is passed for a tick array outside -512 to 511, if the
// pool has one.
func TestOrderBitmapExtension(t *testing.T) {
	client := dlmmpro.NewClient(&fakeRPC{})
	for _, test := range []struct {
		array           int32
		initialized     uint8
		passesExtension bool
	}{
		{511, 1, false}, {512, 1, true}, {-512, 1, false}, {-513, 1, true}, {512, 0, false},
	} {
		pool := testPool(1)
		pool.Data.IsBitmapExtensionInitialized = test.initialized
		want := dlmmproidl.ProgramID
		if test.passesExtension {
			want = must[solana.PublicKey](t)(dlmmpro.FindBitmapExtensionAddress(pool.Address))
		}
		opened, err := openOrder(t, dlmmpro.OpenLimitOrderParams{Pool: pool, Ticks: []dlmmpro.OrderTick{{TickID: test.array * 128, Amount: 1}}})
		if err != nil {
			t.Fatal(err)
		}
		canceled := must[[]solana.Instruction](t)(client.CancelLimitOrder(t.Context(), dlmmpro.CancelLimitOrderParams{LimitOrder: testOrder(pool, false, test.array), Owner: key(30)}))
		_, openAccounts := programCall[*dlmmproidl.OpenLimitOrder](t, opened)
		_, cancelAccounts := programCall[*dlmmproidl.CancelLimitOrder](t, canceled)
		if openAccounts[4].PublicKey != want || cancelAccounts[2].PublicKey != want {
			t.Errorf("tick array %d: extension of open %s, of cancel %s, want %s", test.array, openAccounts[4].PublicKey, cancelAccounts[2].PublicKey, want)
		}
	}
}

// solPool returns a pool whose token Y is SOL.
func solPool() dlmmpro.Pool {
	pool := testPool(1)
	pool.Data.TokenYMint = solana.WrappedSol
	return pool
}

// solUse returns the lamports that instructions wrap and whether they close the
// wrapped account.
func solUse(t *testing.T, instructions []solana.Instruction) (wrapped uint64, closed bool) {
	t.Helper()
	for _, instruction := range instructions {
		data := must[[]byte](t)(instruction.Data())
		switch instruction.ProgramID() {
		case solana.SystemProgramID:
			wrapped += binary.LittleEndian.Uint64(data[4:])
		case solana.TokenProgramID:
			// CloseAccount is instruction 9.
			closed = closed || data[0] == 9
		}
	}
	return wrapped, closed
}

func TestOpenOrderWrapsWhatItSells(t *testing.T) {
	ticks := []dlmmpro.OrderTick{{TickID: -2, Amount: 30}, {TickID: -1, Amount: 12}}
	for _, test := range []struct {
		name  string
		isAsk bool
		want  uint64
	}{
		// The sum of the ticks, which is under the maximum of 100.
		{"bid, which sells SOL", false, 42},
		{"ask, which sells the other token", true, 0},
	} {
		instructions, err := openOrder(t, dlmmpro.OpenLimitOrderParams{Pool: solPool(), IsAsk: test.isAsk, Ticks: ticks})
		if err != nil {
			t.Fatal(err)
		}
		if wrapped, closed := solUse(t, instructions); wrapped != test.want || closed != (test.want > 0) {
			t.Errorf("%s: wraps %d, closes %t", test.name, wrapped, closed)
		}
	}
}

func TestOpenOrderRefused(t *testing.T) {
	tick := func(id int32, amount uint64) dlmmpro.OrderTick { return dlmmpro.OrderTick{TickID: id, Amount: amount} }
	many := make([]dlmmpro.OrderTick, 26)
	for i := range many {
		many[i] = tick(int32(i)*10, 1)
	}
	tests := []struct {
		name  string
		ticks []dlmmpro.OrderTick
		band  *dlmmpro.TickBand
		want  error
	}{
		{"no ticks", nil, nil, dlmmpro.ErrInvalidParameter},
		{"too many ticks", many, nil, dlmmpro.ErrInvalidParameter},
		{"tick without an amount", []dlmmpro.OrderTick{tick(0, 0)}, nil, dlmmpro.ErrInvalidParameter},
		{"tick twice", []dlmmpro.OrderTick{tick(10, 1), tick(0, 1), tick(10, 1)}, nil, dlmmpro.ErrInvalidParameter},
		{"tick off the spacing", []dlmmpro.OrderTick{tick(5, 1)}, nil, dlmmpro.ErrInvalidParameter},
		{"over the maximum", []dlmmpro.OrderTick{tick(0, 60), tick(10, 41)}, nil, dlmmpro.ErrInvalidParameter},
		{"sum over a u64", []dlmmpro.OrderTick{tick(0, math.MaxUint64), tick(10, 1)}, nil, dlmmpro.ErrMathOverflow},
		{"band upside down", []dlmmpro.OrderTick{tick(1, 1)}, &dlmmpro.TickBand{MinID: 10, MaxID: 0}, dlmmpro.ErrInvalidParameter},
		{"band start off the spacing", []dlmmpro.OrderTick{tick(1, 1)}, &dlmmpro.TickBand{MinID: -5, MaxID: 10}, dlmmpro.ErrInvalidParameter},
		{"band end off the spacing", []dlmmpro.OrderTick{tick(1, 1)}, &dlmmpro.TickBand{MinID: 0, MaxID: 5}, dlmmpro.ErrInvalidParameter},
	}
	for _, test := range tests {
		_, err := openOrder(t, dlmmpro.OpenLimitOrderParams{Pool: testPool(10), Ticks: test.ticks, Band: test.band})
		if !errors.Is(err, test.want) {
			t.Errorf("%s: error %v, want %v", test.name, err, test.want)
		}
	}
	_, err := openOrder(t, dlmmpro.OpenLimitOrderParams{Ticks: []dlmmpro.OrderTick{tick(1, 1)}, Band: &dlmmpro.TickBand{MaxID: 10}})
	if !errors.Is(err, dlmmpro.ErrInvalidParameter) {
		t.Errorf("pool that was not read: error %v", err)
	}
}

func TestCancelOrderTicks(t *testing.T) {
	client := dlmmpro.NewClient(&fakeRPC{})
	// Ticks in arrays 3, -1 and 0, of which the one in 0 was canceled. A tick
	// that was filled has no amount left but keeps its age.
	order := testOrder(testPool(1), true, 3, -1, 0)
	order.Ticks[1] = dlmmpro.LimitOrderTick{TickID: -128, Age: 4, IsAsk: true}
	order.Ticks[2] = dlmmpro.LimitOrderTick{TickID: 0, IsAsk: true}
	tests := []struct {
		name   string
		ticks  []int32
		want   []int32
		arrays []int32
	}{
		{"what is left", nil, []int32{-128, 384}, []int32{-1, 3}},
		{"named ones", []int32{384, 0, 384}, []int32{0, 384}, []int32{0, 3}},
	}
	for _, test := range tests {
		instructions := must[[]solana.Instruction](t)(client.CancelLimitOrder(t.Context(), dlmmpro.CancelLimitOrderParams{
			LimitOrder: order, Owner: key(30), TickIDs: test.ticks, MinAmountX: 1, MinAmountY: 2,
		}))
		cancel, accounts := programCall[*dlmmproidl.CancelLimitOrder](t, instructions)
		if !slices.Equal(cancel.Parameters.TickIds, test.want) || cancel.Parameters.MinAmountX != 1 || cancel.Parameters.MinAmountY != 2 {
			t.Errorf("%s: parameters %+v", test.name, cancel.Parameters)
		}
		checkTickArrays(t, accounts, 18, order.Pool.Address, true, test.arrays...)
	}

	// Closing needs the tick arrays of all ticks, canceled or not.
	instructions := must[[]solana.Instruction](t)(client.CloseLimitOrder(dlmmpro.CloseLimitOrderParams{LimitOrder: order, Owner: key(30)}))
	_, accounts := programCall[*dlmmproidl.CloseLimitOrder](t, instructions)
	checkTickArrays(t, accounts, 10, order.Pool.Address, true, -1, 0, 3)

	for i := range order.Ticks {
		order.Ticks[i] = dlmmpro.LimitOrderTick{TickID: order.Ticks[i].TickID}
	}
	_, err := client.CancelLimitOrder(t.Context(), dlmmpro.CancelLimitOrderParams{LimitOrder: order, Owner: key(30)})
	if !errors.Is(err, dlmmpro.ErrInvalidParameter) {
		t.Errorf("canceled order: error %v", err)
	}
}

func TestCancelOrderReceiver(t *testing.T) {
	client := dlmmpro.NewClient(&fakeRPC{})
	owner, delegate, other := key(30), key(31), key(32)
	order := testOrder(solPool(), false, 0)
	for _, test := range []struct {
		name     string
		delegate solana.PublicKey
		receiver solana.PublicKey
		to       solana.PublicKey
		closes   bool
	}{
		{"owner", solana.PublicKey{}, solana.PublicKey{}, owner, true},
		// SOL stays wrapped in an account whose owner does not sign.
		{"owner to another", solana.PublicKey{}, other, other, false},
		{"delegate", delegate, solana.PublicKey{}, owner, false},
		{"delegate to the owner", delegate, owner, owner, false},
	} {
		instructions := must[[]solana.Instruction](t)(client.CancelLimitOrder(t.Context(), dlmmpro.CancelLimitOrderParams{
			LimitOrder: order, Owner: owner, Delegate: test.delegate, Receiver: test.receiver,
		}))
		_, accounts := programCall[*dlmmproidl.CancelLimitOrder](t, instructions)
		userY, _, err := solana.FindAssociatedTokenAddress(test.to, solana.WrappedSol)
		if err != nil {
			t.Fatal(err)
		}
		signer := test.delegate
		if signer.IsZero() {
			signer = owner
		}
		if accounts[10].PublicKey != userY || accounts[12].PublicKey != signer {
			t.Errorf("%s: token Y goes to %s, signed by %s", test.name, accounts[10].PublicKey, accounts[12].PublicKey)
		}
		if _, closed := solUse(t, instructions); closed != test.closes {
			t.Errorf("%s: closes %t", test.name, closed)
		}
	}
	_, err := client.CancelLimitOrder(t.Context(), dlmmpro.CancelLimitOrderParams{LimitOrder: order, Owner: owner, Delegate: delegate, Receiver: delegate})
	if !errors.Is(err, dlmmpro.ErrInvalidParameter) {
		t.Errorf("delegate to itself: error %v", err)
	}
}

// Only an order that sells token X, in a pool that collects in the output token,
// earns in token X.
func TestLimitOrderFeeMint(t *testing.T) {
	for _, test := range []struct {
		isAsk bool
		mode  dlmmpro.CollectFeeMode
		want  solana.PublicKey
	}{
		{true, dlmmpro.CollectFeeModeOutputToken, key(11)},
		{true, dlmmpro.CollectFeeModeOnlyY, key(12)},
		{false, dlmmpro.CollectFeeModeOutputToken, key(12)},
		{false, dlmmpro.CollectFeeModeOnlyY, key(12)},
	} {
		pool := testPool(1)
		pool.Data.CollectFeeMode = uint8(test.mode)
		order := testOrder(pool, test.isAsk, 0, 1)
		if got := order.FeeMint(); got != test.want {
			t.Errorf("ask %t, mode %d: fee mint %s, want %s", test.isAsk, test.mode, got, test.want)
		}
		order.Ticks[0] = dlmmpro.LimitOrderTick{TickID: 0}
		if got := order.FeeMint(); got != test.want {
			t.Errorf("ask %t, mode %d: fee mint %s after a tick was canceled, want %s", test.isAsk, test.mode, got, test.want)
		}
	}
}
