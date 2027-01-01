package dlmmpro

import (
	"context"
	"fmt"
	"math/big"
	"slices"

	bin "github.com/gagliardetto/binary"
	"github.com/gagliardetto/solana-go"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// RangeLiquidity is an amount of liquidity in the range at Index.
type RangeLiquidity struct {
	Index     int
	Liquidity *big.Int
}

// RangeWeight is the weight of the range at Index in a deposit.
type RangeWeight struct {
	Index  int
	Weight uint8
}

// AddLiquidityParams are the parameters of [Client.AddLiquidity].
type AddLiquidityParams struct {
	PositionParams
	// Payer signs, and pays for the token accounts that have to be created. It
	// defaults to the signer of the position.
	Payer solana.PublicKey
	// Liquidity is what to add to each range. See [LiquidityFromAmounts].
	Liquidity []RangeLiquidity
	// MaxAmountX and MaxAmountY are the most to pay, transfer fees included.
	MaxAmountX, MaxAmountY uint64
}

// AddLiquidity builds a deposit of a set liquidity per range. The tokens come
// from the signer of the position.
func (c *Client) AddLiquidity(ctx context.Context, params AddLiquidityParams) ([]solana.Instruction, error) {
	bitmap, liquidities, err := rangeLiquidities(params.Liquidity)
	if err != nil {
		return nil, err
	}
	deposit, err := c.openDeposit(ctx, params.PositionParams, params.Payer, params.MaxAmountX, params.MaxAmountY)
	if err != nil {
		return nil, err
	}
	builder := dlmmproidl.NewAddLiquidityInstructionBuilder().
		SetParameters(dlmmproidl.AddLiquidityParameters{
			MaxAmountX:            params.MaxAmountX,
			MaxAmountY:            params.MaxAmountY,
			ExpectedLayoutVersion: params.layoutVersion(),
			Bitmap:                bitmap,
			Liquidities:           liquidities,
		}).
		SetRemainingAccountInfo(deposit.hooks.info)
	if builder.AccountMetaSlice, err = deposit.depositAccounts(bitmap); err != nil {
		return nil, err
	}
	add, err := builder.ValidateAndBuild()
	if err != nil {
		return nil, err
	}
	return wrap(add, deposit.tokenX, deposit.tokenY), nil
}

// AddLiquidityByWeightParams are the parameters of
// [Client.AddLiquidityByWeight].
type AddLiquidityByWeightParams struct {
	PositionParams
	// Payer signs, and pays for the token accounts that have to be created. It
	// defaults to the signer of the position.
	Payer solana.PublicKey
	// Multiplier is the liquidity for a weight of 1. See
	// [MultiplierFromAmounts].
	Multiplier *big.Int
	// Weights are from 1 to [MaxLiquidityWeight]. See [Shape.Weights].
	Weights []RangeWeight
	// MaxAmountX and MaxAmountY are the most to pay, transfer fees included.
	MaxAmountX, MaxAmountY uint64
}

// AddLiquidityByWeight builds a deposit that is spread over ranges by weight. It
// takes less space in a transaction than [Client.AddLiquidity].
func (c *Client) AddLiquidityByWeight(ctx context.Context, params AddLiquidityByWeightParams) ([]solana.Instruction, error) {
	multiplier, err := positiveU128("multiplier", params.Multiplier)
	if err != nil {
		return nil, err
	}
	sorted := slices.SortedFunc(slices.Values(params.Weights), func(a, b RangeWeight) int { return a.Index - b.Index })
	indexes, weights := make([]int, len(sorted)), make([]uint8, len(sorted))
	for i, r := range sorted {
		liquidity := new(big.Int).Mul(params.Multiplier, big.NewInt(int64(r.Weight)))
		if liquidity.Sign() == 0 || liquidity.Cmp(maxI128) > 0 {
			return nil, fmt.Errorf("%w: weight %d of range %d", ErrInvalidParameter, r.Weight, r.Index)
		}
		indexes[i], weights[i] = r.Index, r.Weight
	}
	bitmap, err := someRanges(indexes)
	if err != nil {
		return nil, err
	}
	deposit, err := c.openDeposit(ctx, params.PositionParams, params.Payer, params.MaxAmountX, params.MaxAmountY)
	if err != nil {
		return nil, err
	}
	builder := dlmmproidl.NewAddLiquidityByWeightInstructionBuilder().
		SetParameters(dlmmproidl.AddLiquidityByWeightParameters{
			MaxAmountX:            params.MaxAmountX,
			MaxAmountY:            params.MaxAmountY,
			ExpectedLayoutVersion: params.layoutVersion(),
			Bitmap:                bitmap,
			Multiplier:            multiplier,
			Liquidities:           weights,
		}).
		SetRemainingAccountInfo(deposit.hooks.info)
	if builder.AccountMetaSlice, err = deposit.depositAccounts(bitmap); err != nil {
		return nil, err
	}
	add, err := builder.ValidateAndBuild()
	if err != nil {
		return nil, err
	}
	return wrap(add, deposit.tokenX, deposit.tokenY), nil
}

// AddLiquidityFromAmountsParams are the parameters of
// [Client.AddLiquidityFromAmounts].
type AddLiquidityFromAmountsParams struct {
	PositionParams
	// Payer signs, and pays for the token accounts that have to be created. It
	// defaults to the signer of the position.
	Payer solana.PublicKey
	// Range is the index of the range.
	Range int
	// AmountX and AmountY are what to deposit, transfer fees included. An amount
	// of 0 leaves the token out, which is for a range that does not need it at the
	// current price.
	AmountX, AmountY uint64
	// MinSqrtPrice and MaxSqrtPrice are the Q64.64 sqrt prices between which the
	// deposit may execute. They default to no limit.
	MinSqrtPrice, MaxSqrtPrice *big.Int
	// MinLiquidity is the least liquidity to get. Optional.
	MinLiquidity *big.Int
}

// AddLiquidityFromAmounts builds a deposit of as much liquidity as the amounts
// pay for when it executes. An amount over the balance of the token account
// counts as the balance.
func (c *Client) AddLiquidityFromAmounts(ctx context.Context, params AddLiquidityFromAmountsParams) ([]solana.Instruction, error) {
	parameters, err := params.parameters()
	if err != nil {
		return nil, err
	}
	deposit, err := c.openDeposit(ctx, params.PositionParams, params.Payer, params.AmountX, params.AmountY)
	if err != nil {
		return nil, err
	}
	add, err := deposit.addFromAmounts(parameters)
	if err != nil {
		return nil, err
	}
	return wrap(add, deposit.tokenX, deposit.tokenY), nil
}

func (p AddLiquidityFromAmountsParams) parameters() (dlmmproidl.AddLiquidityImbalanceParameters, error) {
	params := dlmmproidl.AddLiquidityImbalanceParameters{ExpectedLayoutVersion: p.layoutVersion(), Index: uint8(p.Range)}
	if _, err := RangeBitmap(p.Range); err != nil {
		return params, err
	}
	if p.AmountX == 0 && p.AmountY == 0 {
		return params, fmt.Errorf("%w: both amounts are 0", ErrInvalidParameter)
	}
	if p.AmountX > 0 {
		params.MaxAmountX = &p.AmountX
	}
	if p.AmountY > 0 {
		params.MaxAmountY = &p.AmountY
	}
	if p.MinLiquidity != nil {
		minLiquidity, err := toU128("minimum liquidity", p.MinLiquidity)
		if err != nil {
			return params, err
		}
		params.Slippage.MinLiquidity = &minLiquidity
	}
	if p.MinSqrtPrice == nil && p.MaxSqrtPrice == nil {
		return params, nil
	}
	lowest, highest := p.MinSqrtPrice, p.MaxSqrtPrice
	if lowest == nil {
		lowest = minSqrtPrice
	}
	if highest == nil {
		highest = maxSqrtPrice
	}
	if lowest.Cmp(minSqrtPrice) < 0 || highest.Cmp(maxSqrtPrice) > 0 || lowest.Cmp(highest) > 0 {
		return params, fmt.Errorf("%w: sqrt prices %s to %s", ErrInvalidParameter, lowest, highest)
	}
	var slippage dlmmproidl.SqrtPriceSlippage
	var err error
	if slippage.MinSqrtPrice, err = toU128("minimum sqrt price", lowest); err != nil {
		return params, err
	}
	slippage.MaxSqrtPrice, err = toU128("maximum sqrt price", highest)
	params.Slippage.SqrtPriceSlippage = &slippage
	return params, err
}

// liquidityCall is a position with the token accounts that its tokens come from
// or go to.
type liquidityCall struct {
	PositionParams
	tokenX, tokenY tokenAccount
	hooks          hookAccounts
}

// openDeposit opens both token accounts of the signer, because the program wants
// them even for a deposit of one token. SOL is wrapped up to the maximum amount,
// and what is left comes back.
func (c *Client) openDeposit(ctx context.Context, p PositionParams, payer solana.PublicKey, maxAmountX, maxAmountY uint64) (liquidityCall, error) {
	p, err := p.resolve()
	if err != nil {
		return liquidityCall{}, err
	}
	pool, payer := p.Position.Pool, orDefault(payer, p.signer())
	call := liquidityCall{PositionParams: p}
	if call.tokenX, err = openPayingAccount(payer, p.signer(), pool.tokenX(), maxAmountX); err != nil {
		return liquidityCall{}, err
	}
	if call.tokenY, err = openPayingAccount(payer, p.signer(), pool.tokenY(), maxAmountY); err != nil {
		return liquidityCall{}, err
	}
	call.hooks, err = c.resolveHooks(ctx, pool.depositTransfers(call.tokenX.address, call.tokenY.address, p.signer(), p.signer())...)
	return call, err
}

func (l liquidityCall) addFromAmounts(params dlmmproidl.AddLiquidityImbalanceParameters) (solana.Instruction, error) {
	builder := dlmmproidl.NewAddLiquidityImbalanceInstructionBuilder().
		SetParameters(params).
		SetRemainingAccountInfo(l.hooks.info)
	var err error
	if builder.AccountMetaSlice, err = l.depositAccounts(1 << params.Index); err != nil {
		return nil, err
	}
	return builder.ValidateAndBuild()
}

// depositTransfers are the transfers of both tokens from user's accounts to the
// pool.
func (p Pool) depositTransfers(userX, userY, user, authority solana.PublicKey) []hookTransfer {
	return []hookTransfer{
		{kind: dlmmproidl.AccountsType_TransferHookX, token: p.tokenX(), source: userX, destination: p.Data.ReserveX, authority: authority, user: user},
		{kind: dlmmproidl.AccountsType_TransferHookY, token: p.tokenY(), source: userY, destination: p.Data.ReserveY, authority: authority, user: user},
	}
}

// withdrawTransfers are the transfers of both tokens from the pool to user's
// accounts.
func (p Pool) withdrawTransfers(userX, userY, user solana.PublicKey) []hookTransfer {
	return []hookTransfer{
		{kind: dlmmproidl.AccountsType_TransferHookX, token: p.tokenX(), source: p.Data.ReserveX, destination: userX, authority: PoolAuthority, user: user},
		{kind: dlmmproidl.AccountsType_TransferHookY, token: p.tokenY(), source: p.Data.ReserveY, destination: userY, authority: PoolAuthority, user: user},
	}
}

// depositAccounts returns the accounts of a deposit into the ranges of a bitmap.
// They are the same in every instruction that deposits.
func (l liquidityCall) depositAccounts(bitmap uint64) (solana.AccountMetaSlice, error) {
	pool := l.Position.Pool
	extension, tickArrays, err := l.Position.liquidityAccounts(bitmap)
	if err != nil {
		return nil, err
	}
	builder := dlmmproidl.NewAddLiquidityInstructionBuilder().
		SetPoolAccount(pool.Address).
		SetPoolAuthorityAccount(PoolAuthority).
		SetPositionAccount(l.Position.Address).
		SetNftAccountAccount(l.NFTAccount).
		SetUserTokenXAccount(l.tokenX.address).
		SetUserTokenYAccount(l.tokenY.address).
		SetReserveXAccount(pool.Data.ReserveX).
		SetReserveYAccount(pool.Data.ReserveY).
		SetTokenXMintAccount(pool.Data.TokenXMint).
		SetTokenYMintAccount(pool.Data.TokenYMint).
		SetSignerAccount(l.signer()).
		SetTokenXProgramAccount(tokenProgram(pool.Data.TokenXFlag)).
		SetTokenYProgramAccount(tokenProgram(pool.Data.TokenYFlag)).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID)
	if !extension.IsZero() {
		builder.SetTickArrayBitmapExtensionAccount(extension)
	}
	return slices.Concat(builder.AccountMetaSlice, l.hooks.metas, tickArrays), nil
}

