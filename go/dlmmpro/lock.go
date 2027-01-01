package dlmmpro

import (
	"fmt"

	"github.com/gagliardetto/solana-go"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// LockPositionParams are the parameters of [Client.LockPosition].
type LockPositionParams struct {
	// PositionParams name the position. Only its owner can lock it.
	PositionParams
	// Bps is the share of each range's unlocked liquidity to lock, in basis
	// points. [BasisPointMax] locks all of it.
	Bps uint16
}

// LockPosition builds the permanent lock of liquidity. It keeps earning fees, and
// it can never be withdrawn.
func (c *Client) LockPosition(params LockPositionParams) ([]solana.Instruction, error) {
	p, err := params.resolveOwner()
	if err != nil {
		return nil, err
	}
	if err := checkShare(params.Bps); err != nil {
		return nil, err
	}
	lock, err := dlmmproidl.NewLockPermanentPositionInstructionBuilder().
		SetParameters(dlmmproidl.LockPermanentPositionParameters{Bps: params.Bps, ExpectedLayoutVersion: p.layoutVersion()}).
		SetPoolAccount(p.Position.Pool.Address).
		SetPoolAuthorityAccount(PoolAuthority).
		SetPositionAccount(p.Position.Address).
		SetNftAccountAccount(p.NFTAccount).
		SetSignerAccount(p.Owner).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID).
		ValidateAndBuild()
	if err != nil {
		return nil, err
	}
	return []solana.Instruction{lock}, nil
}

// VestPositionParams are the parameters of [Client.VestPosition].
//
// CliffUnlockBps and BpsPerPeriod times Periods have to add up to
// [BasisPointMax]. A vesting without periods unlocks everything at the cliff.
type VestPositionParams struct {
	// PositionParams name the position. Only its owner can lock it.
	PositionParams
	// Bps is the share of each range's unlocked liquidity to lock, in basis
	// points. [BasisPointMax] locks all of it.
	Bps uint16
	// CliffPoint is when CliffUnlockBps unlock and the first period starts, as a
	// slot or Unix time by the pool's [ActivationType]. It defaults to the time
	// that the instruction executes.
	CliffPoint     *uint64
	CliffUnlockBps uint16
	// Period is the length of a period, in slots or seconds. BpsPerPeriod unlock
	// at the end of each.
	Period       uint64
	BpsPerPeriod uint16
	Periods      uint16
}

// VestPosition builds the lock of liquidity that unlocks over time. A position
// can have one vesting, which lasts up to [MaxVestingDuration].
func (c *Client) VestPosition(params VestPositionParams) ([]solana.Instruction, error) {
	p, err := params.resolveOwner()
	if err != nil {
		return nil, err
	}
	if err := checkShare(params.Bps); err != nil {
		return nil, err
	}
	hasPeriods := params.Period > 0 && params.BpsPerPeriod > 0 && params.Periods > 0
	if !hasPeriods && (params.Period > 0 || params.BpsPerPeriod > 0 || params.Periods > 0) {
		return nil, fmt.Errorf("%w: %d periods of %d with %d bps each", ErrInvalidParameter, params.Periods, params.Period, params.BpsPerPeriod)
	}
	if unlocked := uint32(params.CliffUnlockBps) + uint32(params.BpsPerPeriod)*uint32(params.Periods); unlocked != BasisPointMax {
		return nil, fmt.Errorf("%w: the vesting unlocks %d bps", ErrInvalidParameter, unlocked)
	}
	lock, err := dlmmproidl.NewLockVestingPositionInstructionBuilder().
		SetParameters(dlmmproidl.LockVestingPositionParameters{
			CliffPoint:            params.CliffPoint,
			CliffUnlockBps:        params.CliffUnlockBps,
			BpsPerPeriod:          params.BpsPerPeriod,
			PeriodFrequency:       params.Period,
			NumberOfPeriod:        params.Periods,
			Bps:                   params.Bps,
			ExpectedLayoutVersion: p.layoutVersion(),
		}).
		SetPoolAccount(p.Position.Pool.Address).
		SetPoolAuthorityAccount(PoolAuthority).
		SetPositionAccount(p.Position.Address).
		SetNftAccountAccount(p.NFTAccount).
		SetSignerAccount(p.Owner).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID).
		ValidateAndBuild()
	if err != nil {
		return nil, err
	}
	return []solana.Instruction{lock}, nil
}
