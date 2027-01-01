package dlmmpro

import (
	"fmt"
	"math/big"

	"github.com/gagliardetto/solana-go"
	token2022 "github.com/gagliardetto/solana-go/programs/token-2022"
	"github.com/gagliardetto/solana-go/sysvar"
)

// QuoteParams is a swap to quote.
type QuoteParams struct {
	State SwapState
	// AmountIn is before the transfer fee.
	AmountIn    uint64
	SlippageBps uint16
	HasReferral bool
	// Swapper only matters for the wallet that may swap before activation.
	Swapper solana.PublicKey
}

// SwapQuote is the result of a swap.
type SwapQuote struct {
	// AmountIn is taken from the user, before the transfer fee.
	AmountIn uint64
	// AmountOut is what the user receives, after the transfer fee.
	AmountOut uint64
	// MinAmountOut is AmountOut less the slippage.
	MinAmountOut uint64
	// AmountLeft is input that stays with the user.
	AmountLeft                    uint64
	TransferFeeIn, TransferFeeOut uint64
	// The trading fee, by who gets it.
	LiquidityFee, LimitOrderFee, ProtocolFee, ReferralFee, PartnerFee uint64
	// FeesInTokenX tells the token of the trading fee.
	FeesInTokenX bool
	// SqrtPrice, TickID and Liquidity are the pool after the swap.
	SqrtPrice *big.Int
	TickID    int32
	Liquidity *big.Int
	// TickArrays are the indexes of the tick arrays that the swap crossed.
	TickArrays []int32
}

// PartialFillQuoteParams is a partial fill to quote.
type PartialFillQuoteParams struct {
	QuoteParams
	// TickIDLimit is the tick that the price must not move past. It does not have
	// to be a multiple of the tick spacing. nil fills as far as the tick arrays
	// reach.
	TickIDLimit *int32
}

// QuoteExactIn quotes a swap of all of AmountIn. The swap instruction fails when
// it cannot use all of it, so that is [ErrInsufficientLiquidity] and not a
// quote.
func QuoteExactIn(params QuoteParams) (SwapQuote, error) {
	if err := checkSwap(params); err != nil {
		return SwapQuote{}, err
	}
	walk, transferFeeIn, err := walkSwap(params, nil)
	if err != nil {
		return SwapQuote{}, err
	}
	if walk.amountLeft != 0 {
		return SwapQuote{}, fmt.Errorf("%w: %d of the input is left over", ErrInsufficientLiquidity, walk.amountLeft)
	}
	quote, err := walk.quote(params)
	if err != nil {
		return SwapQuote{}, err
	}
	quote.AmountIn, quote.TransferFeeIn = params.AmountIn, transferFeeIn
	return quote, nil
}

// QuotePartialFill quotes a swap that fills what it can and leaves the rest with
// the user. Without a tick id limit it is [ErrNothingFilled] when none of the
// input is used. With one, a quote can use no input and still move the price.
func QuotePartialFill(params PartialFillQuoteParams) (SwapQuote, error) {
	if err := checkTickIDLimit(params.TickIDLimit); err != nil {
		return SwapQuote{}, err
	}
	if err := checkSwap(params.QuoteParams); err != nil {
		return SwapQuote{}, err
	}
	pool := params.State.Pool
	limit := params.TickIDLimit
	if limit != nil && !isAhead(params.State.SwapForY, *limit, pool.Data.TickCurrentId) {
		return SwapQuote{
			AmountLeft:   params.AmountIn,
			FeesInTokenX: feesInTokenX(pool, params.State.SwapForY),
			SqrtPrice:    pool.Data.SqrtPrice.BigInt(),
			TickID:       pool.Data.TickCurrentId,
			Liquidity:    pool.Data.Liquidity.BigInt(),
		}, nil
	}

	walk, transferFeeIn, err := walkSwap(params.QuoteParams, limit)
	if err != nil {
		return SwapQuote{}, err
	}
	used := walk.amountIn - walk.amountLeft
	if limit == nil && used == 0 {
		return SwapQuote{}, ErrNothingFilled
	}
	quote, err := walk.quote(params.QuoteParams)
	if err != nil {
		return SwapQuote{}, err
	}
	quote.AmountIn, quote.TransferFeeIn = params.AmountIn, transferFeeIn
	if walk.amountLeft != 0 {
		fee := params.State.transferFeeIn()
		if quote.AmountIn, err = includeTransferFee(fee, used); err != nil {
			return SwapQuote{}, fmt.Errorf("%w: transfer fee on %d: %w", ErrMathOverflow, used, err)
		}
		quote.TransferFeeIn = quote.AmountIn - used
	}
	if quote.AmountLeft, err = subU64(params.AmountIn, quote.AmountIn); err != nil {
		return SwapQuote{}, err
	}
	return quote, nil
}