// liquidityAccounts returns the accounts that a change of liquidity in the
// ranges of a bitmap needs. The bitmap extension is zero when it needs none.
func (p Position) liquidityAccounts(bitmap uint64) (extension solana.PublicKey, tickArrays solana.AccountMetaSlice, err error) {
	_, ranges, err := p.selectRanges(RangeIndexes(bitmap))
	if err != nil {
		return solana.PublicKey{}, nil, err
	}
	indexes := rangeTickArrayIndexes(p.Pool.Data.TickSpacing, ranges)
	if extension, err = outerBitmap(p.Pool, indexes); err != nil {
		return solana.PublicKey{}, nil, err
	}
	tickArrays, err = tickArrayMetas(p.Pool.Address, indexes)
	return extension, tickArrays, err
}

// RemoveLiquidityParams are the parameters of [Client.RemoveLiquidity].
type RemoveLiquidityParams struct {
	PositionParams
	// Payer signs, and pays for the token accounts that have to be created. It
	// defaults to the signer of the position.
	Payer solana.PublicKey
	// Receiver gets the tokens. It defaults to Owner, and a delegate cannot choose
	// another. SOL stays wrapped unless Receiver is the signer of the
	// position.
	Receiver solana.PublicKey
	// Liquidity is what to remove from the unlocked liquidity of each range.
	Liquidity []RangeLiquidity
	// MinAmountX and MinAmountY are the least to receive, after transfer fees.
	MinAmountX, MinAmountY uint64
}

