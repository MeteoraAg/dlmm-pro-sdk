package dlmmpro

import (
	"context"
	"fmt"
	"math"
	"math/big"

	bin "github.com/gagliardetto/binary"
	"github.com/gagliardetto/solana-go"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// ClaimFeesParams are the parameters of [Client.ClaimFees].
type ClaimFeesParams struct {
	PositionParams
	// Payer signs, and pays for the token accounts that have to be created. It
	// defaults to the signer of the position.
	Payer solana.PublicKey
	// Receiver gets the tokens. It defaults to Owner, and a delegate cannot choose
	// another. SOL stays wrapped unless Receiver is the signer of the
	// position.
	Receiver solana.PublicKey
	// Ranges are the indexes of the ranges whose fees are brought up to date
	// first. It defaults to all. The other ranges pay out what they had at their
	// last refresh.
	Ranges []int
	// MinAmountX and MinAmountY are the least to receive, after transfer fees.
	MinAmountX, MinAmountY uint64
}

// ClaimFees builds the claim of a position's fees.
func (c *Client) ClaimFees(ctx context.Context, params ClaimFeesParams) ([]solana.Instruction, error) {
	withdrawal, err := c.openWithdrawal(ctx, params.PositionParams, params.Payer, params.Receiver)
	if err != nil {
		return nil, err
	}
	claim, err := withdrawal.claimFees(params.Ranges, params.MinAmountX, params.MinAmountY)
	if err != nil {
		return nil, err
	}
	return wrapAll(claim, withdrawal.tokenX, withdrawal.tokenY), nil
}

// claimFees returns the refresh of ranges and the claim.
func (l liquidityCall) claimFees(ranges []int, minAmountX, minAmountY uint64) ([]solana.Instruction, error) {
	refresh, err := l.refresh(ranges)
	if err != nil {
		return nil, err
	}
	pool := l.Position.Pool
	builder := dlmmproidl.NewClaimFeeInstructionBuilder().
		SetMinAmountX(minAmountX).
		SetMinAmountY(minAmountY).
		SetRemainingAccountInfo(l.hooks.info).
		SetPoolAccount(pool.Address).
		SetPoolAuthorityAccount(PoolAuthority).
		SetPositionAccount(l.Position.Address).
		SetNftAccountAccount(l.NFTAccount).
		SetSignerAccount(l.signer()).
		SetReserveXAccount(pool.Data.ReserveX).
		SetReserveYAccount(pool.Data.ReserveY).
		SetUserTokenXAccount(l.tokenX.address).
		SetUserTokenYAccount(l.tokenY.address).
		SetTokenXMintAccount(pool.Data.TokenXMint).
		SetTokenYMintAccount(pool.Data.TokenYMint).
		SetTokenXProgramAccount(tokenProgram(pool.Data.TokenXFlag)).
		SetTokenYProgramAccount(tokenProgram(pool.Data.TokenYFlag)).
		SetMemoProgramAccount(solana.MemoProgramID).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID)
	builder.AccountMetaSlice = append(builder.AccountMetaSlice, l.hooks.metas...)
	claim, err := builder.ValidateAndBuild()
	if err != nil {
		return nil, err
	}
	return []solana.Instruction{refresh, claim}, nil
}

// ClaimableFees are the fees that a claim pays out, before transfer fees.
type ClaimableFees struct {
	X, Y uint64
	// Ranges are the fees by range.
	Ranges []RangeFees
}

// RangeFees are the fees of one range.
type RangeFees struct{ X, Y uint64 }

// FetchClaimableFees reads what [Client.ClaimFees] pays out for a position. The
// ranges are the same as there.
func (c *Client) FetchClaimableFees(ctx context.Context, position Position, ranges ...int) (ClaimableFees, error) {
	_, fees, err := c.fetchClaimableFees(ctx, position, ranges)
	return fees, err
}

