package dlmmpro

import (
	"errors"
	"fmt"
	"math/bits"
	"slices"

	"github.com/gagliardetto/solana-go"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// PositionParams name a position and who acts on it. They are part of the
// parameters of every builder that changes a position.
//
// Ranges are named by their index. An instruction that moves or locks liquidity
// or removes ranges fails if the ranges changed after Position was read. One that
// refreshes, claims or adds ranges does not.
type PositionParams struct {
	Position Position
	// Owner holds the position's NFT, and signs unless Delegate is set.
	Owner solana.PublicKey
	// Delegate signs in place of Owner. See [Client.UpdatePositionDelegate].
	Delegate solana.PublicKey
	// NFTAccount is the token account that holds the NFT. It defaults to Owner's
	// associated token account.
	NFTAccount solana.PublicKey
}

func (p PositionParams) signer() solana.PublicKey { return orDefault(p.Delegate, p.Owner) }

// resolve checks the parameters and fills in the default NFT account.
func (p PositionParams) resolve() (PositionParams, error) {
	var err error
	p.NFTAccount, err = holderAccount(p.NFTAccount, p.Owner, p.Position.Data.NftMint)
	return p, err
}

// resolveOwner is resolve for what a delegate cannot do.
func (p PositionParams) resolveOwner() (PositionParams, error) {
	if !p.Delegate.IsZero() {
		return p, fmt.Errorf("%w: only the owner can sign this", ErrInvalidParameter)
	}
	return p.resolve()
}

func (p PositionParams) layoutVersion() *uint16 { return &p.Position.Data.LayoutVersion }

// RangeBitmap returns range indexes the way instructions and events name them,
// with a bit for each.
func RangeBitmap(indexes ...int) (uint64, error) {
	var bitmap uint64
	for _, index := range indexes {
		if index < 0 || index >= MaxPositionRanges {
			return 0, fmt.Errorf("%w: there is no range %d", ErrInvalidParameter, index)
		}
		if bitmap>>index&1 == 1 {
			return 0, fmt.Errorf("%w: range %d is named twice", ErrInvalidParameter, index)
		}
		bitmap |= 1 << index
	}
	return bitmap, nil
}

// RangeIndexes returns the indexes in a bitmap, in ascending order.
func RangeIndexes(bitmap uint64) []int {
	indexes := make([]int, 0, bits.OnesCount64(bitmap))
	for ; bitmap != 0; bitmap &= bitmap - 1 {
		indexes = append(indexes, bits.TrailingZeros64(bitmap))
	}
	return indexes
}

// selectRanges returns the bitmap of a position's ranges and the ranges. No
// indexes select them all.
func (p Position) selectRanges(indexes []int) (uint64, []TickRange, error) {
	if len(indexes) == 0 {
		indexes = make([]int, len(p.Ranges))
		for i := range indexes {
			indexes[i] = i
		}
	}
	bitmap, err := RangeBitmap(indexes...)
	if err != nil {
		return 0, nil, err
	}
	ranges := make([]TickRange, len(indexes))
	for i, index := range indexes {
		if index >= len(p.Ranges) {
			return 0, nil, fmt.Errorf("%w: position %s has no range %d", ErrInvalidParameter, p.Address, index)
		}
		ranges[i] = p.Ranges[index].TickRange
	}
	return bitmap, ranges, nil
}

// rangeTickArrays returns the accounts of the tick arrays at the ends of ranges,
// in ascending order.
func rangeTickArrays(pool Pool, ranges []TickRange) (solana.AccountMetaSlice, error) {
	return tickArrayMetas(pool.Address, rangeTickArrayIndexes(pool.Data.TickSpacing, ranges))
}

func tickArrayMetas(pool solana.PublicKey, indexes []int32) (solana.AccountMetaSlice, error) {
	addresses, err := findTickArrays(pool, indexes)
	return writable(addresses), err
}

func writable(addresses []solana.PublicKey) solana.AccountMetaSlice {
	metas := make(solana.AccountMetaSlice, len(addresses))
	for i, address := range addresses {
		metas[i] = solana.Meta(address).WRITE()
	}
	return metas
}

// OpenPositionParams are the parameters of [Client.OpenPosition].
type OpenPositionParams struct {
	Pool Pool
	// Owner gets the position's NFT.
	Owner solana.PublicKey
	// Payer signs, and pays for the accounts. It defaults to Owner.
	Payer solana.PublicKey
	// NFTMint is the address of a new keypair, which signs.
	NFTMint solana.PublicKey
	// Ranges are up to [MaxPositionRanges] ranges, which can overlap.
	Ranges []TickRange
}

// OpenPosition builds the creation of a position without liquidity. Tick arrays
// that do not exist yet are created with it.
//
// The position it returns can go into other builders, to add liquidity in the
// same transaction.
func (c *Client) OpenPosition(params OpenPositionParams) (Position, []solana.Instruction, error) {
	pool := params.Pool
	position := Position{
		Pool: pool,
		Data: dlmmproidl.PositionArray{Pool: pool.Address, NftMint: params.NFTMint},
	}
	if err := position.addRanges(params.Ranges); err != nil {
		return Position{}, nil, err
	}
	err := errors.Join(requireKey("owner", params.Owner), requireKey("NFT mint", params.NFTMint))
	if err != nil {
		return Position{}, nil, err
	}
	if position.Address, err = FindPositionAddress(params.NFTMint); err != nil {
		return Position{}, nil, err
	}
	nftAccount, err := FindNFTAccount(params.Owner, params.NFTMint)
	if err != nil {
		return Position{}, nil, err
	}
	tickArrays, err := rangeTickArrays(pool, params.Ranges)
	if err != nil {
		return Position{}, nil, err
	}
	builder := dlmmproidl.NewOpenPositionInstructionBuilder().
		SetParameters(rangeParameters(params.Ranges)).
		SetPoolAccount(pool.Address).
		SetPoolAuthorityAccount(PoolAuthority).
		SetNftMintAccount(params.NFTMint).
		SetNftAccountAccount(nftAccount).
		SetPositionAccount(position.Address).
		SetOwnerAccount(params.Owner).
		SetPayerAccount(orDefault(params.Payer, params.Owner)).
		SetTokenProgramAccount(solana.Token2022ProgramID).
		SetSystemProgramAccount(solana.SystemProgramID).
		SetAssociatedTokenProgramAccount(solana.SPLAssociatedTokenAccountProgramID).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID)
	builder.AccountMetaSlice = append(builder.AccountMetaSlice, tickArrays...)
	open, err := builder.ValidateAndBuild()
	if err != nil {
		return Position{}, nil, err
	}
	return position, []solana.Instruction{open}, nil
}

