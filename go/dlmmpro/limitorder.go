package dlmmpro

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"

	"github.com/gagliardetto/solana-go"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// OpenLimitOrderParams are the parameters of [Client.OpenLimitOrder].
type OpenLimitOrderParams struct {
	Pool Pool
	// Owner pays the tokens, signs, and gets the limit order's NFT.
	Owner solana.PublicKey
	// Payer signs, and pays for the accounts. It defaults to Owner.
	Payer solana.PublicKey
	// NFTMint is the address of a new keypair, which signs.
	NFTMint solana.PublicKey
	// IsAsk sells token X, at ticks above the current one. Otherwise the order
	// sells token Y, at the current tick and below.
	IsAsk bool
	// Ticks are up to [MaxLimitOrderTicks] ticks. See [Shape.OrderTicks].
	Ticks []OrderTick
	// Band makes Ticks relative to the current tick, and sets where that has to be
	// when the order opens. See [RelativeBand]. Optional.
	Band *TickBand
	// MaxAmount is the most to pay, transfer fee included.
	MaxAmount uint64
	// Referral is the wallet that can get a share of the order's fees. Optional.
	Referral solana.PublicKey
}

// OpenLimitOrder builds a limit order, and returns its address. Tick arrays that
// do not exist yet are created with it.
func (c *Client) OpenLimitOrder(ctx context.Context, params OpenLimitOrderParams) (solana.PublicKey, []solana.Instruction, error) {
	pool := params.Pool
	parameters, amount, err := params.parameters()
	if err != nil {
		return solana.PublicKey{}, nil, err
	}
	err = errors.Join(requireKey("owner", params.Owner), requireKey("NFT mint", params.NFTMint))
	if err != nil {
		return solana.PublicKey{}, nil, err
	}
	order, err := FindLimitOrderAddress(params.NFTMint)
	if err != nil {
		return solana.PublicKey{}, nil, err
	}
	nftAccount, err := FindNFTAccount(params.Owner, params.NFTMint)
	if err != nil {
		return solana.PublicKey{}, nil, err
	}
	indexes := orderTickArrayIndexes(pool.Data.TickSpacing, params.Ticks, params.Band)
	tickArrays, err := tickArrayMetas(pool.Address, indexes)
	if err != nil {
		return solana.PublicKey{}, nil, err
	}
	extension, err := outerBitmap(pool, indexes)
	if err != nil {
		return solana.PublicKey{}, nil, err
	}
	sold, hookKind := pool.tokenY(), dlmmproidl.AccountsType_TransferHookY
	if params.IsAsk {
		sold, hookKind = pool.tokenX(), dlmmproidl.AccountsType_TransferHookX
	}
	payer := orDefault(params.Payer, params.Owner)
	paying, err := openPayingAccount(payer, params.Owner, sold, amount)
	if err != nil {
		return solana.PublicKey{}, nil, err
	}
	hooks, err := c.resolveHooks(ctx, hookTransfer{
		kind: hookKind, token: sold, source: paying.address, destination: sold.vault, authority: params.Owner, user: params.Owner,
	})
	if err != nil {
		return solana.PublicKey{}, nil, err
	}
	builder := dlmmproidl.NewOpenLimitOrderInstructionBuilder().
		SetParameters(parameters).
		SetRemainingAccountInfo(hooks.info).
		SetPoolAccount(pool.Address).
		SetPoolAuthorityAccount(PoolAuthority).
		SetNftMintAccount(params.NFTMint).
		SetNftAccountAccount(nftAccount).
		SetReserveAccount(sold.vault).
		SetTokenMintAccount(sold.mint).
		SetLimitOrderAccount(order).
		SetUserTokenAccount(paying.address).
		SetPayerAccount(payer).
		SetOwnerAccount(params.Owner).
		SetTokenProgramAccount(sold.program).
		SetToken2022ProgramAccount(solana.Token2022ProgramID).
		SetSystemProgramAccount(solana.SystemProgramID).
		SetAssociatedTokenProgramAccount(solana.SPLAssociatedTokenAccountProgramID).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID)
	if !extension.IsZero() {
		builder.SetTickArrayBitmapExtensionAccount(extension)
	}
	if !params.Referral.IsZero() {
		builder.SetReferralAccount(params.Referral)
	}
	builder.AccountMetaSlice = slices.Concat(builder.AccountMetaSlice, hooks.metas, tickArrays)
	open, err := builder.ValidateAndBuild()
	if err != nil {
		return solana.PublicKey{}, nil, err
	}
	return order, wrap(open, paying), nil
}