// fetchClaimableFees also returns the position as it is now, with its pool.
func (c *Client) fetchClaimableFees(ctx context.Context, position Position, indexes []int) (Position, ClaimableFees, error) {
	bitmap, ranges, err := position.selectRanges(indexes)
	if err != nil {
		return Position{}, ClaimableFees{}, err
	}
	poolAddress := position.Pool.Address
	tickArrays, err := findTickArrays(poolAddress, rangeTickArrayIndexes(position.Pool.Data.TickSpacing, ranges))
	if err != nil {
		return Position{}, ClaimableFees{}, err
	}
	raw, err := c.fetchRaw(ctx, append([]solana.PublicKey{poolAddress, position.Address}, tickArrays...)...)
	if err != nil {
		return Position{}, ClaimableFees{}, err
	}
	pool, err := DecodePool(poolAddress, raw[0])
	if err != nil {
		return Position{}, ClaimableFees{}, err
	}
	current, err := DecodePosition(pool, position.Address, raw[1])
	if err != nil {
		return Position{}, ClaimableFees{}, err
	}
	if current.Data.LayoutVersion != position.Data.LayoutVersion {
		return Position{}, ClaimableFees{}, fmt.Errorf("%w: the ranges of position %s have changed since it was read", ErrInvalidParameter, position.Address)
	}
	ticks := make(map[int32]Tick)
	for i, address := range tickArrays {
		array, err := DecodeTickArray(pool, address, raw[2+i])
		if err != nil {
			return Position{}, ClaimableFees{}, err
		}
		for _, tick := range array.Ticks {
			ticks[tick.ID] = tick
		}
	}
	fees, err := claimableFees(current, bitmap, ticks)
	return current, fees, err
}

// claimableFees returns the fees of a position once the ranges in bitmap are
// refreshed.
func claimableFees(position Position, bitmap uint64, ticks map[int32]Tick) (ClaimableFees, error) {
	fees := ClaimableFees{Ranges: make([]RangeFees, len(position.Ranges))}
	for i, r := range position.Ranges {
		earned := RangeFees{X: r.PendingFeeX, Y: r.PendingFeeY}
		if bitmap>>i&1 == 1 && r.Liquidity().Sign() != 0 {
			var err error
			if earned, err = r.refreshedFees(position.Pool, ticks); err != nil {
				return ClaimableFees{}, err
			}
		}
		fees.Ranges[i] = earned
		var err error
		if fees.X, err = addU64(fees.X, earned.X); err != nil {
			return ClaimableFees{}, err
		}
		if fees.Y, err = addU64(fees.Y, earned.Y); err != nil {
			return ClaimableFees{}, err
		}
	}
	return fees, nil
}

func (r PositionRange) refreshedFees(pool Pool, ticks map[int32]Tick) (RangeFees, error) {
	lower, hasLower := ticks[r.LowerID]
	upper, hasUpper := ticks[r.UpperID]
	if !hasLower || !hasUpper {
		return RangeFees{}, fmt.Errorf("the tick arrays have no ticks %d and %d", r.LowerID, r.UpperID)
	}
	liquidity, current := r.Liquidity(), pool.Data.TickCurrentId
	insideX := growthInside(pool.Data.FeeGrowthGlobalX, current, lower, lower.FeeGrowthOutsideX, upper, upper.FeeGrowthOutsideX)
	insideY := growthInside(pool.Data.FeeGrowthGlobalY, current, lower, lower.FeeGrowthOutsideY, upper, upper.FeeGrowthOutsideY)
	var fees RangeFees
	var err error
	if fees.X, err = accrue(r.PendingFeeX, liquidity, insideX, r.FeeGrowthCheckpointX); err != nil {
		return RangeFees{}, err
	}
	fees.Y, err = accrue(r.PendingFeeY, liquidity, insideY, r.FeeGrowthCheckpointY)
	return fees, err
}

// growthInside returns what a unit of liquidity between two ticks has earned,
// as Q64.64. Growth counters wrap, so only differences between them mean
// something.
func growthInside(global bin.Uint128, currentTick int32, lower Tick, outsideLower bin.Uint128, upper Tick, outsideUpper bin.Uint128) *big.Int {
	inside := global.BigInt()
	below, above := outsideLower.BigInt(), outsideUpper.BigInt()
	if lower.LiquidityGross.BigInt().Sign() == 0 {
		below = inside
	} else if currentTick < lower.ID {
		below.Sub(inside, below)
	}
	if upper.LiquidityGross.BigInt().Sign() == 0 {
		above = new(big.Int)
	} else if currentTick >= upper.ID {
		above.Sub(inside, above)
	}
	return wrapU128(inside.Sub(new(big.Int).Sub(inside, below), above))
}

// accrue adds what liquidity earned since a checkpoint to what was pending.
func accrue(pending uint64, liquidity, growth *big.Int, checkpoint bin.Uint128) (uint64, error) {
	earned := wrapU128(new(big.Int).Sub(growth, checkpoint.BigInt()))
	amount, err := toU64(mulDiv(earned, liquidity, oneQ64, roundDown))
	if err != nil {
		return 0, err
	}
	return addU64(pending, amount)
}

func wrapU128(x *big.Int) *big.Int { return x.And(x, maxU128) }

// compoundSlippage is how far the sqrt price may move before fees are
// compounded, as a divisor: 1%.
const compoundSlippage = 100

