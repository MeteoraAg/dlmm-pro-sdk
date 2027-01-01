//go:build integration

package dlmmpro_test

import (
	"bytes"
	"errors"
	"math/big"
	"testing"
	"time"

	"github.com/gagliardetto/solana-go"
	"github.com/gagliardetto/solana-go/programs/token"
	token2022 "github.com/gagliardetto/solana-go/programs/token-2022"
	"github.com/gagliardetto/solana-go/rpc"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
)

func openPosition(t *testing.T, owner solana.PrivateKey, pool dlmmpro.Pool, ranges ...dlmmpro.TickRange) dlmmpro.Position {
	t.Helper()
	nft := solana.NewWallet().PrivateKey
	position, instructions, err := client.OpenPosition(dlmmpro.OpenPositionParams{
		Pool: pool, Owner: owner.PublicKey(), NFTMint: nft.PublicKey(), Ranges: ranges,
	})
	run(t, owner, nft)(instructions, err)
	return checkPosition(t, position)
}

// checkPosition compares a position that a builder returned with the one on
// chain, and returns the latter.
func checkPosition(t *testing.T, want dlmmpro.Position) dlmmpro.Position {
	t.Helper()
	got := fetchPosition(t, want.Address)
	if !bytes.Equal(encodeAccount(&got.Data), encodeAccount(&want.Data)) || !bytes.Equal(encodeAccount(got.Ranges), encodeAccount(want.Ranges)) {
		t.Errorf("position:\n%+v %+v, want\n%+v %+v", got.Data, got.Ranges, want.Data, want.Ranges)
	}
	return got
}

// poolBalance is what a wallet has of both tokens of a pool.
type poolBalance struct{ x, y uint64 }

func balanceOf(t *testing.T, wallet solana.PublicKey, pool dlmmpro.Pool) poolBalance {
	t.Helper()
	return poolBalance{
		tokenBalance(t, wallet, pool.Data.TokenXMint, programOf(pool, pool.Data.TokenXMint)),
		tokenBalance(t, wallet, pool.Data.TokenYMint, programOf(pool, pool.Data.TokenYMint)),
	}
}

func (b poolBalance) minus(other poolBalance) poolBalance {
	return poolBalance{b.x - other.x, b.y - other.y}
}

func fetchTransferFees(t *testing.T, pool dlmmpro.Pool) dlmmpro.TransferFees {
	t.Helper()
	fees, err := client.FetchTransferFees(t.Context(), pool)
	if err != nil {
		t.Fatal(err)
	}
	return fees
}

// sent returns what has to leave a wallet for amounts to arrive, and received
// what arrives of them.
func sent(t *testing.T, fees dlmmpro.TransferFees, amounts poolBalance) poolBalance {
	t.Helper()
	return poolBalance{includeFee(t, fees.TokenX, amounts.x), includeFee(t, fees.TokenY, amounts.y)}
}

func includeFee(t *testing.T, fee token2022.TransferFee, amount uint64) uint64 {
	t.Helper()
	return amount + must[uint64](t)(fee.CalculateInverseFee(amount))
}

func received(t *testing.T, fees dlmmpro.TransferFees, amounts poolBalance) poolBalance {
	t.Helper()
	return poolBalance{must[uint64](t)(fees.TokenX.CalculatePostFeeAmount(amounts.x)), must[uint64](t)(fees.TokenY.CalculatePostFeeAmount(amounts.y))}
}

// trade swaps in both directions, so that positions earn both tokens.
func trade(t *testing.T, trader solana.PrivateKey, pool dlmmpro.Pool) {
	t.Helper()
	for _, swapForY := range []bool{true, false} {
		run(t, trader)(client.Swap(t.Context(), dlmmpro.SwapParams{
			State: fetchSwapState(t, pool.Address, swapForY), User: trader.PublicKey(), AmountIn: 3_000_000_000,
		}))
	}
}