// addRanges adds empty ranges to the position.
func (p *Position) addRanges(ranges []TickRange) error {
	if len(ranges) == 0 || len(p.Ranges)+len(ranges) > MaxPositionRanges {
		return fmt.Errorf("%w: %d new ranges for a position with %d", ErrInvalidParameter, len(ranges), len(p.Ranges))
	}
	p.Ranges = slices.Clone(p.Ranges)
	for _, r := range ranges {
		if err := validateRange(r, p.Pool.Data.TickSpacing); err != nil {
			return err
		}
		p.Ranges = append(p.Ranges, PositionRange{TickRange: r})
	}
	return nil
}

func rangeParameters(ranges []TickRange) dlmmproidl.OpenPositionParameters {
	params := dlmmproidl.OpenPositionParameters{TickRanges: make([]dlmmproidl.TickRange, len(ranges))}
	for i, r := range ranges {
		params.TickRanges[i] = dlmmproidl.TickRange{TickLowerId: r.LowerID, TickUpperId: r.UpperID}
	}
	return params
}

// ExpandPositionParams are the parameters of [Client.ExpandPosition].
type ExpandPositionParams struct {
	PositionParams
	// Payer signs, and pays for the larger accounts. It defaults to the signer of
	// the position.
	Payer solana.PublicKey
	// Ranges are added after the ones that the position has.
	Ranges []TickRange
}

// ExpandPosition builds the addition of ranges without liquidity. It returns the
// position with them, for other builders in the same transaction.
func (c *Client) ExpandPosition(params ExpandPositionParams) (Position, []solana.Instruction, error) {
	p, err := params.resolve()
	if err != nil {
		return Position{}, nil, err
	}
	position := p.Position
	if err := position.addRanges(params.Ranges); err != nil {
		return Position{}, nil, err
	}
	position.Data.LayoutVersion++
	tickArrays, err := rangeTickArrays(position.Pool, params.Ranges)
	if err != nil {
		return Position{}, nil, err
	}
	builder := dlmmproidl.NewExpandPositionInstructionBuilder().
		SetParameters(rangeParameters(params.Ranges)).
		SetPoolAccount(position.Pool.Address).
		SetPoolAuthorityAccount(PoolAuthority).
		SetPositionAccount(position.Address).
		SetNftAccountAccount(p.NFTAccount).
		SetSignerAccount(p.signer()).
		SetPayerAccount(orDefault(params.Payer, p.signer())).
		SetSystemProgramAccount(solana.SystemProgramID).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID)
	builder.AccountMetaSlice = append(builder.AccountMetaSlice, tickArrays...)
	expand, err := builder.ValidateAndBuild()
	if err != nil {
		return Position{}, nil, err
	}
	return position, []solana.Instruction{expand}, nil
}

// RemoveRangesParams are the parameters of [Client.RemoveRanges].
type RemoveRangesParams struct {
	PositionParams
	// Ranges are the indexes of ranges that have no liquidity and nothing to
	// claim. One range has to stay.
	Ranges []int
	// RentReceiver gets the rent of the ranges. It defaults to Owner, and a
	// delegate cannot choose another.
	RentReceiver solana.PublicKey
}