// CanSwap tells if swapper can swap in the pool at clock. swapper may be zero.
func CanSwap(pool Pool, clock sysvar.Clock, swapper solana.PublicKey) (bool, error) {
	point, err := poolPoint(pool, clock)
	if err != nil {
		return false, err
	}
	if PoolStatus(pool.Data.PoolStatus)&PoolStatusSwapDisabled != 0 {
		return false, nil
	}
	if pool.Activation == nil || !swapper.IsZero() && swapper == pool.Activation.WhitelistedSwap {
		return true, nil
	}
	for _, activation := range pool.Activation.Activations {
		if !activation.CanSwap(point) {
			return false, nil
		}
	}
	return true, nil
}

// checkSwap checks what every quote needs.
func checkSwap(params QuoteParams) error {
	state := params.State
	if err := checkSlippage(params.SlippageBps); err != nil {
		return err
	}
	if params.AmountIn == 0 {
		return fmt.Errorf("%w: amount in is 0", ErrInvalidParameter)
	}
	if extension := state.BitmapExtension; extension != nil && extension.Pool != state.Pool.Address {
		return fmt.Errorf("%w: the bitmap extension is of pool %s", ErrInvalidParameter, extension.Pool)
	}
	open, err := CanSwap(state.Pool, state.Clock, params.Swapper)
	if err != nil {
		return err
	}
	if !open {
		return fmt.Errorf("%w: pool %s", ErrSwapDisabled, state.Pool.Address)
	}
	if mode := CollectFeeMode(state.Pool.Data.CollectFeeMode); mode > CollectFeeModeOnlyY {
		return fmt.Errorf("%w: collect fee mode %d", ErrInvalidParameter, mode)
	}
	return nil
}

// feesInTokenX tells if the trading fee is in token X, which is only when token
// X leaves a pool that collects in the output token.
func feesInTokenX(pool Pool, swapForY bool) bool {
	return !swapForY && CollectFeeMode(pool.Data.CollectFeeMode) == CollectFeeModeOutputToken
}

func (s SwapState) transferFeeIn() token2022.TransferFee {
	if s.SwapForY {
		return s.TransferFees.TokenX
	}
	return s.TransferFees.TokenY
}

func (s SwapState) transferFeeOut() token2022.TransferFee {
	if s.SwapForY {
		return s.TransferFees.TokenY
	}
	return s.TransferFees.TokenX
}

// takeTransferFee returns what arrives of amount and what the mint keeps.
func takeTransferFee(fee token2022.TransferFee, amount uint64) (received, kept uint64, err error) {
	if kept, err = fee.CalculateFee(amount); err != nil {
		return 0, 0, fmt.Errorf("%w: transfer fee on %d: %w", ErrMathOverflow, amount, err)
	}
	received, err = subU64(amount, kept)
	return received, kept, err
}

// quote returns what the walk came to. The input amounts are left to the caller.
func (w *swapWalk) quote(params QuoteParams) (SwapQuote, error) {
	pool := params.State.Pool
	quote := SwapQuote{
		LiquidityFee:  w.fees.liquidity,
		LimitOrderFee: w.fees.order,
		FeesInTokenX:  feesInTokenX(pool, w.swapForY),
		SqrtPrice:     w.sqrtPrice,
		TickID:        w.tickID,
		Liquidity:     w.liquidity,
		TickArrays:    w.tickArrays,
	}
	var err error
	if quote.ProtocolFee, quote.ReferralFee, quote.PartnerFee, err = w.fees.splitProtocolFee(pool, w.protocolFeeBps, params.HasReferral); err != nil {
		return SwapQuote{}, err
	}
	quote.AmountOut, quote.TransferFeeOut, err = takeTransferFee(params.State.transferFeeOut(), w.amountOut)
	if err != nil {
		return SwapQuote{}, err
	}
	quote.MinAmountOut, err = MinWithSlippage(quote.AmountOut, params.SlippageBps)
	return quote, err
}

// splitProtocolFee takes the referral's and the partner's shares out of the
// protocol fee.
func (f swapFees) splitProtocolFee(pool Pool, protocolFeeBps uint64, hasReferral bool) (protocol, referral, partner uint64, err error) {
	if protocol, err = addU64(f.protocolOnLiquidity, f.protocolOnOrder); err != nil {
		return 0, 0, 0, err
	}
	if hasReferral {
		// A referral earns on the fee of a limit order fill only as much as on
		// that of a fill from positions.
		orderTotal, err := addU64(f.order, f.protocolOnOrder)
		if err != nil {
			return 0, 0, 0, err
		}
		shared := min(bpsOf(orderTotal, protocolFeeBps), f.protocolOnOrder)
		base, err := addU64(shared, f.protocolOnLiquidity)
		if err != nil {
			return 0, 0, 0, err
		}
		referral = bpsOf(base, HostFeeBps)
		protocol -= referral
	}
	if !pool.Data.PoolPartner.Partner.IsZero() {
		if partner, err = mulDivU64(protocol, uint64(pool.Data.PartnerFeeBps), BasisPointMax, roundDown); err != nil {
			return 0, 0, 0, err
		}
		if protocol, err = subU64(protocol, partner); err != nil {
			return 0, 0, 0, err
		}
	}
	return protocol, referral, partner, nil
}
