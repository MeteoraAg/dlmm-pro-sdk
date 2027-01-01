package dlmmpro

import (
	"context"
	"fmt"

	"github.com/gagliardetto/solana-go"
	token2022 "github.com/gagliardetto/solana-go/programs/token-2022"
	"github.com/gagliardetto/solana-go/rpc"
)

// FetchMint reads a mint of either token program. Only a Token-2022 mint can
// have extensions.
func (c *Client) FetchMint(ctx context.Context, address solana.PublicKey) (*token2022.MintWithExtensions, error) {
	return fetchOne(ctx, c, address, decodeMint)
}

func decodeMint(address solana.PublicKey, account *rpc.Account) (*token2022.MintWithExtensions, error) {
	if err := checkMint(address, account); err != nil {
		return nil, err
	}
	mint, err := token2022.DecodeMintWithExtensions(account.Data.GetBinary())
	if err != nil {
		return nil, fmt.Errorf("decode mint %s: %w", address, err)
	}
	return mint, nil
}

func checkMint(address solana.PublicKey, account *rpc.Account) error {
	if isEmpty(account) {
		return fmt.Errorf("%w: mint %s", ErrAccountNotFound, address)
	}
	if account.Owner != solana.TokenProgramID && account.Owner != solana.Token2022ProgramID {
		return fmt.Errorf("%w: %s is not a mint", ErrInvalidParameter, address)
	}
	return nil
}

// TransferFees are the Token-2022 transfer fees of a pool's tokens. The zero
// value is for tokens without one.
type TransferFees struct {
	TokenX, TokenY token2022.TransferFee
}

// FetchTransferFees reads the transfer fees of a pool's tokens in the current
// epoch. It makes no request for a pool without Token-2022 tokens.
func (c *Client) FetchTransferFees(ctx context.Context, pool Pool) (TransferFees, error) {
	if pool.Data.TokenXFlag == 0 && pool.Data.TokenYFlag == 0 {
		return TransferFees{}, nil
	}
	accounts, err := c.fetchRaw(ctx, solana.SysVarClockPubkey, pool.Data.TokenXMint, pool.Data.TokenYMint)
	if err != nil {
		return TransferFees{}, err
	}
	clock, err := decodeClock(accounts[0])
	if err != nil {
		return TransferFees{}, err
	}
	return decodeTransferFees(pool, accounts[1], accounts[2], clock.Epoch)
}

func decodeTransferFees(pool Pool, mintX, mintY *rpc.Account, epoch uint64) (TransferFees, error) {
	var fees TransferFees
	var err error
	if fees.TokenX, err = mintTransferFee(pool.Data.TokenXMint, mintX, epoch); err != nil {
		return TransferFees{}, err
	}
	fees.TokenY, err = mintTransferFee(pool.Data.TokenYMint, mintY, epoch)
	return fees, err
}

func mintTransferFee(address solana.PublicKey, account *rpc.Account, epoch uint64) (token2022.TransferFee, error) {
	mint, err := decodeMint(address, account)
	if err != nil || mint.TransferFeeConfig == nil {
		return token2022.TransferFee{}, err
	}
	return mint.TransferFeeConfig.GetEpochFee(epoch), nil
}

// includeTransferFee returns what has to be sent for amount to arrive. Like the
// program, it fails when the fee on the result is not the one it added.
func includeTransferFee(fee token2022.TransferFee, amount uint64) (uint64, error) {
	charged, err := fee.CalculateInverseFee(amount)
	if err != nil {
		return 0, err
	}
	included, err := addU64(amount, charged)
	if err != nil {
		return 0, err
	}
	if actual, err := fee.CalculateFee(included); err != nil || actual != charged {
		return 0, ErrMathOverflow
	}
	return included, nil
}