// CompoundFeesParams are the parameters of [Client.CompoundFees].
type CompoundFeesParams struct {
	// PositionParams name the position. The deposit comes from Owner's token
	// accounts, so a delegate also has to be a delegate of these.
	PositionParams
	// Payer signs, and pays for the token accounts that have to be created. It
	// defaults to the signer of the position.
	Payer solana.PublicKey
	// ClaimRanges are the indexes of the ranges to claim from. See
	// [ClaimFeesParams].
	ClaimRanges []int
	// Range is the index of the range that the fees go into.
	Range int
	// MaxAmountX and MaxAmountY are the most to deposit. They default to what the
	// claim brings in. To fill a range that needs a token without fees, set its
	// amount, which then comes from the wallet.
	MaxAmountX, MaxAmountY *uint64
	// MinSqrtPrice and MaxSqrtPrice are the Q64.64 sqrt prices between which the
	// deposit may execute. They default to 1% around the current one.
	MinSqrtPrice, MaxSqrtPrice *big.Int
	// MinLiquidity is the least liquidity to get. Optional.
	MinLiquidity *big.Int
}

// CompoundFees builds the claim of a position's fees and their deposit into one
// of its ranges. What the range does not take stays in the wallet. It returns
// [ErrNothingToClaim] if there are no fees and no amounts are set.
func (c *Client) CompoundFees(ctx context.Context, params CompoundFeesParams) ([]solana.Instruction, error) {
	p, err := params.resolve()
	if err != nil {
		return nil, err
	}
	current, fees, err := c.fetchClaimableFees(ctx, p.Position, params.ClaimRanges)
	if err != nil {
		return nil, err
	}
	p.Position = current
	deposit, err := c.compoundDeposit(ctx, params, current.Pool, fees)
	if err != nil {
		return nil, err
	}
	parameters, err := deposit.parameters()
	if err != nil {
		return nil, err
	}
	call, err := p.openCompounding(params)
	if err != nil {
		return nil, err
	}
	pool, userX, userY := current.Pool, call.tokenX.address, call.tokenY.address
	if call.hooks, err = c.resolveHooks(ctx, pool.withdrawTransfers(userX, userY, p.Owner)...); err != nil {
		return nil, err
	}
	// A token without a set amount is claimed in full or not at all, so that a
	// smaller claim is not made up for from the wallet.
	var minAmountX, minAmountY uint64
	if params.MaxAmountX == nil {
		minAmountX = deposit.AmountX
	}
	if params.MaxAmountY == nil {
		minAmountY = deposit.AmountY
	}
	instructions, err := call.claimFees(params.ClaimRanges, minAmountX, minAmountY)
	if err != nil {
		return nil, err
	}
	if call.hooks, err = c.resolveHooks(ctx, pool.depositTransfers(userX, userY, p.Owner, p.signer())...); err != nil {
		return nil, err
	}
	add, err := call.addFromAmounts(parameters)
	if err != nil {
		return nil, err
	}
	return wrapAll(append(instructions, add), call.tokenX, call.tokenY), nil
}

// compoundDeposit returns the deposit of claimed fees.
func (c *Client) compoundDeposit(ctx context.Context, params CompoundFeesParams, pool Pool, fees ClaimableFees) (AddLiquidityFromAmountsParams, error) {
	deposit := AddLiquidityFromAmountsParams{
		PositionParams: params.PositionParams,
		Range:          params.Range,
		MinSqrtPrice:   params.MinSqrtPrice,
		MaxSqrtPrice:   params.MaxSqrtPrice,
		MinLiquidity:   params.MinLiquidity,
	}
	sqrtPrice := pool.Data.SqrtPrice.BigInt()
	margin := new(big.Int).Quo(sqrtPrice, big.NewInt(compoundSlippage))
	if deposit.MinSqrtPrice == nil {
		deposit.MinSqrtPrice = maxBig(new(big.Int).Sub(sqrtPrice, margin), minSqrtPrice)
	}
	if deposit.MaxSqrtPrice == nil {
		deposit.MaxSqrtPrice = minBig(new(big.Int).Add(sqrtPrice, margin), maxSqrtPrice)
	}
	transferFees, err := c.FetchTransferFees(ctx, pool)
	if err != nil {
		return deposit, err
	}
	if params.MaxAmountX != nil {
		deposit.AmountX = *params.MaxAmountX
	} else if deposit.AmountX, err = transferFees.TokenX.CalculatePostFeeAmount(fees.X); err != nil {
		return deposit, err
	}
	if params.MaxAmountY != nil {
		deposit.AmountY = *params.MaxAmountY
	} else if deposit.AmountY, err = transferFees.TokenY.CalculatePostFeeAmount(fees.Y); err != nil {
		return deposit, err
	}
	if params.MaxAmountX == nil && params.MaxAmountY == nil && deposit.AmountX == 0 && deposit.AmountY == 0 {
		return deposit, ErrNothingToClaim
	}
	return deposit, nil
}