// RemoveLiquidity builds a withdrawal of a set liquidity per range. Fees and
// rewards stay to be claimed.
func (c *Client) RemoveLiquidity(ctx context.Context, params RemoveLiquidityParams) ([]solana.Instruction, error) {
	bitmap, liquidities, err := rangeLiquidities(params.Liquidity)
	if err != nil {
		return nil, err
	}
	withdrawal, err := c.openWithdrawal(ctx, params.PositionParams, params.Payer, params.Receiver)
	if err != nil {
		return nil, err
	}
	builder := dlmmproidl.NewRemoveLiquidityInstructionBuilder().
		SetParameters(dlmmproidl.RemoveLiquidityParameters{
			MinAmountX:            params.MinAmountX,
			MinAmountY:            params.MinAmountY,
			ExpectedLayoutVersion: params.layoutVersion(),
			Bitmap:                bitmap,
			Liquidities:           liquidities,
		}).
		SetRemainingAccountInfo(withdrawal.hooks.info)
	if builder.AccountMetaSlice, err = withdrawal.withdrawalAccounts(bitmap); err != nil {
		return nil, err
	}
	remove, err := builder.ValidateAndBuild()
	if err != nil {
		return nil, err
	}
	return wrap(remove, withdrawal.tokenX, withdrawal.tokenY), nil
}