// TestPosition takes a position from its opening to its closing, and compares
// what every step moves with what the SDK says it does.
func TestPosition(t *testing.T) {
	t.Parallel()
	for pairName, pair := range tokenPairs {
		t.Run(pairName, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			owner := newWallet(t)
			pool := createPool(t, owner, pair, poolSettings(t))
			fees := fetchTransferFees(t, pool)
			position := openPosition(t, owner, pool, dlmmpro.TickRange{LowerID: -100, UpperID: 100}, dlmmpro.TickRange{LowerID: -1_000, UpperID: -500})
			// named reads the position again, for the next builder.
			named := func() dlmmpro.PositionParams {
				t.Helper()
				return dlmmpro.PositionParams{Position: fetchPosition(t, position.Address), Owner: owner.PublicKey()}
			}
			expanded, instructions, err := client.ExpandPosition(dlmmpro.ExpandPositionParams{
				PositionParams: named(), Ranges: []dlmmpro.TickRange{{LowerID: 500, UpperID: 2_000}, {LowerID: -1_000, UpperID: 1_000}},
			})
			run(t, owner)(instructions, err)
			checkPosition(t, expanded)

			// A deposit by liquidity.
			liquidity := big.NewInt(7_000_000_000_001)
			var deposit poolBalance
			var ranges []dlmmpro.RangeLiquidity
			for _, index := range []int{3, 0} {
				x, y, err := dlmmpro.DepositAmounts(pool.Price(), expanded.Ranges[index].TickRange, liquidity)
				if err != nil {
					t.Fatal(err)
				}
				deposit.x, deposit.y = deposit.x+x, deposit.y+y
				ranges = append(ranges, dlmmpro.RangeLiquidity{Index: index, Liquidity: liquidity})
			}
			deposit = sent(t, fees, deposit)
			before := balanceOf(t, owner.PublicKey(), pool)
			run(t, owner)(client.AddLiquidity(ctx, dlmmpro.AddLiquidityParams{
				PositionParams: named(), Liquidity: ranges, MaxAmountX: deposit.x, MaxAmountY: deposit.y,
			}))
			if paid := before.minus(balanceOf(t, owner.PublicKey(), pool)); paid != deposit {
				t.Errorf("a deposit took %+v, want %+v", paid, deposit)
			}

			// A deposit by amounts, into ranges that take both tokens or one.
			for index, amounts := range map[int]poolBalance{3: {4_000_000_000, 5_000_000_000}, 1: {y: 1_000_000_000}, 2: {x: 1_000_000_000}} {
				arriving := received(t, fees, amounts)
				want, err := dlmmpro.LiquidityFromAmounts(pool.Price(), expanded.Ranges[index].TickRange, arriving.x, arriving.y)
				if err != nil {
					t.Fatal(err)
				}
				params := named()
				held := params.Position.Ranges[index].Liquidity()
				before := balanceOf(t, owner.PublicKey(), pool)
				run(t, owner)(client.AddLiquidityFromAmounts(ctx, dlmmpro.AddLiquidityFromAmountsParams{
					PositionParams: params, Range: index, AmountX: amounts.x, AmountY: amounts.y,
					MinSqrtPrice: oneToOne, MaxSqrtPrice: oneToOne, MinLiquidity: want,
				}))
				paid := before.minus(balanceOf(t, owner.PublicKey(), pool))
				if got := new(big.Int).Sub(named().Position.Ranges[index].Liquidity(), held); got.Cmp(want) != 0 || paid.x > amounts.x || paid.y > amounts.y {
					t.Errorf("%+v paid %+v for liquidity %s in range %d, want %s", amounts, paid, got, index, want)
				}
			}

			// Claimable fees, of all ranges and of some.
			trade(t, owner, pool)
			for _, indexes := range [][]int{{3}, nil} {
				params := named()
				claimable, err := client.FetchClaimableFees(ctx, params.Position, indexes...)
				if err != nil {
					t.Fatal(err)
				}
				want := received(t, fees, poolBalance{claimable.X, claimable.Y})
				if want.x == 0 || want.y == 0 {
					t.Errorf("claimable fees of ranges %v are %+v", indexes, claimable)
				}
				before := balanceOf(t, owner.PublicKey(), pool)
				run(t, owner)(client.ClaimFees(ctx, dlmmpro.ClaimFeesParams{PositionParams: params, Ranges: indexes, MinAmountX: want.x, MinAmountY: want.y}))
				if got := balanceOf(t, owner.PublicKey(), pool).minus(before); got != want {
					t.Errorf("a claim of ranges %v paid %+v, want %+v", indexes, got, want)
				}
			}
			if claimable, err := client.FetchClaimableFees(ctx, named().Position); err != nil || claimable.X != 0 || claimable.Y != 0 {
				t.Errorf("claimable fees are %+v after a claim, %v", claimable, err)
			}

			// Compounding takes nothing from the wallet.
			trade(t, owner, pool)
			params := named()
			held := params.Position.Ranges[0].Liquidity()
			before = balanceOf(t, owner.PublicKey(), pool)
			run(t, owner)(client.CompoundFees(ctx, dlmmpro.CompoundFeesParams{PositionParams: params, Range: 0}))
			after := balanceOf(t, owner.PublicKey(), pool)
			if named().Position.Ranges[0].Liquidity().Cmp(held) <= 0 || after.x < before.x || after.y < before.y {
				t.Errorf("compounding left liquidity %s of %s, and %+v of %+v", named().Position.Ranges[0].Liquidity(), held, after, before)
			}
			if _, err := client.CompoundFees(ctx, dlmmpro.CompoundFeesParams{PositionParams: named(), Range: 0}); !errors.Is(err, dlmmpro.ErrNothingToClaim) {
				t.Errorf("compounding without fees: %v", err)
			}

			// A withdrawal by liquidity, then of all that is left.
			current := fetchPool(t, pool.Address)
			x, y, err := dlmmpro.WithdrawAmounts(current.Price(), expanded.Ranges[3].TickRange, liquidity)
			if err != nil {
				t.Fatal(err)
			}
			want := received(t, fees, poolBalance{x, y})
			before = balanceOf(t, owner.PublicKey(), pool)
			run(t, owner)(client.RemoveLiquidity(ctx, dlmmpro.RemoveLiquidityParams{
				PositionParams: named(), Liquidity: []dlmmpro.RangeLiquidity{{Index: 3, Liquidity: liquidity}}, MinAmountX: want.x, MinAmountY: want.y,
			}))
			if got := balanceOf(t, owner.PublicKey(), pool).minus(before); got != want {
				t.Errorf("a withdrawal paid %+v, want %+v", got, want)
			}
			run(t, owner)(client.RemoveLiquidityByShare(ctx, dlmmpro.RemoveLiquidityByShareParams{PositionParams: named(), Bps: dlmmpro.BasisPointMax}))
			if left := fetchPool(t, pool.Address).Data.Liquidity.BigInt(); left.Sign() != 0 {
				t.Errorf("the pool has liquidity %s after all was removed", left)
			}

			run(t, owner)(client.ClaimFees(ctx, dlmmpro.ClaimFeesParams{PositionParams: named()}))
			reduced, instructions, err := client.RemoveRanges(dlmmpro.RemoveRangesParams{PositionParams: named(), Ranges: []int{2, 0}})
			run(t, owner)(instructions, err)
			checkPosition(t, reduced)
			rentReceiver := solana.NewWallet().PublicKey()
			run(t, owner)(client.ClosePosition(dlmmpro.ClosePositionParams{PositionParams: named(), RentReceiver: rentReceiver}))
			if _, err := client.FetchPosition(ctx, position.Address); !errors.Is(err, dlmmpro.ErrAccountNotFound) {
				t.Errorf("fetching a closed position: %v", err)
			}
			if solBalance(t, rentReceiver) == 0 {
				t.Error("no rent came back")
			}
		})
	}
}