// openCompounding opens the token accounts that fees are claimed into and
// deposited from. Only an amount that the caller set is wrapped.
func (p PositionParams) openCompounding(params CompoundFeesParams) (liquidityCall, error) {
	payer := orDefault(params.Payer, p.signer())
	open := func(t poolToken, amount *uint64) (tokenAccount, error) {
		if amount == nil || p.signer() != p.Owner {
			return openTokenAccount(payer, p.Owner, p.signer(), t)
		}
		return openPayingAccount(payer, p.Owner, t, *amount)
	}
	call := liquidityCall{PositionParams: p}
	var err error
	if call.tokenX, err = open(p.Position.Pool.tokenX(), params.MaxAmountX); err != nil {
		return liquidityCall{}, err
	}
	call.tokenY, err = open(p.Position.Pool.tokenY(), params.MaxAmountY)
	return call, err
}

// ClaimPartnerFeeParams are the parameters of [Client.ClaimPartnerFee].
type ClaimPartnerFeeParams struct {
	Pool Pool
	// Partner signs. It is the partner that the pool names.
	Partner solana.PublicKey
	// Payer signs, and pays for the token accounts that have to be created. It
	// defaults to Partner.
	Payer solana.PublicKey
	// Receiver gets the tokens. It defaults to Partner. SOL stays wrapped for
	// anyone else.
	Receiver solana.PublicKey
	// MaxAmountX and MaxAmountY limit the claim, before transfer fees. They
	// default to all of the fees.
	MaxAmountX, MaxAmountY *uint64
	// MinAmountX and MinAmountY are the least to receive, after transfer fees.
	MinAmountX, MinAmountY uint64
}

// ClaimPartnerFee builds the claim of the partner's share of a pool's fees.
func (c *Client) ClaimPartnerFee(ctx context.Context, params ClaimPartnerFeeParams) ([]solana.Instruction, error) {
	if err := requireKey("partner", params.Partner); err != nil {
		return nil, err
	}
	pool, payer, receiver := params.Pool, orDefault(params.Payer, params.Partner), orDefault(params.Receiver, params.Partner)
	tokenX, err := openTokenAccount(payer, receiver, params.Partner, pool.tokenX())
	if err != nil {
		return nil, err
	}
	tokenY, err := openTokenAccount(payer, receiver, params.Partner, pool.tokenY())
	if err != nil {
		return nil, err
	}
	hooks, err := c.resolveHooks(ctx, pool.withdrawTransfers(tokenX.address, tokenY.address, receiver)...)
	if err != nil {
		return nil, err
	}
	amounts := dlmmproidl.ClaimPartnerFeeParameters{
		MaxAmountX: math.MaxUint64,
		MaxAmountY: math.MaxUint64,
		MinAmountX: params.MinAmountX,
		MinAmountY: params.MinAmountY,
	}
	if params.MaxAmountX != nil {
		amounts.MaxAmountX = *params.MaxAmountX
	}
	if params.MaxAmountY != nil {
		amounts.MaxAmountY = *params.MaxAmountY
	}
	builder := dlmmproidl.NewClaimPartnerFeeInstructionBuilder().
		SetParameters(amounts).
		SetRemainingAccountsInfo(hooks.info).
		SetPoolAccount(pool.Address).
		SetReserveXAccount(pool.Data.ReserveX).
		SetReserveYAccount(pool.Data.ReserveY).
		SetTokenXMintAccount(pool.Data.TokenXMint).
		SetTokenYMintAccount(pool.Data.TokenYMint).
		SetReceiverTokenXAccount(tokenX.address).
		SetReceiverTokenYAccount(tokenY.address).
		SetSignerAccount(params.Partner).
		SetPoolAuthorityAccount(PoolAuthority).
		SetTokenXProgramAccount(tokenProgram(pool.Data.TokenXFlag)).
		SetTokenYProgramAccount(tokenProgram(pool.Data.TokenYFlag)).
		SetMemoProgramAccount(solana.MemoProgramID).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID)
	builder.AccountMetaSlice = append(builder.AccountMetaSlice, hooks.metas...)
	claim, err := builder.ValidateAndBuild()
	if err != nil {
		return nil, err
	}
	return wrap(claim, tokenX, tokenY), nil
}