// RemoveLiquidityByShareParams are the parameters of
// [Client.RemoveLiquidityByShare].
type RemoveLiquidityByShareParams struct {
	PositionParams
	// Payer signs, and pays for the token accounts that have to be created. It
	// defaults to the signer of the position.
	Payer solana.PublicKey
	// Receiver gets the tokens. It defaults to Owner, and a delegate cannot choose
	// another. SOL stays wrapped unless Receiver is the signer of the
	// position.
	Receiver solana.PublicKey
	// Ranges are the indexes of the ranges to withdraw from. It defaults to all.
	Ranges []int
	// Bps is the share of each range's unlocked liquidity to remove, in basis
	// points. [BasisPointMax] removes all of it.
	Bps uint16
	// MinAmountX and MinAmountY are the least to receive, after transfer fees.
	MinAmountX, MinAmountY uint64
}

// RemoveLiquidityByShare builds a withdrawal of a share of the unlocked
// liquidity. Fees and rewards stay to be claimed.
func (c *Client) RemoveLiquidityByShare(ctx context.Context, params RemoveLiquidityByShareParams) ([]solana.Instruction, error) {
	if err := checkShare(params.Bps); err != nil {
		return nil, err
	}
	bitmap, _, err := params.Position.selectRanges(params.Ranges)
	if err != nil {
		return nil, err
	}
	withdrawal, err := c.openWithdrawal(ctx, params.PositionParams, params.Payer, params.Receiver)
	if err != nil {
		return nil, err
	}
	builder := dlmmproidl.NewRemoveLiquidityByBpsInstructionBuilder().
		SetParameters(dlmmproidl.RemoveLiquidityByBpsParameters{
			MinAmountX:            params.MinAmountX,
			MinAmountY:            params.MinAmountY,
			ExpectedLayoutVersion: params.layoutVersion(),
			Bps:                   params.Bps,
			Bitmap:                &bitmap,
		}).
		SetRemainingAccountInfo(withdrawal.hooks.info)
	if builder.AccountMetaSlice, err = withdrawal.withdrawalAccounts(bitmap); err != nil {
		return nil, err
	}
	remove, err := builder.ValidateAndBuild()
	if err != nil {
		return nil, err
	}
	return wrap(remove, withdrawal.tokenX, withdrawal.tokenY), nil
}