// The deposit of a shape stays within its budgets and is what the amounts say.
func TestAddShape(t *testing.T) {
	t.Parallel()
	for pairName, pair := range tokenPairs {
		t.Run(pairName, func(t *testing.T) {
			t.Parallel()
			owner := newWallet(t)
			pool := createPool(t, owner, pair, poolSettings(t))
			fees := fetchTransferFees(t, pool)
			budget := poolBalance{30_000_000_000, 20_000_000_000}
			var position dlmmpro.Position
			for i, layout := range []dlmmpro.Layout{dlmmpro.LayoutVertical, dlmmpro.LayoutHorizontal} {
				shape, err := dlmmpro.BuildShape(dlmmpro.ShapeParams{
					Strategy:  dlmmpro.StrategyCurve,
					MinTickID: -60, MaxTickID: 50,
					TickSpacing: pool.Data.TickSpacing, CurrentTickID: pool.Data.TickCurrentId,
					Layout: layout,
				})
				if err != nil {
					t.Fatal(err)
				}
				// The second shape goes after the ranges of the first.
				first := len(position.Ranges)
				if i == 0 {
					position = openPosition(t, owner, pool, shape.TickRanges()...)
				} else {
					expanded, instructions, err := client.ExpandPosition(dlmmpro.ExpandPositionParams{
						PositionParams: dlmmpro.PositionParams{Position: position, Owner: owner.PublicKey()}, Ranges: shape.TickRanges(),
					})
					run(t, owner)(instructions, err)
					position = checkPosition(t, expanded)
				}
				multiplier, err := dlmmpro.MultiplierFromAmounts(pool.Price(), pool.Data.TickSpacing, shape.Ranges, budget.x, budget.y, fees)
				if err != nil {
					t.Fatal(err)
				}
				amounts, err := dlmmpro.ShapeAmounts(pool.Price(), shape.Ranges, multiplier)
				if err != nil {
					t.Fatal(err)
				}
				var total poolBalance
				for _, r := range amounts {
					total.x, total.y = total.x+r.AmountX, total.y+r.AmountY
				}
				before := balanceOf(t, owner.PublicKey(), pool)
				run(t, owner)(client.AddLiquidityByWeight(t.Context(), dlmmpro.AddLiquidityByWeightParams{
					PositionParams: dlmmpro.PositionParams{Position: position, Owner: owner.PublicKey()},
					Multiplier:     multiplier, Weights: shape.Weights(first), MaxAmountX: budget.x, MaxAmountY: budget.y,
				}))
				paid := before.minus(balanceOf(t, owner.PublicKey(), pool))
				if want := sent(t, fees, total); paid != want || paid.x > budget.x || paid.y > budget.y {
					t.Errorf("layout %d took %+v, want %+v", layout, paid, want)
				}
				position = fetchPosition(t, position.Address)
				for i, r := range amounts {
					if got := position.Ranges[first+i].Liquidity(); got.Cmp(r.Liquidity) != 0 {
						t.Errorf("layout %d has liquidity %s in range %d, want %s", layout, got, i, r.Liquidity)
					}
				}
			}
		})
	}
}

