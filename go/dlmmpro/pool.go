package dlmmpro

import (
	"fmt"

	"github.com/gagliardetto/solana-go"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// InitializeTickArrayParams are the parameters of [Client.InitializeTickArray].
type InitializeTickArrayParams struct {
	Pool solana.PublicKey
	// Index is the tick array. See [TickArrayIndex].
	Index int32
	// Payer signs, and pays for the account.
	Payer solana.PublicKey
}

// InitializeTickArray builds the creation of a tick array. The builders that add
// ranges or open a limit order create what they need already.
func (c *Client) InitializeTickArray(params InitializeTickArrayParams) ([]solana.Instruction, error) {
	tickArray, err := FindTickArrayAddress(params.Pool, params.Index)
	if err != nil {
		return nil, err
	}
	if err := requireKey("payer", params.Payer); err != nil {
		return nil, err
	}
	initialize, err := dlmmproidl.NewInitializeTickArrayInstructionBuilder().
		SetIndex(params.Index).
		SetPoolAccount(params.Pool).
		SetPoolAuthorityAccount(PoolAuthority).
		SetTickArrayAccount(tickArray).
		SetFunderAccount(params.Payer).
		SetSystemProgramAccount(solana.SystemProgramID).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID).
		ValidateAndBuild()
	if err != nil {
		return nil, err
	}
	return []solana.Instruction{initialize}, nil
}

// InitializeBitmapExtensionParams are the parameters of
// [Client.InitializeBitmapExtension].
type InitializeBitmapExtensionParams struct {
	Pool Pool
	// Payer signs, and pays for the account.
	Payer solana.PublicKey
}

// InitializeBitmapExtension builds the creation of a pool's bitmap extension.
// The pool needs it before liquidity or a limit order goes into a tick array
// outside -512 to 511. It returns the pool with it, for other builders in the
// same transaction.
func (c *Client) InitializeBitmapExtension(params InitializeBitmapExtensionParams) (Pool, []solana.Instruction, error) {
	pool := params.Pool
	extension, err := FindBitmapExtensionAddress(pool.Address)
	if err != nil {
		return Pool{}, nil, err
	}
	if err := requireKey("payer", params.Payer); err != nil {
		return Pool{}, nil, err
	}
	initialize, err := dlmmproidl.NewInitializeTickBitmapExtensionInstructionBuilder().
		SetPoolAccount(pool.Address).
		SetPoolAuthorityAccount(PoolAuthority).
		SetTickArrayBitmapExtensionAccount(extension).
		SetFunderAccount(params.Payer).
		SetSystemProgramAccount(solana.SystemProgramID).
		ValidateAndBuild()
	if err != nil {
		return Pool{}, nil, err
	}
	pool.Data.IsBitmapExtensionInitialized = 1
	return pool, []solana.Instruction{initialize}, nil
}

// IncreaseOracleLengthParams are the parameters of
// [Client.IncreaseOracleLength].
type IncreaseOracleLengthParams struct {
	Pool solana.PublicKey
	// Payer signs, and pays for the larger account.
	Payer solana.PublicKey
	// Length is how many observations to add, up to [MaxOracleLength] in all.
	Length uint16
}

// IncreaseOracleLength builds the growth of a pool's oracle, which then reaches
// further back.
func (c *Client) IncreaseOracleLength(params IncreaseOracleLengthParams) ([]solana.Instruction, error) {
	if params.Length == 0 {
		return nil, fmt.Errorf("%w: no observations to add", ErrInvalidParameter)
	}
	if err := requireKey("payer", params.Payer); err != nil {
		return nil, err
	}
	oracle, err := FindOracleAddress(params.Pool)
	if err != nil {
		return nil, err
	}
	increase, err := dlmmproidl.NewIncreaseOracleLengthInstructionBuilder().
		SetLengthToAdd(params.Length).
		SetPoolAuthorityAccount(PoolAuthority).
		SetOracleAccount(oracle).
		SetPayerAccount(params.Payer).
		SetSystemProgramAccount(solana.SystemProgramID).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID).
		ValidateAndBuild()
	if err != nil {
		return nil, err
	}
	return []solana.Instruction{increase}, nil
}