// parameters also returns the sum of the amounts.
func (p OpenLimitOrderParams) parameters() (dlmmproidl.OpenLimitOrderParameters, uint64, error) {
	params := dlmmproidl.OpenLimitOrderParameters{IsAskSide: p.IsAsk, MaxAmount: p.MaxAmount}
	spacing := p.Pool.Data.TickSpacing
	if err := checkTickSpacing(spacing); err != nil {
		return params, 0, err
	}
	if p.Band != nil {
		if p.Band.MinID > p.Band.MaxID || p.Band.MinID%int32(spacing) != 0 || p.Band.MaxID%int32(spacing) != 0 {
			return params, 0, fmt.Errorf("%w: band %d to %d with tick spacing %d", ErrInvalidParameter, p.Band.MinID, p.Band.MaxID, spacing)
		}
		params.RelativeTick = &dlmmproidl.RelativeTick{SpacingAlignedMinTickId: p.Band.MinID, SpacingAlignedMaxTickId: p.Band.MaxID}
	}
	if len(p.Ticks) == 0 || len(p.Ticks) > MaxLimitOrderTicks {
		return params, 0, fmt.Errorf("%w: limit order with %d ticks", ErrInvalidParameter, len(p.Ticks))
	}
	ticks := slices.SortedFunc(slices.Values(p.Ticks), func(a, b OrderTick) int { return cmp.Compare(a.TickID, b.TickID) })
	var total uint64
	for i, tick := range ticks {
		if tick.Amount == 0 || p.Band == nil && !IsUsableTick(tick.TickID, spacing) || i > 0 && ticks[i-1].TickID == tick.TickID {
			return params, 0, fmt.Errorf("%w: amount %d at tick %d", ErrInvalidParameter, tick.Amount, tick.TickID)
		}
		var err error
		if total, err = addU64(total, tick.Amount); err != nil {
			return params, 0, err
		}
		params.Ticks = append(params.Ticks, dlmmproidl.TickLimitOrderAmount{Id: tick.TickID, Amount: tick.Amount})
	}
	if total > p.MaxAmount {
		return params, 0, fmt.Errorf("%w: the ticks sell %d, over the maximum of %d", ErrInvalidParameter, total, p.MaxAmount)
	}
	return params, total, nil
}

// orderTickArrayIndexes returns the tick arrays that an order can land in. For a
// relative order these are all that its band can put a tick into.
func orderTickArrayIndexes(tickSpacing uint16, ticks []OrderTick, band *TickBand) []int32 {
	var indexes []int32
	for _, tick := range ticks {
		if band == nil {
			indexes = append(indexes, TickArrayIndex(tick.TickID, tickSpacing))
			continue
		}
		spacing := int64(tickSpacing)
		lowest := max(int64(band.MinID)+int64(tick.TickID)*spacing, MinTickID/spacing*spacing)
		highest := min(int64(band.MaxID)+int64(tick.TickID)*spacing, MaxTickID/spacing*spacing)
		if lowest > highest {
			continue
		}
		for index := TickArrayIndex(int32(lowest), tickSpacing); index <= TickArrayIndex(int32(highest), tickSpacing); index++ {
			indexes = append(indexes, index)
		}
	}
	slices.Sort(indexes)
	return slices.Compact(indexes)
}