// SOL is wrapped for a deposit and comes back as SOL from a withdrawal.
func TestPositionSOL(t *testing.T) {
	t.Parallel()
	owner, feePayer := newWallet(t), newWallet(t)
	pool := createSOLPool(t, owner)
	params := dlmmpro.PositionParams{Position: openPosition(t, owner, pool, dlmmpro.TickRange{LowerID: -500, UpperID: 500}), Owner: owner.PublicKey()}
	rent, err := validatorRPC.GetMinimumBalanceForRentExemption(t.Context(), 165, rpc.CommitmentConfirmed)
	if err != nil {
		t.Fatal(err)
	}
	change := func(instructions []solana.Instruction, err error) int64 {
		t.Helper()
		before := solBalance(t, owner.PublicKey())
		run(t, feePayer, owner)(instructions, err)
		return int64(solBalance(t, owner.PublicKey())) - int64(before)
	}

	liquidity := big.NewInt(500_000_000_000)
	_, lamports, err := dlmmpro.DepositAmounts(pool.Price(), params.Position.Ranges[0].TickRange, liquidity)
	if err != nil {
		t.Fatal(err)
	}
	got := change(client.AddLiquidity(t.Context(), dlmmpro.AddLiquidityParams{
		PositionParams: params, Payer: feePayer.PublicKey(),
		Liquidity:  []dlmmpro.RangeLiquidity{{Liquidity: liquidity}},
		MaxAmountX: startingTokens, MaxAmountY: 30 * solana.LAMPORTS_PER_SOL,
	}))
	// The rent of the token account that feePayer pays for goes to the owner.
	if want := int64(rent) - int64(lamports); got != want {
		t.Errorf("a deposit changed the SOL by %d, want %d", got, want)
	}

	trade(t, owner, pool)
	params.Position = fetchPosition(t, params.Position.Address)
	claimable, err := client.FetchClaimableFees(t.Context(), params.Position)
	if err != nil {
		t.Fatal(err)
	}
	got = change(client.ClaimFees(t.Context(), dlmmpro.ClaimFeesParams{PositionParams: params, Payer: feePayer.PublicKey()}))
	if want := int64(claimable.Y + rent); got != want || claimable.Y == 0 {
		t.Errorf("a claim changed the SOL by %d, want %d", got, want)
	}

	trade(t, owner, pool)
	run(t, owner)(client.CompoundFees(t.Context(), dlmmpro.CompoundFeesParams{PositionParams: params}))
	if wrapped := tokenBalance(t, owner.PublicKey(), solana.WrappedSol, solana.TokenProgramID); wrapped != 0 {
		t.Errorf("compounding left %d wrapped lamports", wrapped)
	}

	// Another wallet gets wrapped SOL.
	receiver := solana.NewWallet().PublicKey()
	run(t, owner)(client.RemoveLiquidityByShare(t.Context(), dlmmpro.RemoveLiquidityByShareParams{
		PositionParams: params, Receiver: receiver, Bps: 5_000,
	}))
	if tokenBalance(t, receiver, solana.WrappedSol, solana.TokenProgramID) == 0 {
		t.Error("the receiver got nothing")
	}
}

