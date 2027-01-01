package dlmmpro_test

import (
	"errors"
	"math/big"
	"reflect"
	"slices"
	"testing"

	bin "github.com/gagliardetto/binary"
	"github.com/gagliardetto/solana-go"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// programCall returns the single instruction of the program among instructions
// that are of type T.
func programCall[T any](t *testing.T, instructions []solana.Instruction) (T, []*solana.AccountMeta) {
	t.Helper()
	var found []T
	var accounts []*solana.AccountMeta
	for _, instruction := range instructions {
		if instruction.ProgramID() != dlmmproidl.ProgramID {
			continue
		}
		data := must[[]byte](t)(instruction.Data())
		decoded, err := dlmmproidl.DecodeInstruction(instruction.Accounts(), data)
		if err != nil {
			t.Fatal(err)
		}
		if call, ok := decoded.Impl.(T); ok {
			found = append(found, call)
			accounts = instruction.Accounts()
		}
	}
	if len(found) != 1 {
		var want T
		t.Fatalf("%d instructions of type %T", len(found), want)
	}
	return found[0], accounts
}

func addresses(metas []*solana.AccountMeta) []solana.PublicKey {
	keys := make([]solana.PublicKey, len(metas))
	for i, meta := range metas {
		keys[i] = meta.PublicKey
	}
	return keys
}

// checkTickArrays checks the accounts that follow the fixed ones of an
// instruction.
func checkTickArrays(t *testing.T, accounts []*solana.AccountMeta, fixed int, pool solana.PublicKey, writable bool, indexes ...int32) {
	t.Helper()
	var want []solana.PublicKey
	for _, index := range indexes {
		want = append(want, must[solana.PublicKey](t)(dlmmpro.FindTickArrayAddress(pool, index)))
	}
	got := accounts[fixed:]
	if !slices.Equal(addresses(got), want) {
		t.Errorf("tick arrays = %v, want those at %v", addresses(got), indexes)
	}
	for _, meta := range got {
		if meta.IsWritable != writable || meta.IsSigner {
			t.Errorf("tick array %s: writable %t, signer %t", meta.PublicKey, meta.IsWritable, meta.IsSigner)
		}
	}
}

// Ranges in tick arrays -1 to 2 of a pool with tick spacing 10, out of order.
var testRanges = []dlmmpro.TickRange{{LowerID: 1280, UpperID: 2560}, {LowerID: -10, UpperID: 1270}, {LowerID: 0, UpperID: 10}}

func testPosition(pool dlmmpro.Pool, ranges ...dlmmpro.TickRange) dlmmpro.Position {
	position := dlmmpro.Position{Address: key(20), Pool: pool, Data: dlmmproidl.PositionArray{Pool: pool.Address, NftMint: key(21), LayoutVersion: 7}}
	for _, r := range ranges {
		position.Ranges = append(position.Ranges, dlmmpro.PositionRange{TickRange: r})
	}
	return position
}

func rangesOf(position dlmmpro.Position) []dlmmpro.TickRange {
	var ranges []dlmmpro.TickRange
	for _, r := range position.Ranges {
		ranges = append(ranges, r.TickRange)
	}
	return ranges
}

func TestPositionTickArrays(t *testing.T) {
	client := dlmmpro.NewClient(&fakeRPC{})
	pool := testPool(10)
	position := testPosition(pool, testRanges...)
	params := dlmmpro.PositionParams{Position: position, Owner: key(30)}

	_, instructions, err := client.OpenPosition(dlmmpro.OpenPositionParams{Pool: pool, Owner: key(30), NFTMint: key(21), Ranges: testRanges})
	if err != nil {
		t.Fatal(err)
	}
	_, accounts := programCall[*dlmmproidl.OpenPosition](t, instructions)
	checkTickArrays(t, accounts, 12, pool.Address, true, -1, 0, 1, 2)

	// Only the new ranges.
	_, instructions, err = client.ExpandPosition(dlmmpro.ExpandPositionParams{PositionParams: params, Ranges: []dlmmpro.TickRange{{LowerID: 2560, UpperID: 5120}}})
	if err != nil {
		t.Fatal(err)
	}
	_, accounts = programCall[*dlmmproidl.ExpandPosition](t, instructions)
	checkTickArrays(t, accounts, 9, pool.Address, true, 2, 4)

	// Only the removed ones.
	_, instructions, err = client.RemoveRanges(dlmmpro.RemoveRangesParams{PositionParams: params, Ranges: []int{2, 1}})
	if err != nil {
		t.Fatal(err)
	}
	remove, accounts := programCall[*dlmmproidl.RemovePosition](t, instructions)
	checkTickArrays(t, accounts, 8, pool.Address, true, -1, 0)
	if remove.Parameters.Bitmap != 0b110 {
		t.Errorf("bitmap = %b", remove.Parameters.Bitmap)
	}

	instructions = must[[]solana.Instruction](t)(client.ClosePosition(dlmmpro.ClosePositionParams{PositionParams: params}))
	_, accounts = programCall[*dlmmproidl.ClosePosition](t, instructions)
	checkTickArrays(t, accounts, 10, pool.Address, true, -1, 0, 1, 2)

	// A refresh only reads the ticks.
	instructions = must[[]solana.Instruction](t)(client.RefreshPosition(dlmmpro.RefreshPositionParams{PositionParams: params, Ranges: []int{0}}))
	refresh, accounts := programCall[*dlmmproidl.RefreshFeesAndRewards](t, instructions)
	checkTickArrays(t, accounts, 7, pool.Address, false, 1, 2)
	if refresh.Bitmap != 1 {
		t.Errorf("bitmap = %b", refresh.Bitmap)
	}
}

// The returned position has to fit the instruction that follows in the same
// transaction.
func TestLayoutVersion(t *testing.T) {
	client := dlmmpro.NewClient(&fakeRPC{})
	position := testPosition(testPool(10), testRanges...)
	params := dlmmpro.PositionParams{Position: position, Owner: key(30)}

	added := dlmmpro.TickRange{LowerID: 20, UpperID: 30}
	expanded, _, err := client.ExpandPosition(dlmmpro.ExpandPositionParams{PositionParams: params, Ranges: []dlmmpro.TickRange{added}})
	if err != nil {
		t.Fatal(err)
	}
	params.Position = expanded
	removed, instructions, err := client.RemoveRanges(dlmmpro.RemoveRangesParams{PositionParams: params, Ranges: []int{1}})
	if err != nil {
		t.Fatal(err)
	}
	remove, _ := programCall[*dlmmproidl.RemovePosition](t, instructions)
	if version := remove.Parameters.ExpectedLayoutVersion; version == nil || *version != 8 {
		t.Errorf("expected layout version of the removal = %v, want 8", version)
	}
	// Ranges after a removed one move down.
	want := []dlmmpro.TickRange{testRanges[0], testRanges[2], added}
	if !reflect.DeepEqual(rangesOf(removed), want) {
		t.Errorf("ranges = %v, want %v", rangesOf(removed), want)
	}
	params.Position = removed
	instructions = must[[]solana.Instruction](t)(client.RemoveLiquidityByShare(t.Context(), dlmmpro.RemoveLiquidityByShareParams{PositionParams: params, Bps: 1}))
	share, _ := programCall[*dlmmproidl.RemoveLiquidityByBps](t, instructions)
	if version := share.Parameters.ExpectedLayoutVersion; version == nil || *version != 9 {
		t.Errorf("expected layout version after both = %v, want 9", version)
	}
	// The positions that went in stay as they were.
	if position.Data.LayoutVersion != 7 || !reflect.DeepEqual(rangesOf(position), testRanges) || len(expanded.Ranges) != 4 {
		t.Errorf("a builder changed its position: %+v", position)
	}
}

func TestPositionDelegate(t *testing.T) {
	client := dlmmpro.NewClient(&fakeRPC{})
	owner, delegate := key(30), key(31)
	params := dlmmpro.PositionParams{Position: testPosition(testPool(10), testRanges...), Owner: owner, Delegate: delegate}
	_, instructions, err := client.RemoveRanges(dlmmpro.RemoveRangesParams{PositionParams: params, Ranges: []int{0}, RentReceiver: owner})
	if err != nil {
		t.Fatal(err)
	}
	_, accounts := programCall[*dlmmproidl.RemovePosition](t, instructions)
	nftAccount := must[solana.PublicKey](t)(dlmmpro.FindNFTAccount(owner, key(21)))
	// NFT account, signer and rent receiver.
	if got := addresses(accounts[3:6]); !slices.Equal(got, []solana.PublicKey{nftAccount, delegate, owner}) {
		t.Errorf("accounts = %v", got)
	}
}

func TestPositionRefused(t *testing.T) {
	client := dlmmpro.NewClient(&fakeRPC{})
	pool := testPool(10)
	owner, delegate := key(30), key(31)
	position := testPosition(pool, testRanges...)
	params := dlmmpro.PositionParams{Position: position, Owner: owner}
	delegated := dlmmpro.PositionParams{Position: position, Owner: owner, Delegate: delegate}
	open := func(change func(*dlmmpro.OpenPositionParams)) func() error {
		return func() error {
			p := dlmmpro.OpenPositionParams{Pool: pool, Owner: owner, NFTMint: key(21), Ranges: testRanges}
			change(&p)
			_, _, err := client.OpenPosition(p)
			return err
		}
	}
	remove := func(p dlmmpro.PositionParams, receiver solana.PublicKey, ranges ...int) func() error {
		return func() error {
			_, _, err := client.RemoveRanges(dlmmpro.RemoveRangesParams{PositionParams: p, Ranges: ranges, RentReceiver: receiver})
			return err
		}
	}
	ranges := func(count int) []dlmmpro.TickRange {
		return slices.Repeat([]dlmmpro.TickRange{{LowerID: 0, UpperID: 10}}, count)
	}
	tests := []struct {
		name  string
		build func() error
	}{
		{"no ranges", open(func(p *dlmmpro.OpenPositionParams) { p.Ranges = nil })},
		{"too many ranges", open(func(p *dlmmpro.OpenPositionParams) { p.Ranges = ranges(46) })},
		{"empty range", open(func(p *dlmmpro.OpenPositionParams) { p.Ranges = []dlmmpro.TickRange{{LowerID: 10, UpperID: 10}} })},
		{"tick off the spacing", open(func(p *dlmmpro.OpenPositionParams) { p.Ranges = []dlmmpro.TickRange{{LowerID: 0, UpperID: 15}} })},
		{"no owner", open(func(p *dlmmpro.OpenPositionParams) { p.Owner = solana.PublicKey{} })},
		{"no NFT mint", open(func(p *dlmmpro.OpenPositionParams) { p.NFTMint = solana.PublicKey{} })},
		{"too many ranges after an expansion", func() error {
			_, _, err := client.ExpandPosition(dlmmpro.ExpandPositionParams{PositionParams: params, Ranges: ranges(43)})
			return err
		}},
		{"removal of nothing", remove(params, solana.PublicKey{})},
		{"removal of every range", remove(params, solana.PublicKey{}, 0, 1, 2)},
		{"removal of a range twice", remove(params, solana.PublicKey{}, 1, 1)},
		{"removal of a range that is not there", remove(params, solana.PublicKey{}, 3)},
		{"delegate that takes the rent", remove(delegated, delegate, 0)},
		{"delegate that closes", func() error {
			_, err := client.ClosePosition(dlmmpro.ClosePositionParams{PositionParams: delegated})
			return err
		}},
		{"no owner of a position", remove(dlmmpro.PositionParams{Position: position}, solana.PublicKey{}, 0)},
	}
	for _, test := range tests {
		if err := test.build(); !errors.Is(err, dlmmpro.ErrInvalidParameter) {
			t.Errorf("%s: error %v", test.name, err)
		}
	}
}

// Instructions name ranges with a bitmap, and take one value for each bit in
// ascending order.
func TestLiquidityRangeOrder(t *testing.T) {
	client := dlmmpro.NewClient(&fakeRPC{})
	pool := testPool(10)
	params := dlmmpro.PositionParams{Position: testPosition(pool, testRanges...), Owner: key(30)}

	add, accounts := programCall[*dlmmproidl.AddLiquidity](t, must[[]solana.Instruction](t)(client.AddLiquidity(t.Context(), dlmmpro.AddLiquidityParams{
		PositionParams: params,
		Liquidity:      []dlmmpro.RangeLiquidity{{Index: 2, Liquidity: big.NewInt(7)}, {Index: 1, Liquidity: big.NewInt(5)}},
	})))
	if add.Parameters.Bitmap != 0b110 || !slices.Equal(add.Parameters.Liquidities, []bin.Uint128{u128(t, "5"), u128(t, "7")}) {
		t.Errorf("bitmap %b, liquidities %v", add.Parameters.Bitmap, add.Parameters.Liquidities)
	}
	checkTickArrays(t, accounts, 16, pool.Address, true, -1, 0)

	weighted, _ := programCall[*dlmmproidl.AddLiquidityByWeight](t, must[[]solana.Instruction](t)(client.AddLiquidityByWeight(t.Context(), dlmmpro.AddLiquidityByWeightParams{
		PositionParams: params, Multiplier: big.NewInt(3),
		Weights: []dlmmpro.RangeWeight{{Index: 2, Weight: 20}, {Index: 0, Weight: 10}},
	})))
	if weighted.Parameters.Bitmap != 0b101 || !slices.Equal(weighted.Parameters.Liquidities, []uint8{10, 20}) {
		t.Errorf("bitmap %b, weights %v", weighted.Parameters.Bitmap, weighted.Parameters.Liquidities)
	}
}

// Deposits pass the bitmap extension only for outer tick arrays, and wrap the
// maximum amounts of SOL for the signer.
func TestDepositAccounts(t *testing.T) {
	client := dlmmpro.NewClient(&fakeRPC{})
	pool := solPool()
	pool.Data.IsBitmapExtensionInitialized = 1
	position := testPosition(pool, dlmmpro.TickRange{LowerID: 0, UpperID: 1}, dlmmpro.TickRange{LowerID: 0, UpperID: 512 * 128})
	owner, delegate := key(30), key(31)
	for _, test := range []struct {
		name     string
		index    int
		delegate solana.PublicKey
		outer    bool
	}{{"inner", 0, solana.PublicKey{}, false}, {"outer by a delegate", 1, delegate, true}} {
		instructions := must[[]solana.Instruction](t)(client.AddLiquidity(t.Context(), dlmmpro.AddLiquidityParams{
			PositionParams: dlmmpro.PositionParams{Position: position, Owner: owner, Delegate: test.delegate},
			Liquidity:      []dlmmpro.RangeLiquidity{{Index: test.index, Liquidity: big.NewInt(1)}},
			MaxAmountY:     9,
		}))
		_, accounts := programCall[*dlmmproidl.AddLiquidity](t, instructions)
		extension := dlmmproidl.ProgramID
		if test.outer {
			extension = must[solana.PublicKey](t)(dlmmpro.FindBitmapExtensionAddress(pool.Address))
		}
		signer := owner
		if !test.delegate.IsZero() {
			signer = test.delegate
		}
		got := addresses([]*solana.AccountMeta{accounts[4], accounts[6], accounts[11]})
		want := []solana.PublicKey{extension, userAccount(t, signer, solana.WrappedSol, solana.TokenProgramID), signer}
		if !slices.Equal(got, want) {
			t.Errorf("%s: accounts %v, want %v", test.name, got, want)
		}
		if wraps, closes := solUse(t, instructions); wraps != 9 || !closes {
			t.Errorf("%s: wraps %d, closes %t", test.name, wraps, closes)
		}
	}
}

func TestLiquidityRefused(t *testing.T) {
	client := dlmmpro.NewClient(&fakeRPC{})
	ctx := t.Context()
	params := dlmmpro.PositionParams{Position: testPosition(testPool(10), testRanges...), Owner: key(30)}
	add := func(ranges ...dlmmpro.RangeLiquidity) func() error {
		return func() error {
			_, err := client.AddLiquidity(ctx, dlmmpro.AddLiquidityParams{PositionParams: params, Liquidity: ranges})
			return err
		}
	}
	share := func(bps uint16) func() error {
		return func() error {
			_, err := client.RemoveLiquidityByShare(ctx, dlmmpro.RemoveLiquidityByShareParams{PositionParams: params, Bps: bps})
			return err
		}
	}
	amounts := func(p dlmmpro.AddLiquidityFromAmountsParams) func() error {
		return func() error {
			p.PositionParams = params
			_, err := client.AddLiquidityFromAmounts(ctx, p)
			return err
		}
	}
	one := big.NewInt(1)
	for _, test := range []struct {
		name  string
		build func() error
	}{
		{"no range", add()},
		{"no liquidity", add(dlmmpro.RangeLiquidity{Index: 0})},
		{"zero liquidity", add(dlmmpro.RangeLiquidity{Index: 0, Liquidity: new(big.Int)})},
		{"range that is not there", add(dlmmpro.RangeLiquidity{Index: 3, Liquidity: one})},
		{"range twice", add(dlmmpro.RangeLiquidity{Index: 0, Liquidity: one}, dlmmpro.RangeLiquidity{Index: 0, Liquidity: one})},
		{"share of nothing", share(0)},
		{"share over all", share(10_001)},
		{"no amounts", amounts(dlmmpro.AddLiquidityFromAmountsParams{})},
		{"sqrt prices upside down", amounts(dlmmpro.AddLiquidityFromAmountsParams{AmountX: 1, MinSqrtPrice: new(big.Int).Lsh(one, 65), MaxSqrtPrice: new(big.Int).Lsh(one, 64)})},
	} {
		if err := test.build(); !errors.Is(err, dlmmpro.ErrInvalidParameter) {
			t.Errorf("%s: error %v", test.name, err)
		}
	}
}
