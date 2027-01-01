package dlmmpro_test

import (
	"errors"
	"math/big"
	"slices"
	"testing"

	bin "github.com/gagliardetto/binary"
	"github.com/gagliardetto/solana-go"
	"github.com/gagliardetto/solana-go/sysvar"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

func userAccount(t *testing.T, owner, mint, program solana.PublicKey) solana.PublicKey {
	t.Helper()
	address, _, err := solana.FindAssociatedTokenAddressWithProgram(owner, mint, program)
	if err != nil {
		t.Fatal(err)
	}
	return address
}

func swapState(pool dlmmpro.Pool, swapForY bool, arrays ...solana.PublicKey) dlmmpro.SwapState {
	state := dlmmpro.SwapState{Pool: pool, SwapForY: swapForY}
	for _, address := range arrays {
		state.TickArrays = append(state.TickArrays, dlmmpro.TickArray{Address: address})
	}
	return state
}

func TestSwapAccounts(t *testing.T) {
	client := dlmmpro.NewClient(&fakeRPC{})
	user, receiver, referral := key(30), key(31), key(32)
	// In the order that a swap for Y crosses them, which is not sorted by address.
	arrays := []solana.PublicKey{key(91), key(90), key(92)}
	for _, test := range []struct {
		name        string
		swapForY    bool
		in, out     solana.PublicKey
		initialized uint8
	}{
		{"X for Y", true, key(11), key(12), 0},
		// The extension goes with a pool that has it, wherever the price is.
		{"Y for X with an extension", false, key(12), key(11), 1},
	} {
		pool := testPool(1)
		pool.Data.IsBitmapExtensionInitialized = test.initialized
		instructions := must[[]solana.Instruction](t)(client.Swap(t.Context(), dlmmpro.SwapParams{
			State: swapState(pool, test.swapForY, arrays...), User: user, Receiver: receiver,
			AmountIn: 5, MinAmountOut: 4, ReferralTokenAccount: referral,
		}))
		swap, accounts := programCall[*dlmmproidl.Swap](t, instructions)
		if swap.Parameters != (dlmmproidl.SwapExactInParameters{InputAmount: 5, MinimumOutputAmount: 4}) {
			t.Errorf("%s: parameters %+v", test.name, swap.Parameters)
		}
		extension := dlmmproidl.ProgramID
		if test.initialized != 0 {
			extension = must[solana.PublicKey](t)(dlmmpro.FindBitmapExtensionAddress(pool.Address))
		}
		got := addresses([]*solana.AccountMeta{accounts[2], accounts[5], accounts[6], accounts[7]})
		want := []solana.PublicKey{
			extension,
			userAccount(t, user, test.in, solana.TokenProgramID),
			userAccount(t, receiver, test.out, solana.TokenProgramID),
			referral,
		}
		if !slices.Equal(got, want) {
			t.Errorf("%s: accounts %v, want %v", test.name, got, want)
		}
		if !slices.Equal(addresses(accounts[17:]), arrays) {
			t.Errorf("%s: tick arrays %v", test.name, addresses(accounts[17:]))
		}
		for _, meta := range accounts[17:] {
			if !meta.IsWritable {
				t.Errorf("%s: tick array %s is not writable", test.name, meta.PublicKey)
			}
		}
	}
}

func TestSwapSOL(t *testing.T) {
	client := dlmmpro.NewClient(&fakeRPC{})
	user := key(30)
	for _, test := range []struct {
		name     string
		swapForY bool
		receiver solana.PublicKey
		wraps    uint64
		closes   bool
	}{
		{"pays SOL", false, solana.PublicKey{}, 5, true},
		// What the swap leaves of the SOL goes back to the user.
		{"pays SOL for another", false, key(31), 5, true},
		{"gets SOL", true, solana.PublicKey{}, 0, true},
		{"sends SOL to another", true, key(31), 0, false},
	} {
		instructions := must[[]solana.Instruction](t)(client.Swap(t.Context(), dlmmpro.SwapParams{
			State: swapState(solPool(), test.swapForY), User: user, Receiver: test.receiver, AmountIn: 5,
		}))
		if wraps, closes := solUse(t, instructions); wraps != test.wraps || closes != test.closes {
			t.Errorf("%s: wraps %d, closes %t", test.name, wraps, closes)
		}
	}
}

func TestSwapPartialFillParameters(t *testing.T) {
	client := dlmmpro.NewClient(&fakeRPC{})
	limit, bps := int32(-7), uint16(100)
	params := dlmmpro.SwapPartialFillParams{
		SwapParams:  dlmmpro.SwapParams{State: swapState(testPool(1), true), User: key(30), AmountIn: 5, MinAmountOut: 4},
		TickIDLimit: &limit,
		FeeLimit:    dlmmproidl.FeeLimit{MaxTransferFeeInputMintBps: &bps},
	}
	swap, _ := programCall[*dlmmproidl.SwapPartialFill](t, must[[]solana.Instruction](t)(client.SwapPartialFill(t.Context(), params)))
	got := swap.Parameters
	if got.InputAmount != 5 || got.MinimumOutputAmount != 4 || got.TickIdLimit == nil || *got.TickIdLimit != -7 ||
		got.FeeLimit.MaxTransferFeeInputMintBps == nil || *got.FeeLimit.MaxTransferFeeInputMintBps != 100 {
		t.Errorf("parameters %+v", got)
	}

	for name, change := range map[string]func(*dlmmpro.SwapPartialFillParams){
		"no user":        func(p *dlmmpro.SwapPartialFillParams) { p.User = solana.PublicKey{} },
		"no amount":      func(p *dlmmpro.SwapPartialFillParams) { p.AmountIn = 0 },
		"limit past end": func(p *dlmmpro.SwapPartialFillParams) { past := int32(dlmmpro.MaxTickID + 1); p.TickIDLimit = &past },
	} {
		refused := params
		change(&refused)
		if _, err := client.SwapPartialFill(t.Context(), refused); !errors.Is(err, dlmmpro.ErrInvalidParameter) {
			t.Errorf("%s: error %v", name, err)
		}
	}
}

// splMint returns the data of an SPL Token mint.
func splMint() []byte {
	data := make([]byte, 82)
	data[45] = 1
	return data
}

func TestSyncPoolPriceDirection(t *testing.T) {
	const target = 100
	sqrtPrice := func(tickID int32) bin.Uint128 {
		return u128(t, must[*big.Int](t)(dlmmpro.SqrtPriceAtTick(tickID)).String())
	}
	for _, test := range []struct {
		name     string
		tick     int32
		price    bin.Uint128
		swapForY bool
	}{
		{"up", 40, sqrtPrice(40), false},
		{"down", 160, sqrtPrice(160), true},
		// A move down to a tick ends below it, and a move up ends on it.
		{"at the price after a move down", target - 1, sqrtPrice(target), true},
		{"at the price after a move up", target, sqrtPrice(target), false},
	} {
		t.Run(test.name, func(t *testing.T) {
			pool := testPool(10)
			pool.Data.TickCurrentId, pool.Data.SqrtPrice = test.tick, test.price
			fake := &fakeRPC{}
			setPool(t, fake, pool)
			fake.set(solana.SysVarClockPubkey, solana.SystemProgramID, encode(t, sysvar.Clock{}))
			fake.set(pool.Data.TokenXMint, solana.TokenProgramID, splMint())
			fake.set(pool.Data.TokenYMint, solana.TokenProgramID, splMint())
			instructions := must[[]solana.Instruction](t)(dlmmpro.NewClient(fake).SyncPoolPrice(t.Context(), dlmmpro.SyncPoolPriceParams{
				Pool: pool, User: key(30), TickID: target,
			}))
			swap, accounts := programCall[*dlmmproidl.SwapPartialFill](t, instructions)
			in := pool.Data.TokenYMint
			if test.swapForY {
				in = pool.Data.TokenXMint
			}
			if accounts[5].PublicKey != userAccount(t, key(30), in, solana.TokenProgramID) {
				t.Errorf("pays with the wrong token, want %s", in)
			}
			got := swap.Parameters
			if got.InputAmount != 1 || got.MinimumOutputAmount != 0 || got.TickIdLimit == nil || *got.TickIdLimit != target {
				t.Errorf("parameters %+v", got)
			}
		})
	}
}
