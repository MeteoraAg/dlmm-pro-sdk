package dlmmpro

import (
	"fmt"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// The bitmaps of the pool and of its extension cover these tick arrays.
const (
	minBitmapTickArray = -7 * innerTickArrays
	maxBitmapTickArray = 7*innerTickArrays - 1
)

// TickArraysForSwap returns the indexes of up to limit tick arrays with
// liquidity or limit orders, in the order a swap crosses them. It ends at the
// tick array of tickIDLimit, if set. extension is nil for a pool without a
// bitmap extension.
func TickArraysForSwap(pool Pool, extension *dlmmproidl.TickArrayBitmapExtension, swapForY bool, tickIDLimit *int32, limit int) ([]int32, error) {
	if limit <= 0 {
		return nil, fmt.Errorf("%w: limit of %d tick arrays", ErrInvalidParameter, limit)
	}
	if pool.Data.IsBitmapExtensionInitialized != 0 && extension == nil {
		return nil, errNoBitmapExtension(pool)
	}
	if err := checkTickIDLimit(tickIDLimit); err != nil {
		return nil, err
	}
	from, err := currentTickArray(pool)
	if err != nil {
		return nil, err
	}
	var indexes []int32
	for len(indexes) < limit {
		index, found, err := nextTickArray(pool, extension, swapForY, from)
		if err != nil {
			return nil, err
		}
		if !found || tickIDLimit != nil && isPast(swapForY, index, TickArrayIndex(*tickIDLimit, pool.Data.TickSpacing)) {
			break
		}
		indexes = append(indexes, index)
		from = index + swapStep(swapForY)
	}
	return indexes, nil
}

// nextTickArray returns the first tick array with liquidity or limit orders,
// starting at from and going the way of the swap. The extension is only needed
// when the search leaves the pool's own bitmap.
func nextTickArray(pool Pool, extension *dlmmproidl.TickArrayBitmapExtension, swapForY bool, from int32) (int32, bool, error) {
	for index := from; index >= minBitmapTickArray && index <= maxBitmapTickArray; index += swapStep(swapForY) {
		var set bool
		switch {
		case !isOuterTickArray(index):
			set = hasBit(pool.Data.TickArrayBitmap[:], int(index+innerTickArrays))
		case pool.Data.IsBitmapExtensionInitialized == 0:
			continue
		case extension == nil:
			return 0, false, errNoBitmapExtension(pool)
		default:
			set = extensionHasTickArray(extension, index)
		}
		if set {
			return index, true, nil
		}
	}
	return 0, false, nil
}

// extensionHasTickArray reads the bit of an outer tick array. The positive
// bitmaps count up from array 512 and the negative ones down from -513.
func extensionHasTickArray(extension *dlmmproidl.TickArrayBitmapExtension, index int32) bool {
	bitmaps, offset := &extension.PositiveBitmap, int(index)-innerTickArrays
	if index < 0 {
		bitmaps, offset = &extension.NegativeBitmap, -int(index)-1-innerTickArrays
	}
	return hasBit(bitmaps[offset/innerTickArrays][:], offset%innerTickArrays)
}

func hasBit(words []uint64, bit int) bool { return words[bit/64]>>(bit%64)&1 == 1 }

// currentTickArray returns the index of the tick array of the pool's tick.
func currentTickArray(pool Pool) (int32, error) {
	if err := checkTickSpacing(pool.Data.TickSpacing); err != nil {
		return 0, err
	}
	return TickArrayIndex(pool.Data.TickCurrentId, pool.Data.TickSpacing), nil
}

// swapStep is the direction in which a swap moves through ticks and tick arrays.
func swapStep(swapForY bool) int32 {
	if swapForY {
		return -1
	}
	return 1
}

// isPast tells if a swap reaches index only after it went through limit.
func isPast(swapForY bool, index, limit int32) bool {
	if swapForY {
		return index < limit
	}
	return index > limit
}

func checkTickIDLimit(tickID *int32) error {
	if tickID != nil && (*tickID < MinTickID || *tickID > MaxTickID) {
		return fmt.Errorf("%w: tick id limit %d is outside %d to %d", ErrInvalidParameter, *tickID, MinTickID, MaxTickID)
	}
	return nil
}

func errNoBitmapExtension(pool Pool) error {
	return fmt.Errorf("%w: pool %s needs its bitmap extension", ErrInvalidParameter, pool.Address)
}