func TestDelegatedPosition(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	owner, delegate := newWallet(t), newWallet(t)
	pool := createPool(t, owner, tokenPairs["transfer hooks"], poolSettings(t))
	position := openPosition(t, owner, pool, dlmmpro.TickRange{LowerID: -500, UpperID: 500})
	setPermission := func(permission dlmmpro.PositionPermission) {
		t.Helper()
		run(t, owner)(client.UpdatePositionDelegate(dlmmpro.UpdatePositionDelegateParams{
			Position: position, Owner: owner.PublicKey(), Delegate: delegate.PublicKey(), Permission: permission,
		}))
	}
	setPermission(dlmmpro.PositionPermissionAddLiquidity | dlmmpro.PositionPermissionRemoveLiquidity |
		dlmmpro.PositionPermissionClaimFee | dlmmpro.PositionPermissionUpdateRanges)
	found, err := client.FetchPositionsByDelegate(ctx, delegate.PublicKey())
	if err != nil || len(found) != 1 || found[0].Address != position.Address {
		t.Fatalf("positions of the delegate = %+v, %v", found, err)
	}
	named := func() dlmmpro.PositionParams {
		t.Helper()
		return dlmmpro.PositionParams{Position: fetchPosition(t, position.Address), Owner: owner.PublicKey(), Delegate: delegate.PublicKey()}
	}

	// A deposit comes from the delegate's own tokens.
	for _, mint := range []solana.PublicKey{pool.Data.TokenXMint, pool.Data.TokenYMint} {
		mintTokens(t, owner, delegate.PublicKey(), mint, 50_000_000_000)
	}
	run(t, delegate)(client.AddLiquidityFromAmounts(ctx, dlmmpro.AddLiquidityFromAmountsParams{
		PositionParams: named(), AmountX: 40_000_000_000, AmountY: 40_000_000_000,
	}))
	expanded, instructions, err := client.ExpandPosition(dlmmpro.ExpandPositionParams{PositionParams: named(), Ranges: []dlmmpro.TickRange{{LowerID: -50, UpperID: 50}}})
	run(t, delegate)(instructions, err)
	checkPosition(t, expanded)
	reduced, instructions, err := client.RemoveRanges(dlmmpro.RemoveRangesParams{PositionParams: named(), Ranges: []int{1}})
	run(t, delegate)(instructions, err)
	checkPosition(t, reduced)

	// What leaves the position goes to the owner.
	trade(t, owner, pool)
	run(t, delegate)(client.RefreshPosition(dlmmpro.RefreshPositionParams{PositionParams: named()}))
	delegateHad, ownerHad := balanceOf(t, delegate.PublicKey(), pool), balanceOf(t, owner.PublicKey(), pool)
	claimable, err := client.FetchClaimableFees(ctx, named().Position)
	if err != nil {
		t.Fatal(err)
	}
	run(t, delegate)(client.ClaimFees(ctx, dlmmpro.ClaimFeesParams{PositionParams: named()}))
	if got := balanceOf(t, owner.PublicKey(), pool).minus(ownerHad); got != (poolBalance{claimable.X, claimable.Y}) {
		t.Errorf("the owner got %+v, want %+v", got, claimable)
	}
	// Compounding moves the owner's tokens, which needs an approval of its own.
	trade(t, owner, pool)
	for _, mint := range []solana.PublicKey{pool.Data.TokenXMint, pool.Data.TokenYMint} {
		account, _, err := solana.FindAssociatedTokenAddressWithProgram(owner.PublicKey(), mint, solana.Token2022ProgramID)
		if err != nil {
			t.Fatal(err)
		}
		send(t, owner, []solana.Instruction{token2022.NewApproveInstruction(startingTokens, account, delegate.PublicKey(), owner.PublicKey(), nil).Build()})
	}
	held := named().Position.Ranges[0].Liquidity()
	run(t, delegate)(client.CompoundFees(ctx, dlmmpro.CompoundFeesParams{PositionParams: named()}))
	if named().Position.Ranges[0].Liquidity().Cmp(held) <= 0 {
		t.Error("compounding added no liquidity")
	}
	run(t, delegate)(client.RemoveLiquidityByShare(ctx, dlmmpro.RemoveLiquidityByShareParams{PositionParams: named(), Bps: dlmmpro.BasisPointMax}))
	if got := balanceOf(t, delegate.PublicKey(), pool); got != delegateHad {
		t.Errorf("the delegate has %+v, had %+v", got, delegateHad)
	}

	setPermission(0)
	instructions, err = client.ClaimFees(ctx, dlmmpro.ClaimFeesParams{PositionParams: named()})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := trySend(t, delegate, instructions); err == nil {
		t.Error("a delegate without a permission claimed fees")
	}
}