// CancelLimitOrderParams are the parameters of [Client.CancelLimitOrder].
type CancelLimitOrderParams struct {
	LimitOrder LimitOrder
	// Owner holds the limit order's NFT, and signs unless Delegate is set.
	Owner solana.PublicKey
	// Delegate signs in place of Owner. See [Client.UpdateLimitOrderDelegate].
	Delegate solana.PublicKey
	// NFTAccount is the token account that holds the NFT. It defaults to Owner's
	// associated token account.
	NFTAccount solana.PublicKey
	// Payer signs, and pays for the token accounts that have to be created. It
	// defaults to the one of Owner and Delegate that signs.
	Payer solana.PublicKey
	// Receiver gets the tokens. It defaults to Owner, and a delegate cannot choose
	// another. SOL stays wrapped unless Receiver is the one of
	// Owner and Delegate that signs.
	Receiver solana.PublicKey
	// TickIDs are the ticks to cancel. It defaults to all that are left.
	TickIDs []int32
	// MinAmountX and MinAmountY are the least to receive, after transfer fees.
	MinAmountX, MinAmountY uint64
	// ReferralTokenAccount gets the referral's share of the fees that the order
	// earned. It is a token account of the limit order's referral for the token
	// that [LimitOrder.FeeMint] returns. Optional.
	ReferralTokenAccount solana.PublicKey
}

// CancelLimitOrder builds the withdrawal of a limit order from some of its
// ticks: what was filled with its fees, and what was not.
func (c *Client) CancelLimitOrder(ctx context.Context, params CancelLimitOrderParams) ([]solana.Instruction, error) {
	order, pool := params.LimitOrder, params.LimitOrder.Pool
	tickIDs, err := order.selectTicks(params.TickIDs)
	if err != nil {
		return nil, err
	}
	nftAccount, err := holderAccount(params.NFTAccount, params.Owner, order.Data.NftMint)
	if err != nil {
		return nil, err
	}
	signer := orDefault(params.Delegate, params.Owner)
	receiver, err := ownerUnlessSigning(params.Receiver, params.Owner, signer)
	if err != nil {
		return nil, err
	}
	payer := orDefault(params.Payer, signer)
	tokenX, err := openTokenAccount(payer, receiver, signer, pool.tokenX())
	if err != nil {
		return nil, err
	}
	tokenY, err := openTokenAccount(payer, receiver, signer, pool.tokenY())
	if err != nil {
		return nil, err
	}
	transfers := pool.withdrawTransfers(tokenX.address, tokenY.address, receiver)
	if !params.ReferralTokenAccount.IsZero() {
		transfers = append(transfers, pool.referralTransfer(order.feesInTokenX(), params.ReferralTokenAccount))
	}
	hooks, err := c.resolveHooks(ctx, transfers...)
	if err != nil {
		return nil, err
	}
	indexes := tickArrayIndexes(pool.Data.TickSpacing, tickIDs...)
	tickArrays, err := tickArrayMetas(pool.Address, indexes)
	if err != nil {
		return nil, err
	}
	extension, err := outerBitmap(pool, indexes)
	if err != nil {
		return nil, err
	}
	builder := dlmmproidl.NewCancelLimitOrderInstructionBuilder().
		SetParameters(dlmmproidl.CancelLimitOrderParameters{
			TickIds:    tickIDs,
			MinAmountX: params.MinAmountX,
			MinAmountY: params.MinAmountY,
		}).
		SetRemainingAccountInfo(hooks.info).
		SetPoolAccount(pool.Address).
		SetPoolAuthorityAccount(PoolAuthority).
		SetReserveXAccount(pool.Data.ReserveX).
		SetReserveYAccount(pool.Data.ReserveY).
		SetTokenXMintAccount(pool.Data.TokenXMint).
		SetTokenYMintAccount(pool.Data.TokenYMint).
		SetLimitOrderAccount(order.Address).
		SetNftAccountAccount(nftAccount).
		SetUserTokenXAccount(tokenX.address).
		SetUserTokenYAccount(tokenY.address).
		SetSignerAccount(signer).
		SetTokenXProgramAccount(tokenProgram(pool.Data.TokenXFlag)).
		SetTokenYProgramAccount(tokenProgram(pool.Data.TokenYFlag)).
		SetMemoProgramAccount(solana.MemoProgramID).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID)
	if !extension.IsZero() {
		builder.SetTickArrayBitmapExtensionAccount(extension)
	}
	if !params.ReferralTokenAccount.IsZero() {
		builder.SetReferralTokenAccount(params.ReferralTokenAccount)
	}
	builder.AccountMetaSlice = slices.Concat(builder.AccountMetaSlice, hooks.metas, tickArrays)
	cancel, err := builder.ValidateAndBuild()
	if err != nil {
		return nil, err
	}
	return wrap(cancel, tokenX, tokenY), nil
}

