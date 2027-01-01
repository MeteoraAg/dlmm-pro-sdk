package dlmmpro

import (
	"github.com/gagliardetto/solana-go"
	"github.com/gagliardetto/solana-go/programs/token-2022"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// PositionPermission is a set of what a position's delegate may do. Combine
// permissions with |.
type PositionPermission uint32

const (
	PositionPermissionAddLiquidity PositionPermission = 1 << iota
	PositionPermissionRemoveLiquidity
	PositionPermissionClaimFee
	PositionPermissionClaimReward
	// PositionPermissionUpdateRanges lets the delegate expand the position and
	// remove its ranges.
	PositionPermissionUpdateRanges
)

// LimitOrderPermission is a set of what a limit order's delegate may do.
type LimitOrderPermission uint32

// LimitOrderPermissionCancel lets the delegate cancel the limit order.
const LimitOrderPermissionCancel LimitOrderPermission = 1

// UpdatePositionDelegateParams are the parameters of
// [Client.UpdatePositionDelegate].
type UpdatePositionDelegateParams struct {
	Position Position
	// Owner holds the position's NFT, and signs.
	Owner solana.PublicKey
	// NFTAccount is the token account that holds the NFT. It defaults to Owner's
	// associated token account.
	NFTAccount solana.PublicKey
	// Delegate becomes the delegate of the NFT, in place of any other.
	Delegate solana.PublicKey
	// Permission replaces what a delegate may do. With 0 it can only refresh the
	// position.
	Permission PositionPermission
}

// UpdatePositionDelegate builds the choice of a position's delegate and of what
// it may do. What it withdraws or claims goes to the owner.
func (c *Client) UpdatePositionDelegate(params UpdatePositionDelegateParams) ([]solana.Instruction, error) {
	nftAccount, approve, err := approveDelegate(params.Owner, params.NFTAccount, params.Position.Data.NftMint, params.Delegate)
	if err != nil {
		return nil, err
	}
	update, err := dlmmproidl.NewUpdatePositionDelegatePermissionInstructionBuilder().
		SetPermission(uint32(params.Permission)).
		SetPoolAuthorityAccount(PoolAuthority).
		SetPositionAccount(params.Position.Address).
		SetNftAccountAccount(nftAccount).
		SetOwnerAccount(params.Owner).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID).
		ValidateAndBuild()
	if err != nil {
		return nil, err
	}
	return []solana.Instruction{approve, update}, nil
}

// UpdateLimitOrderDelegateParams are the parameters of
// [Client.UpdateLimitOrderDelegate].
type UpdateLimitOrderDelegateParams struct {
	LimitOrder LimitOrder
	// Owner holds the limit order's NFT, and signs.
	Owner solana.PublicKey
	// NFTAccount is the token account that holds the NFT. It defaults to Owner's
	// associated token account.
	NFTAccount solana.PublicKey
	// Delegate becomes the delegate of the NFT, in place of any other.
	Delegate solana.PublicKey
	// Permission replaces what a delegate may do. 0 leaves it nothing.
	Permission LimitOrderPermission
}

// UpdateLimitOrderDelegate builds the choice of a limit order's delegate and of
// what it may do. What it withdraws goes to the owner.
func (c *Client) UpdateLimitOrderDelegate(params UpdateLimitOrderDelegateParams) ([]solana.Instruction, error) {
	nftAccount, approve, err := approveDelegate(params.Owner, params.NFTAccount, params.LimitOrder.Data.NftMint, params.Delegate)
	if err != nil {
		return nil, err
	}
	update, err := dlmmproidl.NewUpdateLimitOrderDelegatePermissionInstructionBuilder().
		SetPermission(uint32(params.Permission)).
		SetPoolAuthorityAccount(PoolAuthority).
		SetLimitOrderAccount(params.LimitOrder.Address).
		SetNftAccountAccount(nftAccount).
		SetOwnerAccount(params.Owner).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID).
		ValidateAndBuild()
	if err != nil {
		return nil, err
	}
	return []solana.Instruction{approve, update}, nil
}

// approveDelegate makes delegate the delegate of an NFT, and returns the account
// that holds it. The delegate never gets the NFT itself, so the approved amount
// is 0.
func approveDelegate(owner, nftAccount, nftMint, delegate solana.PublicKey) (solana.PublicKey, solana.Instruction, error) {
	nftAccount, err := holderAccount(nftAccount, owner, nftMint)
	if err != nil {
		return solana.PublicKey{}, nil, err
	}
	if err := requireKey("delegate", delegate); err != nil {
		return solana.PublicKey{}, nil, err
	}
	approve, err := token2022.NewApproveInstruction(0, nftAccount, delegate, owner, nil).ValidateAndBuild()
	return nftAccount, approve, err
}

// holderAccount returns the token account in which owner holds an NFT.
func holderAccount(nftAccount, owner, nftMint solana.PublicKey) (solana.PublicKey, error) {
	if err := requireKey("owner", owner); err != nil {
		return solana.PublicKey{}, err
	}
	if !nftAccount.IsZero() {
		return nftAccount, nil
	}
	return FindNFTAccount(owner, nftMint)
}
