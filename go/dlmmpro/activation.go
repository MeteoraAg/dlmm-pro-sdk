package dlmmpro

import (
	"encoding/binary"
	"fmt"
	"math/big"

	"github.com/gagliardetto/solana-go"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// maxActivationPoint is the largest point of a time based activation, which
// holds 40 bits of each.
const maxActivationPoint = 1<<40 - 1

// PoolActivation restricts a pool until both of its activations allow an action.
//
// A new pool takes [ActivationModeOpen] followed by any mode, or
// [ActivationModeBondingCurve] followed by [ActivationModeTimeBased].
type PoolActivation struct {
	// The whitelisted wallets do not have to wait.
	WhitelistedSwap            solana.PublicKey
	WhitelistedAddLiquidity    solana.PublicKey
	WhitelistedRemoveLiquidity solana.PublicKey
	Activations                [2]Activation
}

// Activation is a condition of a [PoolActivation]. Only the fields of its mode
// are used.
type Activation struct {
	Mode ActivationMode

	// TargetIncreaseBps is the sqrt price that a bonding curve has to reach, in
	// basis points of the initial one. It is above [BasisPointMax]: 20,000 is
	// twice the sqrt price, and four times the price.
	TargetIncreaseBps uint64
	// ReachedTarget is set on a pool once the bonding curve reached its target.
	// It is false for a new pool.
	ReachedTarget bool

	// SwapPoint, AddLiquidityPoint and RemoveLiquidityPoint are the slots or
	// times, by the pool's activation type, at which a time based activation
	// allows each.
	SwapPoint, AddLiquidityPoint, RemoveLiquidityPoint uint64
}

func decodePoolActivation(params dlmmproidl.PoolActivationParameters) *PoolActivation {
	return &PoolActivation{
		WhitelistedSwap:            params.WhitelistedSwap,
		WhitelistedAddLiquidity:    params.WhitelistedAddLiquidity,
		WhitelistedRemoveLiquidity: params.WhitelistedRemoveLiquidity,
		Activations:                [2]Activation{decodeActivation(params.Activations[0]), decodeActivation(params.Activations[1])},
	}
}

func (p PoolActivation) parameters() (*dlmmproidl.PoolActivationParameters, error) {
	params := dlmmproidl.PoolActivationParameters{
		WhitelistedSwap:            p.WhitelistedSwap,
		WhitelistedAddLiquidity:    p.WhitelistedAddLiquidity,
		WhitelistedRemoveLiquidity: p.WhitelistedRemoveLiquidity,
	}
	for i, activation := range p.Activations {
		var err error
		if params.Activations[i], err = activation.parameters(); err != nil {
			return nil, err
		}
	}
	return &params, nil
}

// decodeActivation leaves only the mode of an activation that it does not know,
// so that the pool can still be read.
func decodeActivation(info dlmmproidl.PoolActivationInfoParameters) Activation {
	activation := Activation{Mode: ActivationMode(info.ActivationMode)}
	data := info.Data[:]
	switch activation.Mode {
	case ActivationModeBondingCurve:
		activation.ReachedTarget = data[0] == 1
		activation.TargetIncreaseBps = binary.LittleEndian.Uint64(data[7:])
	case ActivationModeTimeBased:
		activation.SwapPoint = uint40(data[0:])
		activation.AddLiquidityPoint = uint40(data[5:])
		activation.RemoveLiquidityPoint = uint40(data[10:])
	}
	return activation
}

func (a Activation) parameters() (dlmmproidl.PoolActivationInfoParameters, error) {
	info := dlmmproidl.PoolActivationInfoParameters{ActivationMode: uint8(a.Mode)}
	data := info.Data[:]
	switch a.Mode {
	case ActivationModeOpen:
	case ActivationModeBondingCurve:
		if a.ReachedTarget {
			data[0] = 1
		}
		binary.LittleEndian.PutUint64(data[7:], a.TargetIncreaseBps)
	case ActivationModeTimeBased:
		for i, point := range []uint64{a.SwapPoint, a.AddLiquidityPoint, a.RemoveLiquidityPoint} {
			if point > maxActivationPoint {
				return dlmmproidl.PoolActivationInfoParameters{},
					fmt.Errorf("%w: activation point %d does not fit in 40 bits", ErrInvalidParameter, point)
			}
			putUint40(data[5*i:], point)
		}
	default:
		return dlmmproidl.PoolActivationInfoParameters{}, fmt.Errorf("%w: activation mode %d", ErrInvalidParameter, a.Mode)
	}
	return info, nil
}

// CanSwap tells if the activation allows swaps at a point. A whitelisted
// wallet does not have to wait.
func (a Activation) CanSwap(point uint64) bool {
	return a.Mode == ActivationModeBondingCurve || a.allows(point, a.SwapPoint)
}

// CanAddLiquidity tells if the activation allows deposits at a point. A
// whitelisted wallet does not have to wait.
func (a Activation) CanAddLiquidity(point uint64) bool {
	return a.allows(point, a.AddLiquidityPoint)
}

// CanRemoveLiquidity tells if the activation allows withdrawals at a point. A
// whitelisted wallet does not have to wait.
func (a Activation) CanRemoveLiquidity(point uint64) bool {
	return a.allows(point, a.RemoveLiquidityPoint)
}

// allows is the rule for liquidity, and for everything in the other modes. A
// mode that it does not know allows nothing.
func (a Activation) allows(point, from uint64) bool {
	switch a.Mode {
	case ActivationModeOpen:
		return true
	case ActivationModeBondingCurve:
		return a.ReachedTarget
	case ActivationModeTimeBased:
		return point >= from
	}
	return false
}

// activationContext is what the activations of a new pool are checked against.
type activationContext struct {
	currentPoint   uint64
	activationType ActivationType
	initSqrtPrice  *big.Int
	tickSpacing    uint16
}

// validate checks the activations by the rules for new pools.
func (p PoolActivation) validate(pool activationContext) error {
	switch modes := [2]ActivationMode{p.Activations[0].Mode, p.Activations[1].Mode}; modes {
	case [2]ActivationMode{ActivationModeOpen, ActivationModeOpen},
		[2]ActivationMode{ActivationModeOpen, ActivationModeBondingCurve},
		[2]ActivationMode{ActivationModeOpen, ActivationModeTimeBased},
		[2]ActivationMode{ActivationModeBondingCurve, ActivationModeTimeBased}:
	default:
		return fmt.Errorf("%w: activation modes %d and %d cannot be combined", ErrInvalidParameter, modes[0], modes[1])
	}
	for _, activation := range p.Activations {
		var err error
		switch activation.Mode {
		case ActivationModeBondingCurve:
			if p.WhitelistedAddLiquidity.IsZero() {
				// Nobody could deposit, so the price could never reach the target.
				return fmt.Errorf("%w: a bonding curve needs a wallet that can add liquidity", ErrInvalidParameter)
			}
			err = pool.validateBondingCurve(activation)
		case ActivationModeTimeBased:
			err = pool.validateTimeBased(activation)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// point returns when swaps open, which is also when a fee scheduler starts. It is
// nil for a pool that opens when it is created.
func (p PoolActivation) point() *uint64 {
	for _, activation := range p.Activations {
		if activation.Mode == ActivationModeTimeBased {
			return &activation.SwapPoint
		}
	}
	return nil
}

func (p activationContext) validateBondingCurve(a Activation) error {
	if a.ReachedTarget {
		return fmt.Errorf("%w: set ReachedTarget to false for a new bonding curve", ErrInvalidParameter)
	}
	if a.TargetIncreaseBps <= BasisPointMax {
		return fmt.Errorf("%w: target increase of %d bps is not above %d", ErrInvalidParameter, a.TargetIncreaseBps, BasisPointMax)
	}
	target := mulDiv(p.initSqrtPrice, bigU64(a.TargetIncreaseBps), big.NewInt(BasisPointMax), roundDown)
	if target.Cmp(sqrtPriceAtTick(AlignTick(MaxTickID, p.tickSpacing))) > 0 {
		return fmt.Errorf("%w: target increase of %d bps is above the highest price", ErrInvalidParameter, a.TargetIncreaseBps)
	}
	return nil
}

func (p activationContext) validateTimeBased(a Activation) error {
	delay := uint64(MaxActivationDelay)
	if p.activationType == ActivationTypeSlot {
		delay = MaxActivationDelaySlots
	}
	farthest, err := addU64(p.currentPoint, delay)
	if err != nil {
		return err
	}
	for _, point := range []uint64{a.SwapPoint, a.AddLiquidityPoint, a.RemoveLiquidityPoint} {
		if point < p.currentPoint || point > farthest {
			return fmt.Errorf("%w: activation point %d is outside %d to %d", ErrInvalidParameter, point, p.currentPoint, farthest)
		}
	}
	return nil
}

func uint40(data []uint8) uint64 {
	return uint64(binary.LittleEndian.Uint32(data)) | uint64(data[4])<<32
}

func putUint40(data []uint8, value uint64) {
	binary.LittleEndian.PutUint32(data, uint32(value))
	data[4] = uint8(value >> 32)
}