func (c *Client) openWithdrawal(ctx context.Context, p PositionParams, payer, receiver solana.PublicKey) (liquidityCall, error) {
	p, err := p.resolve()
	if err != nil {
		return liquidityCall{}, err
	}
	if receiver, err = p.receiver(receiver); err != nil {
		return liquidityCall{}, err
	}
	pool, payer := p.Position.Pool, orDefault(payer, p.signer())
	call := liquidityCall{PositionParams: p}
	if call.tokenX, err = openTokenAccount(payer, receiver, p.signer(), pool.tokenX()); err != nil {
		return liquidityCall{}, err
	}
	if call.tokenY, err = openTokenAccount(payer, receiver, p.signer(), pool.tokenY()); err != nil {
		return liquidityCall{}, err
	}
	call.hooks, err = c.resolveHooks(ctx, pool.withdrawTransfers(call.tokenX.address, call.tokenY.address, receiver)...)
	return call, err
}

// withdrawalAccounts is depositAccounts for the instructions that remove
// liquidity.
func (l liquidityCall) withdrawalAccounts(bitmap uint64) (solana.AccountMetaSlice, error) {
	pool := l.Position.Pool
	extension, tickArrays, err := l.Position.liquidityAccounts(bitmap)
	if err != nil {
		return nil, err
	}
	builder := dlmmproidl.NewRemoveLiquidityInstructionBuilder().
		SetPoolAccount(pool.Address).
		SetPoolAuthorityAccount(PoolAuthority).
		SetPositionAccount(l.Position.Address).
		SetNftAccountAccount(l.NFTAccount).
		SetUserTokenXAccount(l.tokenX.address).
		SetUserTokenYAccount(l.tokenY.address).
		SetReserveXAccount(pool.Data.ReserveX).
		SetReserveYAccount(pool.Data.ReserveY).
		SetTokenXMintAccount(pool.Data.TokenXMint).
		SetTokenYMintAccount(pool.Data.TokenYMint).
		SetSignerAccount(l.signer()).
		SetTokenXProgramAccount(tokenProgram(pool.Data.TokenXFlag)).
		SetTokenYProgramAccount(tokenProgram(pool.Data.TokenYFlag)).
		SetMemoProgramAccount(solana.MemoProgramID).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID)
	if !extension.IsZero() {
		builder.SetTickArrayBitmapExtensionAccount(extension)
	}
	return slices.Concat(builder.AccountMetaSlice, l.hooks.metas, tickArrays), nil
}

// rangeLiquidities returns a bitmap of ranges and their liquidity in the order
// of the bits.
func rangeLiquidities(ranges []RangeLiquidity) (uint64, []bin.Uint128, error) {
	sorted := slices.SortedFunc(slices.Values(ranges), func(a, b RangeLiquidity) int { return a.Index - b.Index })
	indexes, liquidities := make([]int, len(sorted)), make([]bin.Uint128, len(sorted))
	for i, r := range sorted {
		if r.Liquidity == nil || r.Liquidity.Sign() <= 0 || r.Liquidity.Cmp(maxI128) > 0 {
			return 0, nil, fmt.Errorf("%w: liquidity %v of range %d", ErrInvalidParameter, r.Liquidity, r.Index)
		}
		indexes[i] = r.Index
		var err error
		if liquidities[i], err = toU128("liquidity", r.Liquidity); err != nil {
			return 0, nil, err
		}
	}
	bitmap, err := someRanges(indexes)
	return bitmap, liquidities, err
}

// someRanges is RangeBitmap for at least one range.
func someRanges(indexes []int) (uint64, error) {
	if len(indexes) == 0 {
		return 0, fmt.Errorf("%w: no range is named", ErrInvalidParameter)
	}
	return RangeBitmap(indexes...)
}

func checkShare(bps uint16) error {
	if bps == 0 || bps > BasisPointMax {
		return fmt.Errorf("%w: share of %d bps", ErrInvalidParameter, bps)
	}
	return nil
}