// selectTicks returns ticks of the order in ascending order. None select all
// that were not canceled.
func (o LimitOrder) selectTicks(tickIDs []int32) ([]int32, error) {
	selected := slices.Sorted(slices.Values(tickIDs))
	if len(selected) == 0 {
		for _, tick := range o.Ticks {
			if !tick.IsCanceled() {
				selected = append(selected, tick.TickID)
			}
		}
		slices.Sort(selected)
	}
	if len(selected) == 0 {
		return nil, fmt.Errorf("%w: limit order %s is canceled already", ErrInvalidParameter, o.Address)
	}
	return slices.Compact(selected), nil
}

// FeeMint returns the token that the limit order earns its fees in. An order
// that is canceled at all of its ticks earns none.
func (o LimitOrder) FeeMint() solana.PublicKey {
	if o.feesInTokenX() {
		return o.Pool.Data.TokenXMint
	}
	return o.Pool.Data.TokenYMint
}

func (o LimitOrder) feesInTokenX() bool {
	// A canceled tick has lost its side.
	isAsk := slices.ContainsFunc(o.Ticks, func(tick LimitOrderTick) bool { return tick.IsAsk })
	return isAsk && CollectFeeMode(o.Pool.Data.CollectFeeMode) == CollectFeeModeOutputToken
}

// referralTransfer is the transfer of a fee from the pool to a referral.
func (p Pool) referralTransfer(feesInTokenX bool, referral solana.PublicKey) hookTransfer {
	token := p.tokenY()
	if feesInTokenX {
		token = p.tokenX()
	}
	return hookTransfer{
		kind:        dlmmproidl.AccountsType_TransferHookReferral,
		token:       token,
		source:      token.vault,
		destination: referral,
		authority:   PoolAuthority,
	}
}

// CloseLimitOrderParams are the parameters of [Client.CloseLimitOrder].
type CloseLimitOrderParams struct {
	LimitOrder LimitOrder
	// Owner holds the limit order's NFT, and signs.
	Owner solana.PublicKey
	// NFTAccount is the token account that holds the NFT. It defaults to Owner's
	// associated token account.
	NFTAccount solana.PublicKey
	// RentReceiver gets the rent of the accounts. It defaults to Owner.
	RentReceiver solana.PublicKey
}

// CloseLimitOrder builds the closing of a limit order that is canceled at all of
// its ticks. Its NFT is burned.
func (c *Client) CloseLimitOrder(params CloseLimitOrderParams) ([]solana.Instruction, error) {
	order := params.LimitOrder
	nftAccount, err := holderAccount(params.NFTAccount, params.Owner, order.Data.NftMint)
	if err != nil {
		return nil, err
	}
	tickIDs := make([]int32, len(order.Ticks))
	for i, tick := range order.Ticks {
		tickIDs[i] = tick.TickID
	}
	tickArrays, err := tickArrayMetas(order.Pool.Address, tickArrayIndexes(order.Pool.Data.TickSpacing, tickIDs...))
	if err != nil {
		return nil, err
	}
	builder := dlmmproidl.NewCloseLimitOrderInstructionBuilder().
		SetPoolAccount(order.Pool.Address).
		SetPoolAuthorityAccount(PoolAuthority).
		SetLimitOrderAccount(order.Address).
		SetNftMintAccount(order.Data.NftMint).
		SetNftAccountAccount(nftAccount).
		SetOwnerAccount(params.Owner).
		SetRentReceiverAccount(orDefault(params.RentReceiver, params.Owner)).
		SetTokenProgramAccount(solana.Token2022ProgramID).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID)
	builder.AccountMetaSlice = append(builder.AccountMetaSlice, tickArrays...)
	closing, err := builder.ValidateAndBuild()
	if err != nil {
		return nil, err
	}
	return []solana.Instruction{closing}, nil
}