// RemoveRanges builds the removal of empty ranges. It returns the position
// without them, for other builders in the same transaction.
func (c *Client) RemoveRanges(params RemoveRangesParams) (Position, []solana.Instruction, error) {
	p, err := params.resolve()
	if err != nil {
		return Position{}, nil, err
	}
	rentReceiver, err := p.receiver(params.RentReceiver)
	if err != nil {
		return Position{}, nil, err
	}
	position := p.Position
	if len(params.Ranges) == 0 || len(params.Ranges) >= len(position.Ranges) {
		return Position{}, nil, fmt.Errorf("%w: cannot remove %d of %d ranges", ErrInvalidParameter, len(params.Ranges), len(position.Ranges))
	}
	bitmap, ranges, err := position.selectRanges(params.Ranges)
	if err != nil {
		return Position{}, nil, err
	}
	tickArrays, err := rangeTickArrays(position.Pool, ranges)
	if err != nil {
		return Position{}, nil, err
	}
	builder := dlmmproidl.NewRemovePositionInstructionBuilder().
		SetParameters(dlmmproidl.RemovePositionParameters{ExpectedLayoutVersion: p.layoutVersion(), Bitmap: bitmap}).
		SetPoolAccount(position.Pool.Address).
		SetPoolAuthorityAccount(PoolAuthority).
		SetPositionAccount(position.Address).
		SetNftAccountAccount(p.NFTAccount).
		SetSignerAccount(p.signer()).
		SetRentReceiverAccount(rentReceiver).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID)
	builder.AccountMetaSlice = append(builder.AccountMetaSlice, tickArrays...)
	remove, err := builder.ValidateAndBuild()
	if err != nil {
		return Position{}, nil, err
	}
	kept := make([]PositionRange, 0, len(position.Ranges))
	for i, r := range position.Ranges {
		if bitmap>>i&1 == 0 {
			kept = append(kept, r)
		}
	}
	position.Ranges = kept
	position.Data.LayoutVersion++
	return position, []solana.Instruction{remove}, nil
}

// receiver returns who gets what leaves the position. A delegate can only send
// it to the owner.
func (p PositionParams) receiver(receiver solana.PublicKey) (solana.PublicKey, error) {
	return ownerUnlessSigning(receiver, p.Owner, p.signer())
}

func ownerUnlessSigning(receiver, owner, signer solana.PublicKey) (solana.PublicKey, error) {
	receiver = orDefault(receiver, owner)
	if signer != owner && receiver != owner {
		return receiver, fmt.Errorf("%w: a delegate can only send to the owner", ErrInvalidParameter)
	}
	return receiver, nil
}

// ClosePositionParams are the parameters of [Client.ClosePosition].
type ClosePositionParams struct {
	// PositionParams name the position. Only its owner can close it.
	PositionParams
	// RentReceiver gets the rent of the accounts. It defaults to Owner.
	RentReceiver solana.PublicKey
}

// ClosePosition builds the closing of a position that has no liquidity and
// nothing to claim. Its NFT is burned.
func (c *Client) ClosePosition(params ClosePositionParams) ([]solana.Instruction, error) {
	p, err := params.resolveOwner()
	if err != nil {
		return nil, err
	}
	position := p.Position
	_, ranges, err := position.selectRanges(nil)
	if err != nil {
		return nil, err
	}
	tickArrays, err := rangeTickArrays(position.Pool, ranges)
	if err != nil {
		return nil, err
	}
	builder := dlmmproidl.NewClosePositionInstructionBuilder().
		SetNftMintAccount(position.Data.NftMint).
		SetNftAccountAccount(p.NFTAccount).
		SetPoolAccount(position.Pool.Address).
		SetPositionAccount(position.Address).
		SetPoolAuthorityAccount(PoolAuthority).
		SetRentReceiverAccount(orDefault(params.RentReceiver, p.Owner)).
		SetOwnerAccount(p.Owner).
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

// RefreshPositionParams are the parameters of [Client.RefreshPosition].
type RefreshPositionParams struct {
	PositionParams
	// Ranges are the indexes of the ranges to refresh. It defaults to all.
	Ranges []int
}

// RefreshPosition builds the update of what ranges have earned and of the
// vesting of their liquidity. The builders that claim refresh already.
func (c *Client) RefreshPosition(params RefreshPositionParams) ([]solana.Instruction, error) {
	p, err := params.resolve()
	if err != nil {
		return nil, err
	}
	refresh, err := p.refresh(params.Ranges)
	if err != nil {
		return nil, err
	}
	return []solana.Instruction{refresh}, nil
}

func (p PositionParams) refresh(indexes []int) (solana.Instruction, error) {
	pool := p.Position.Pool
	bitmap, ranges, err := p.Position.selectRanges(indexes)
	if err != nil {
		return nil, err
	}
	tickArrays, err := findTickArrays(pool.Address, rangeTickArrayIndexes(pool.Data.TickSpacing, ranges))
	if err != nil {
		return nil, err
	}
	builder := dlmmproidl.NewRefreshFeesAndRewardsInstructionBuilder().
		SetBitmap(bitmap).
		SetPoolAccount(pool.Address).
		SetPoolAuthorityAccount(PoolAuthority).
		SetPositionAccount(p.Position.Address).
		SetNftAccountAccount(p.NFTAccount).
		SetSignerAccount(p.signer()).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID)
	for _, tickArray := range tickArrays {
		builder.AccountMetaSlice.Append(solana.Meta(tickArray))
	}
	return builder.ValidateAndBuild()
}
