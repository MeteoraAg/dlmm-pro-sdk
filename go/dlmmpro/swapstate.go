package dlmmpro

import (
	"context"

	"github.com/gagliardetto/solana-go"
	"github.com/gagliardetto/solana-go/sysvar"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// defaultMaxTickArrays is how many tick arrays a swap state has when its caller
// does not say.
const defaultMaxTickArrays = 3

// SwapStateParams says which swap to read the accounts of.
type SwapStateParams struct {
	Pool     solana.PublicKey
	SwapForY bool
	// TickIDLimit is only for a partial fill. No tick array past it is read.
	TickIDLimit *int32
	// MaxTickArrays is how far a quote can reach. 0 means 3.
	MaxTickArrays int
}

// SwapState is what a quote of a swap is computed from.
type SwapState struct {
	Pool     Pool
	SwapForY bool
	// BitmapExtension is nil for a pool without one.
	BitmapExtension *dlmmproidl.TickArrayBitmapExtension
	// TickArrays are in traversal order.
	TickArrays   []TickArray
	TransferFees TransferFees
	Clock        sysvar.Clock
}

// FetchSwapState reads the accounts of a swap. It makes two requests, and more
// only when the accounts do not fit in one.
func (c *Client) FetchSwapState(ctx context.Context, params SwapStateParams) (SwapState, error) {
	extensionAddress, err := FindBitmapExtensionAddress(params.Pool)
	if err != nil {
		return SwapState{}, err
	}
	accounts, err := c.fetchRaw(ctx, params.Pool, extensionAddress)
	if err != nil {
		return SwapState{}, err
	}
	state := SwapState{SwapForY: params.SwapForY}
	if state.Pool, err = DecodePool(params.Pool, accounts[0]); err != nil {
		return SwapState{}, err
	}
	if state.Pool.Data.IsBitmapExtensionInitialized != 0 {
		if state.BitmapExtension, err = decodeBitmapExtension(extensionAddress, accounts[1]); err != nil {
			return SwapState{}, err
		}
	}

	limit := params.MaxTickArrays
	if limit == 0 {
		limit = defaultMaxTickArrays
	}
	indexes, err := TickArraysForSwap(state.Pool, state.BitmapExtension, params.SwapForY, params.TickIDLimit, limit)
	if err != nil {
		return SwapState{}, err
	}
	addresses, err := findTickArrays(params.Pool, indexes)
	if err != nil {
		return SwapState{}, err
	}
	count := len(addresses)
	accounts, err = c.fetchRaw(ctx, append(addresses, state.Pool.Data.TokenXMint, state.Pool.Data.TokenYMint, solana.SysVarClockPubkey)...)
	if err != nil {
		return SwapState{}, err
	}
	state.TickArrays = make([]TickArray, count)
	for i := range state.TickArrays {
		if state.TickArrays[i], err = DecodeTickArray(state.Pool, addresses[i], accounts[i]); err != nil {
			return SwapState{}, err
		}
	}
	if state.Clock, err = decodeClock(accounts[count+2]); err != nil {
		return SwapState{}, err
	}
	state.TransferFees, err = decodeTransferFees(state.Pool, accounts[count], accounts[count+1], state.Clock.Epoch)
	if err != nil {
		return SwapState{}, err
	}
	return state, nil
}

// TickArrayAddresses returns what a swap instruction needs, in order.
func (s SwapState) TickArrayAddresses() []solana.PublicKey {
	addresses := make([]solana.PublicKey, len(s.TickArrays))
	for i, array := range s.TickArrays {
		addresses[i] = array.Address
	}
	return addresses
}
