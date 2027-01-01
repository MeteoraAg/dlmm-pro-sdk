package dlmmpro_test

import (
	"errors"
	"math"
	"math/big"
	"slices"
	"testing"

	"github.com/gagliardetto/solana-go"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

type claimVectors struct {
	ClaimableFees []claimVector
}

type claimVector struct {
	Spacing     uint16
	CurrentTick int32
	Global      [2]string
	// Ticks are [id, liquidity gross, fee growth outside X and Y], and Ranges
	// [lower, upper, unlocked, vesting and permanently locked liquidity,
	// checkpoints X and Y, pending X and Y]. The ids are numbers.
	Ticks, Ranges [][]any
	Bitmap        string
	X, Y          string
	Fees          [][2]string
	Error         bool
}

// claimable returns an RPC with the accounts of a vector, and its position.
func (v claimVector) claimable(t *testing.T) (*fakeRPC, dlmmpro.Position) {
	t.Helper()
	id := func(value any) int32 { return int32(value.(float64)) }
	text := func(value any) string { return value.(string) }
	pool := testPool(v.Spacing)
	pool.Data.TickCurrentId = v.CurrentTick
	pool.Data.FeeGrowthGlobalX, pool.Data.FeeGrowthGlobalY = u128(t, v.Global[0]), u128(t, v.Global[1])
	position := testPosition(pool)
	for _, row := range v.Ranges {
		position.Ranges = append(position.Ranges, dlmmpro.PositionRange{
			TickRange:                dlmmpro.TickRange{LowerID: id(row[0]), UpperID: id(row[1])},
			UnlockedLiquidity:        u128(t, text(row[2])),
			VestingLiquidity:         u128(t, text(row[3])),
			PermanentLockedLiquidity: u128(t, text(row[4])),
			FeeGrowthCheckpointX:     u128(t, text(row[5])),
			FeeGrowthCheckpointY:     u128(t, text(row[6])),
			PendingFeeX:              parseU64(t, text(row[7])),
			PendingFeeY:              parseU64(t, text(row[8])),
		})
	}
	arrays := make(map[int32][]dlmmpro.Tick)
	for _, row := range v.Ticks {
		tick := dlmmpro.Tick{
			ID:                id(row[0]),
			LiquidityGross:    u128(t, text(row[1])),
			FeeGrowthOutsideX: u128(t, text(row[2])),
			FeeGrowthOutsideY: u128(t, text(row[3])),
		}
		index := dlmmpro.TickArrayIndex(tick.ID, v.Spacing)
		arrays[index] = append(arrays[index], tick)
	}
	fake := &fakeRPC{}
	setPool(t, fake, pool)
	fake.set(position.Address, dlmmproidl.ProgramID, positionData(t, position))
	for index, ticks := range arrays {
		address := must[solana.PublicKey](t)(dlmmpro.FindTickArrayAddress(pool.Address, index))
		header := encode(t, &dlmmproidl.TickArray{Pool: pool.Address, TickIndex: index})
		fake.set(address, dlmmproidl.ProgramID, append(header, truncated(t, 160, ticks...)...))
	}
	return fake, position
}

func TestFetchClaimableFees(t *testing.T) {
	for i, vector := range readVectors[claimVectors](t, "accounts.json").ClaimableFees {
		fake, position := vector.claimable(t)
		var ranges []int
		if bitmap := parseU64(t, vector.Bitmap); bitmap != 0 {
			ranges = dlmmpro.RangeIndexes(bitmap)
		}
		got, err := dlmmpro.NewClient(fake).FetchClaimableFees(t.Context(), position, ranges...)
		if checkFailed(t, vectorLabel("claim", i), err, vector.Error) {
			continue
		}
		want := dlmmpro.ClaimableFees{X: parseU64(t, vector.X), Y: parseU64(t, vector.Y)}
		var fees []dlmmpro.RangeFees
		for _, r := range vector.Fees {
			fees = append(fees, dlmmpro.RangeFees{X: parseU64(t, r[0]), Y: parseU64(t, r[1])})
		}
		if got.X != want.X || got.Y != want.Y || !slices.Equal(got.Ranges, fees) {
			t.Errorf("%s: %+v, want %d and %d of %v", vectorLabel("claim", i), got, want.X, want.Y, fees)
		}
	}
}

// feePosition returns a position whose one range has fees to claim and none to
// refresh, with an RPC that reads it.
func feePosition(t *testing.T, pool dlmmpro.Pool, feeX, feeY uint64) (*fakeRPC, dlmmpro.Position) {
	t.Helper()
	position := testPosition(pool, dlmmpro.TickRange{LowerID: 0, UpperID: 10})
	position.Ranges[0].PendingFeeX, position.Ranges[0].PendingFeeY = feeX, feeY
	fake := &fakeRPC{}
	setPool(t, fake, pool)
	fake.set(position.Address, dlmmproidl.ProgramID, positionData(t, position))
	array := must[solana.PublicKey](t)(dlmmpro.FindTickArrayAddress(pool.Address, 0))
	ticks := truncated(t, 160, dlmmpro.Tick{ID: 0}, dlmmpro.Tick{ID: 10})
	fake.set(array, dlmmproidl.ProgramID, append(encode(t, &dlmmproidl.TickArray{Pool: pool.Address}), ticks...))
	return fake, position
}

func TestFetchClaimableFeesAfterRangesChanged(t *testing.T) {
	fake, position := feePosition(t, testPool(10), 1, 1)
	position.Data.LayoutVersion--
	if _, err := dlmmpro.NewClient(fake).FetchClaimableFees(t.Context(), position); !errors.Is(err, dlmmpro.ErrInvalidParameter) {
		t.Errorf("error %v", err)
	}
}

func TestClaimFees(t *testing.T) {
	client := dlmmpro.NewClient(&fakeRPC{})
	owner, delegate := key(30), key(31)
	position := testPosition(solPool(), testRanges...)
	params := dlmmpro.ClaimFeesParams{
		PositionParams: dlmmpro.PositionParams{Position: position, Owner: owner},
		Ranges:         []int{2, 0}, MinAmountX: 1, MinAmountY: 2,
	}
	instructions := must[[]solana.Instruction](t)(client.ClaimFees(t.Context(), params))
	claim, accounts := programCall[*dlmmproidl.ClaimFee](t, instructions)
	refresh, _ := programCall[*dlmmproidl.RefreshFeesAndRewards](t, instructions)
	if refresh.Bitmap != 0b101 || claim.MinAmountX != 1 || claim.MinAmountY != 2 {
		t.Errorf("bitmap %b, minimums %d and %d", refresh.Bitmap, claim.MinAmountX, claim.MinAmountY)
	}
	if accounts[8].PublicKey != userAccount(t, owner, solana.WrappedSol, solana.TokenProgramID) {
		t.Errorf("token Y goes to %s", accounts[8].PublicKey)
	}
	if _, closed := solUse(t, instructions); !closed {
		t.Error("the SOL of a signing owner stays wrapped")
	}

	params.Delegate = delegate
	instructions = must[[]solana.Instruction](t)(client.ClaimFees(t.Context(), params))
	_, accounts = programCall[*dlmmproidl.ClaimFee](t, instructions)
	if accounts[4].PublicKey != delegate || accounts[8].PublicKey != userAccount(t, owner, solana.WrappedSol, solana.TokenProgramID) {
		t.Errorf("signer %s, token Y goes to %s", accounts[4].PublicKey, accounts[8].PublicKey)
	}
	if _, closed := solUse(t, instructions); closed {
		t.Error("a delegate closes the owner's account")
	}
	params.Receiver = delegate
	if _, err := client.ClaimFees(t.Context(), params); !errors.Is(err, dlmmpro.ErrInvalidParameter) {
		t.Errorf("delegate to itself: error %v", err)
	}
}

func TestClaimPartnerFee(t *testing.T) {
	client := dlmmpro.NewClient(&fakeRPC{})
	params := dlmmpro.ClaimPartnerFeeParams{Pool: testPool(1), Partner: key(30)}
	claim, _ := programCall[*dlmmproidl.ClaimPartnerFee](t, must[[]solana.Instruction](t)(client.ClaimPartnerFee(t.Context(), params)))
	if got := claim.Parameters; got.MaxAmountX != math.MaxUint64 || got.MaxAmountY != math.MaxUint64 {
		t.Errorf("defaults %+v", got)
	}
	// A maximum of zero claims none of a token.
	params.MaxAmountX = new(uint64(0))
	claim, _ = programCall[*dlmmproidl.ClaimPartnerFee](t, must[[]solana.Instruction](t)(client.ClaimPartnerFee(t.Context(), params)))
	if got := claim.Parameters; got.MaxAmountX != 0 || got.MaxAmountY != math.MaxUint64 {
		t.Errorf("with a maximum of 0: %+v", got)
	}
	params.Partner = solana.PublicKey{}
	if _, err := client.ClaimPartnerFee(t.Context(), params); !errors.Is(err, dlmmpro.ErrInvalidParameter) {
		t.Errorf("no partner: error %v", err)
	}
}

func TestCompoundFees(t *testing.T) {
	pool := solPool()
	pool.Data.TickSpacing = 10
	owner := key(30)
	compound := func(t *testing.T, feeX, feeY uint64, maxY *uint64) ([]solana.Instruction, error) {
		t.Helper()
		fake, position := feePosition(t, pool, feeX, feeY)
		return dlmmpro.NewClient(fake).CompoundFees(t.Context(), dlmmpro.CompoundFeesParams{
			PositionParams: dlmmpro.PositionParams{Position: position, Owner: owner},
			MaxAmountY:     maxY,
		})
	}
	if _, err := compound(t, 0, 0, nil); !errors.Is(err, dlmmpro.ErrNothingToClaim) {
		t.Errorf("nothing to claim: error %v", err)
	}
	for _, test := range []struct {
		name     string
		maxY     *uint64
		minY     uint64
		depositY uint64
		wraps    uint64
	}{
		// The claim has to bring what is deposited.
		{"what is claimed", nil, 200, 200, 0},
		// A set amount comes from the wallet, where SOL is wrapped for it.
		{"a set amount", new(uint64(500)), 0, 500, 500},
	} {
		instructions, err := compound(t, 100, 200, test.maxY)
		if err != nil {
			t.Fatal(err)
		}
		claim, _ := programCall[*dlmmproidl.ClaimFee](t, instructions)
		if claim.MinAmountX != 100 || claim.MinAmountY != test.minY {
			t.Errorf("%s: claims at least %d and %d", test.name, claim.MinAmountX, claim.MinAmountY)
		}
		add, _ := programCall[*dlmmproidl.AddLiquidityImbalance](t, instructions)
		if maxX, maxY := add.Parameters.MaxAmountX, add.Parameters.MaxAmountY; maxX == nil || maxY == nil || *maxX != 100 || *maxY != test.depositY {
			t.Errorf("%s: deposits %v and %v", test.name, maxX, maxY)
		}
		// 1% around the sqrt price of 2^64.
		price := new(big.Int).Lsh(big.NewInt(1), 64)
		margin := new(big.Int).Quo(price, big.NewInt(100))
		prices := add.Parameters.Slippage.SqrtPriceSlippage
		if prices == nil || prices.MinSqrtPrice.BigInt().Cmp(new(big.Int).Sub(price, margin)) != 0 ||
			prices.MaxSqrtPrice.BigInt().Cmp(new(big.Int).Add(price, margin)) != 0 {
			t.Errorf("%s: sqrt prices %+v", test.name, prices)
		}
		if wraps, _ := solUse(t, instructions); wraps != test.wraps {
			t.Errorf("%s: wraps %d", test.name, wraps)
		}
	}
}

// The data of a deposit of amounts has to decode back, with and without a
// minimum liquidity.
func TestDecodeImbalanceDeposit(t *testing.T) {
	position := testPosition(testPool(10), testRanges...)
	for _, minLiquidity := range []*big.Int{nil, big.NewInt(9)} {
		instructions := must[[]solana.Instruction](t)(dlmmpro.NewClient(&fakeRPC{}).AddLiquidityFromAmounts(t.Context(), dlmmpro.AddLiquidityFromAmountsParams{
			PositionParams: dlmmpro.PositionParams{Position: position, Owner: key(30)},
			AmountX:        100, MinLiquidity: minLiquidity,
		}))
		add, _ := programCall[*dlmmproidl.AddLiquidityImbalance](t, instructions)
		parameters := add.Parameters
		got := parameters.Slippage.MinLiquidity
		if (got == nil) != (minLiquidity == nil) || got != nil && got.BigInt().Cmp(minLiquidity) != 0 ||
			parameters.ExpectedLayoutVersion == nil || *parameters.ExpectedLayoutVersion != 7 {
			t.Errorf("minimum liquidity %v: decoded %v, layout version %v", minLiquidity, got, parameters.ExpectedLayoutVersion)
		}
	}
}
