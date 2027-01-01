package dlmmpro

import (
	"context"
	"fmt"
	"slices"

	"github.com/gagliardetto/solana-go"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// SwapParams are the parameters of [Client.Swap].
type SwapParams struct {
	// State is what the swap was quoted from. The swap can cross the tick arrays
	// in it.
	State SwapState
	// User pays the input, and signs.
	User solana.PublicKey
	// Payer signs, and pays for the token accounts that have to be created. It
	// defaults to User.
	Payer solana.PublicKey
	// Receiver gets the output. It defaults to User. SOL stays wrapped for anyone
	// else.
	Receiver solana.PublicKey
	// AmountIn is before the transfer fee.
	AmountIn uint64
	// MinAmountOut is the least to receive, after the transfer fee.
	MinAmountOut uint64
	// ReferralTokenAccount gets a share of the protocol fee. It is for the token
	// that [SwapState.FeeMint] returns. Optional.
	ReferralTokenAccount solana.PublicKey
}

// Swap builds a swap of all of AmountIn. It fails when the tick arrays cannot
// fill that.
func (c *Client) Swap(ctx context.Context, params SwapParams) ([]solana.Instruction, error) {
	call, err := c.openSwap(ctx, params)
	if err != nil {
		return nil, err
	}
	builder := dlmmproidl.NewSwapInstructionBuilder().
		SetParameters(dlmmproidl.SwapExactInParameters{InputAmount: params.AmountIn, MinimumOutputAmount: params.MinAmountOut}).
		SetRemainingAccountsInfo(call.hooks.info)
	builder.AccountMetaSlice = call.accounts
	swap, err := builder.ValidateAndBuild()
	if err != nil {
		return nil, err
	}
	return wrap(swap, call.input, call.output), nil
}

// SwapPartialFillParams are the parameters of [Client.SwapPartialFill].
type SwapPartialFillParams struct {
	// SwapParams describe the swap. Its AmountIn is the most to pay.
	SwapParams
	// TickIDLimit is the tick that the price must not move past. It does not have
	// to be a multiple of the tick spacing. Optional.
	TickIDLimit *int32
	// FeeLimit bounds the fees. It does not apply when nothing is filled.
	FeeLimit dlmmproidl.FeeLimit
}

// SwapPartialFill builds a swap that fills what it can and leaves the rest with
// the user. With a limit, the price can move to it without a fill.
func (c *Client) SwapPartialFill(ctx context.Context, params SwapPartialFillParams) ([]solana.Instruction, error) {
	if err := checkTickIDLimit(params.TickIDLimit); err != nil {
		return nil, err
	}
	call, err := c.openSwap(ctx, params.SwapParams)
	if err != nil {
		return nil, err
	}
	builder := dlmmproidl.NewSwapPartialFillInstructionBuilder().
		SetParameters(dlmmproidl.SwapPartialFillParameters{
			InputAmount:         params.AmountIn,
			MinimumOutputAmount: params.MinAmountOut,
			TickIdLimit:         params.TickIDLimit,
			FeeLimit:            params.FeeLimit,
		}).
		SetRemainingAccountsInfo(call.hooks.info)
	builder.AccountMetaSlice = call.accounts
	swap, err := builder.ValidateAndBuild()
	if err != nil {
		return nil, err
	}
	return wrap(swap, call.input, call.output), nil
}

// SyncPoolPriceParams are the parameters of [Client.SyncPoolPrice].
type SyncPoolPriceParams struct {
	Pool Pool
	// User signs, and pays the smallest unit of a token if there is liquidity on
	// the way.
	User solana.PublicKey
	// Payer signs, and pays for the token accounts that have to be created. It
	// defaults to User.
	Payer solana.PublicKey
	// TickID is where the price goes. It does not have to be a multiple of the
	// tick spacing.
	TickID int32
}

// SyncPoolPrice builds the move of the price of a pool without liquidity. Where
// there is liquidity or a limit order on the way, the price stops.
func (c *Client) SyncPoolPrice(ctx context.Context, params SyncPoolPriceParams) ([]solana.Instruction, error) {
	target, err := SqrtPriceAtTick(params.TickID)
	if err != nil {
		return nil, err
	}
	price := params.Pool.Price()
	swapForY := price.SqrtPrice.Cmp(target) > 0
	if price.SqrtPrice.Cmp(target) == 0 {
		// A move down to a tick ends below it, and a move up ends on it. Going the
		// same way again changes nothing.
		swapForY = price.TickID < params.TickID
	}
	state, err := c.FetchSwapState(ctx, SwapStateParams{Pool: params.Pool.Address, SwapForY: swapForY, TickIDLimit: &params.TickID})
	if err != nil {
		return nil, err
	}
	// One unit has to reach the pool. At a transfer fee of 100% that would cost the
	// maximum fee of the mint, so the fee limit does not allow such a fill.
	amountIn, err := includeTransferFee(state.transferFeeIn(), 1)
	if err != nil {
		return nil, err
	}
	maxTransferFeeBps := uint16(BasisPointMax - 1)
	return c.SwapPartialFill(ctx, SwapPartialFillParams{
		SwapParams:  SwapParams{State: state, User: params.User, Payer: params.Payer, AmountIn: amountIn},
		TickIDLimit: &params.TickID,
		FeeLimit:    dlmmproidl.FeeLimit{MaxTransferFeeInputMintBps: &maxTransferFeeBps},
	})
}

// FeeMint returns the token that the swap pays its trading fee in.
func (s SwapState) FeeMint() solana.PublicKey {
	if feesInTokenX(s.Pool, s.SwapForY) {
		return s.Pool.Data.TokenXMint
	}
	return s.Pool.Data.TokenYMint
}

// swapCall is what the instructions that swap have in common.
type swapCall struct {
	input, output tokenAccount
	accounts      solana.AccountMetaSlice
	hooks         hookAccounts
}

func (c *Client) openSwap(ctx context.Context, params SwapParams) (swapCall, error) {
	if err := requireKey("user", params.User); err != nil {
		return swapCall{}, err
	}
	if params.AmountIn == 0 {
		return swapCall{}, fmt.Errorf("%w: amount in is 0", ErrInvalidParameter)
	}
	pool, payer, receiver := params.State.Pool, orDefault(params.Payer, params.User), orDefault(params.Receiver, params.User)
	tokenIn, tokenOut := pool.tokenY(), pool.tokenX()
	if params.State.SwapForY {
		tokenIn, tokenOut = tokenOut, tokenIn
	}
	var call swapCall
	var err error
	if call.input, err = openPayingAccount(payer, params.User, tokenIn, params.AmountIn); err != nil {
		return swapCall{}, err
	}
	if call.output, err = openTokenAccount(payer, receiver, params.User, tokenOut); err != nil {
		return swapCall{}, err
	}
	if call.hooks, err = c.resolveHooks(ctx, params.transfers(call.input.address, call.output.address, receiver)...); err != nil {
		return swapCall{}, err
	}
	oracle, err := FindOracleAddress(pool.Address)
	if err != nil {
		return swapCall{}, err
	}
	builder := dlmmproidl.NewSwapInstructionBuilder().
		SetPoolAccount(pool.Address).
		SetPoolAuthorityAccount(PoolAuthority).
		SetReserveXAccount(pool.Data.ReserveX).
		SetReserveYAccount(pool.Data.ReserveY).
		SetUserTokenInAccount(call.input.address).
		SetUserTokenOutAccount(call.output.address).
		SetTokenXMintAccount(pool.Data.TokenXMint).
		SetTokenYMintAccount(pool.Data.TokenYMint).
		SetOracleAccount(oracle).
		SetUserAccount(params.User).
		SetTokenXProgramAccount(tokenProgram(pool.Data.TokenXFlag)).
		SetTokenYProgramAccount(tokenProgram(pool.Data.TokenYFlag)).
		SetMemoProgramAccount(solana.MemoProgramID).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID)
	// The swap looks for its next tick array in the extension too, wherever the
	// price is.
	if pool.Data.IsBitmapExtensionInitialized != 0 {
		extension, err := FindBitmapExtensionAddress(pool.Address)
		if err != nil {
			return swapCall{}, err
		}
		builder.SetTickArrayBitmapExtensionAccount(extension)
	}
	if !params.ReferralTokenAccount.IsZero() {
		builder.SetReferralAccount(params.ReferralTokenAccount)
	}
	call.accounts = slices.Concat(builder.AccountMetaSlice, call.hooks.metas, writable(params.State.TickArrayAddresses()))
	return call, nil
}

// transfers are the transfers of the swap: the input, the output and the
// referral's share of the fee.
func (p SwapParams) transfers(input, output, receiver solana.PublicKey) []hookTransfer {
	pool := p.State.Pool
	transfers := pool.withdrawTransfers(output, output, receiver)
	deposits := pool.depositTransfers(input, input, p.User, p.User)
	// One token goes in, and the other comes out.
	if p.State.SwapForY {
		transfers[0] = deposits[0]
	} else {
		transfers[1] = deposits[1]
	}
	if !p.ReferralTokenAccount.IsZero() {
		transfers = append(transfers, pool.referralTransfer(feesInTokenX(pool, p.State.SwapForY), p.ReferralTokenAccount))
	}
	return transfers
}