func TestLockPosition(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	owner := newWallet(t)
	pool := createPool(t, owner, tokenPairs["SPL tokens"], poolSettings(t))
	position := openPosition(t, owner, pool, dlmmpro.TickRange{LowerID: -500, UpperID: 500})
	named := func() dlmmpro.PositionParams {
		t.Helper()
		return dlmmpro.PositionParams{Position: fetchPosition(t, position.Address), Owner: owner.PublicKey()}
	}
	run(t, owner)(client.AddLiquidity(ctx, dlmmpro.AddLiquidityParams{
		PositionParams: named(), Liquidity: []dlmmpro.RangeLiquidity{{Liquidity: big.NewInt(1_000_000_000_000)}},
		MaxAmountX: startingTokens, MaxAmountY: startingTokens,
	}))
	run(t, owner)(client.LockPosition(dlmmpro.LockPositionParams{PositionParams: named(), Bps: 2_500}))
	run(t, owner)(client.VestPosition(dlmmpro.VestPositionParams{
		PositionParams: named(), Bps: 4_000, CliffUnlockBps: 1_000, Period: 1, BpsPerPeriod: 3_000, Periods: 3,
	}))
	locked := named().Position.Ranges[0]
	for name, liquidity := range map[string][2]uint64{
		"permanently locked": {locked.PermanentLockedLiquidity.Lo, 250_000_000_000},
		"vesting":            {locked.VestingLiquidity.Lo, 300_000_000_000},
		"unlocked":           {locked.UnlockedLiquidity.Lo, 450_000_000_000},
		"all":                {locked.Liquidity().Uint64(), 1_000_000_000_000},
	} {
		if liquidity[0] != liquidity[1] {
			t.Errorf("%s liquidity is %d, want %d", name, liquidity[0], liquidity[1])
		}
	}
	for start := chainTime(t); chainTime(t) < start+5; {
		time.Sleep(time.Second)
	}
	run(t, owner)(client.RefreshPosition(dlmmpro.RefreshPositionParams{PositionParams: named()}))
	if vested := named().Position.Ranges[0]; vested.UnlockedLiquidity.Lo != 750_000_000_000 || vested.VestingLiquidity.Lo != 0 {
		t.Errorf("after the vesting, %d is unlocked and %d is vesting", vested.UnlockedLiquidity.Lo, vested.VestingLiquidity.Lo)
	}
}

func TestFetchPositions(t *testing.T) {
	t.Parallel()
	owner := newWallet(t)
	pool := createPool(t, owner, tokenPairs["SPL tokens"], poolSettings(t))
	opened := map[solana.PublicKey]bool{}
	for _, lower := range []int32{0, 1_000, 50_000} {
		opened[openPosition(t, owner, pool, dlmmpro.TickRange{LowerID: lower, UpperID: lower + 10}).Address] = true
	}
	for name, fetch := range map[string]func() ([]dlmmpro.Position, error){
		"pool": func() ([]dlmmpro.Position, error) { return client.FetchPositionsByPool(t.Context(), pool.Address) },
		"owner": func() ([]dlmmpro.Position, error) {
			return client.FetchPositionsByOwner(t.Context(), owner.PublicKey())
		},
	} {
		positions, err := fetch()
		if err != nil || len(positions) != len(opened) {
			t.Errorf("%d positions by %s, %v", len(positions), name, err)
		}
		for _, position := range positions {
			if !opened[position.Address] || position.Pool.Address != pool.Address {
				t.Errorf("position %s by %s", position.Address, name)
			}
		}
	}
}

// mintTokens gives a wallet tokens of a Token-2022 mint that authority controls.
func mintTokens(t *testing.T, authority solana.PrivateKey, to, mint solana.PublicKey, amount uint64) {
	t.Helper()
	account := createTokenAccount(t, authority, to, mint, solana.Token2022ProgramID)
	send(t, authority, []solana.Instruction{withTokenProgram(t,
		token.NewMintToInstruction(amount, mint, account, authority.PublicKey(), nil).Build(), solana.Token2022ProgramID)})
}
