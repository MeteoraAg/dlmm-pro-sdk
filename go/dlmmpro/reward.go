package dlmmpro

import (
	"context"
	"fmt"
	"math/big"
	"slices"

	"github.com/gagliardetto/solana-go"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// InitializeRewardParams are the parameters of [Client.InitializeReward].
type InitializeRewardParams struct {
	// Pool has [PoolExtensionLiquidityMining].
	Pool Pool
	// Creator is the pool's creator, who signs.
	Creator solana.PublicKey
	// Payer signs, and pays for the accounts. It defaults to Creator.
	Payer solana.PublicKey
	// Mint is the token of the reward. Without a token badge it cannot have a
	// freeze authority, unless it is USDC.
	Mint solana.PublicKey
	// Authority can set the emission. It defaults to Creator.
	Authority solana.PublicKey
}

// InitializeReward builds the setup of the reward [CreatorRewardIndex]. It
// returns the pool with it, for other builders in the same transaction.
func (c *Client) InitializeReward(ctx context.Context, params InitializeRewardParams) (Pool, []solana.Instruction, error) {
	pool := params.Pool
	if len(pool.Rewards) == 0 {
		return Pool{}, nil, fmt.Errorf("%w: pool %s cannot have rewards", ErrInvalidParameter, pool.Address)
	}
	if err := requireKey("creator", params.Creator); err != nil {
		return Pool{}, nil, err
	}
	vault, err := FindRewardVaultAddress(pool.Address, CreatorRewardIndex)
	if err != nil {
		return Pool{}, nil, err
	}
	mints, _, err := c.fetchPoolMints(ctx, params.Mint)
	if err != nil {
		return Pool{}, nil, err
	}
	mint, authority := mints[0], orDefault(params.Authority, params.Creator)
	builder := dlmmproidl.NewInitializeRewardInstructionBuilder().
		SetIndex(CreatorRewardIndex).
		SetPoolAccount(pool.Address).
		SetPoolAuthorityAccount(PoolAuthority).
		SetRewardVaultAccount(vault).
		SetRewardMintAccount(params.Mint).
		SetSignerAccount(params.Creator).
		SetPayerAccount(orDefault(params.Payer, params.Creator)).
		SetRewardAuthorityAccount(authority).
		SetTokenProgramAccount(mint.program).
		SetSystemProgramAccount(solana.SystemProgramID).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID)
	if !mint.badge.IsZero() {
		builder.SetTokenBadgeAccount(mint.badge)
	}
	initialize, err := builder.ValidateAndBuild()
	if err != nil {
		return Pool{}, nil, err
	}
	pool.Rewards = slices.Clone(pool.Rewards)
	pool.Rewards[CreatorRewardIndex] = PoolReward{Mint: params.Mint, Vault: vault, Authority: authority, TokenFlag: mint.flag()}
	return pool, []solana.Instruction{initialize}, nil
}

// UpdateRewardAuthorityParams are the parameters of
// [Client.UpdateRewardAuthority].
type UpdateRewardAuthorityParams struct {
	Pool Pool
	// Creator is the pool's creator, who signs.
	Creator solana.PublicKey
	// NewAuthority can set the emission from now on.
	NewAuthority solana.PublicKey
}

// UpdateRewardAuthority builds the change of who can set the emission of the
// reward [CreatorRewardIndex].
func (c *Client) UpdateRewardAuthority(params UpdateRewardAuthorityParams) ([]solana.Instruction, error) {
	if err := requireKey("new authority", params.NewAuthority); err != nil {
		return nil, err
	}
	if err := requireKey("creator", params.Creator); err != nil {
		return nil, err
	}
	update, err := dlmmproidl.NewUpdateRewardAuthorityInstructionBuilder().
		SetIndex(CreatorRewardIndex).
		SetPoolAccount(params.Pool.Address).
		SetPoolAuthorityAccount(PoolAuthority).
		SetSignerAccount(params.Creator).
		SetNewAuthorityAccount(params.NewAuthority).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID).
		ValidateAndBuild()
	if err != nil {
		return nil, err
	}
	return []solana.Instruction{update}, nil
}

// SetRewardEmissionParams are the parameters of [Client.SetRewardEmission].
type SetRewardEmissionParams struct {
	Pool Pool
	// Index is the reward, from 0 to [NumRewards] - 1.
	Index int
	// Authority is the reward's authority, who signs.
	Authority solana.PublicKey
	// Funder pays the reward, and signs. It defaults to Authority.
	Funder solana.PublicKey
	// OpenTime and EndTime are Unix times. They are [MinRewardDuration] to
	// [MaxRewardDuration] apart. OpenTime defaults to the time that the
	// instruction executes.
	OpenTime *uint64
	EndTime  uint64
	// EmissionPerSecond is Q64.64, in the smallest units of the token. See
	// [RewardAmount].
	EmissionPerSecond *big.Int
	// MaxAmount is the most to pay, transfer fee included.
	MaxAmount uint64
}

// SetRewardEmission builds the funding of a reward for a period. The one before
// has to be over, and what it emitted without liquidity has to be withdrawn. See
// [Client.WithdrawIneligibleRewards].
func (c *Client) SetRewardEmission(ctx context.Context, params SetRewardEmissionParams) ([]solana.Instruction, error) {
	reward, err := params.Pool.reward(params.Index)
	if err != nil {
		return nil, err
	}
	if err := requireKey("authority", params.Authority); err != nil {
		return nil, err
	}
	emission, err := positiveU128("emission per second", params.EmissionPerSecond)
	if err != nil {
		return nil, err
	}
	// Without an open time the duration, and with it the cost, is not known yet.
	amount := params.MaxAmount
	if params.OpenTime != nil {
		if params.EndTime < *params.OpenTime {
			return nil, fmt.Errorf("%w: the reward ends at %d, before it opens at %d", ErrInvalidParameter, params.EndTime, *params.OpenTime)
		}
		if amount, err = RewardAmount(params.EmissionPerSecond, params.EndTime-*params.OpenTime); err != nil {
			return nil, err
		}
		if amount > params.MaxAmount {
			return nil, fmt.Errorf("%w: the reward costs %d, over the maximum of %d", ErrInvalidParameter, amount, params.MaxAmount)
		}
	}
	funder, token := orDefault(params.Funder, params.Authority), reward.token()
	paying, err := openPayingAccount(funder, funder, token, amount)
	if err != nil {
		return nil, err
	}
	hooks, err := c.resolveHooks(ctx, hookTransfer{
		kind: dlmmproidl.AccountsType_TransferHookReward, token: token, source: paying.address, destination: token.vault, authority: funder, user: funder,
	})
	if err != nil {
		return nil, err
	}
	builder := dlmmproidl.NewSetRewardEmissionInstructionBuilder().
		SetParameters(dlmmproidl.SetRewardEmissionParameters{
			Index:             uint8(params.Index),
			OpenTime:          params.OpenTime,
			EndTime:           params.EndTime,
			EmissionPerSecond: emission,
			MaxAmount:         params.MaxAmount,
		}).
		SetRemainingAccountsInfo(hooks.info).
		SetPoolAccount(params.Pool.Address).
		SetPoolAuthorityAccount(PoolAuthority).
		SetRewardVaultAccount(token.vault).
		SetRewardMintAccount(token.mint).
		SetFunderTokenAccountAccount(paying.address).
		SetFunderAccount(funder).
		SetAuthorityAccount(params.Authority).
		SetTokenProgramAccount(token.program).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID)
	builder.AccountMetaSlice = append(builder.AccountMetaSlice, hooks.metas...)
	set, err := builder.ValidateAndBuild()
	if err != nil {
		return nil, err
	}
	return wrap(set, paying), nil
}

// ClaimRewardParams are the parameters of [Client.ClaimReward].
type ClaimRewardParams struct {
	PositionParams
	// Payer signs, and pays for the token account if it has to be created. It
	// defaults to the signer of the position.
	Payer solana.PublicKey
	// Receiver gets the reward. It defaults to Owner, and a delegate cannot choose
	// another. SOL stays wrapped unless Receiver is the signer of the
	// position.
	Receiver solana.PublicKey
	// Index is the reward, from 0 to [NumRewards] - 1.
	Index int
	// Ranges are the indexes of the ranges whose rewards are brought up to date
	// first. It defaults to all. The other ranges pay out what they had at their
	// last refresh.
	Ranges []int
	// MinAmount is the least to receive, after the transfer fee.
	MinAmount uint64
}

// ClaimReward builds the claim of one of a position's rewards.
func (c *Client) ClaimReward(ctx context.Context, params ClaimRewardParams) ([]solana.Instruction, error) {
	p, err := params.resolve()
	if err != nil {
		return nil, err
	}
	pool := p.Position.Pool
	reward, err := pool.reward(params.Index)
	if err != nil {
		return nil, err
	}
	receiver, err := p.receiver(params.Receiver)
	if err != nil {
		return nil, err
	}
	refresh, err := p.refresh(params.Ranges)
	if err != nil {
		return nil, err
	}
	account, err := openTokenAccount(orDefault(params.Payer, p.signer()), receiver, p.signer(), reward.token())
	if err != nil {
		return nil, err
	}
	hooks, err := c.resolveHooks(ctx, reward.withdrawTransfer(account.address, receiver))
	if err != nil {
		return nil, err
	}
	builder := dlmmproidl.NewClaimRewardInstructionBuilder().
		SetRewardIndex(uint8(params.Index)).
		SetMinAmount(params.MinAmount).
		SetRemainingAccountInfo(hooks.info).
		SetPoolAccount(pool.Address).
		SetPoolAuthorityAccount(PoolAuthority).
		SetPositionAccount(p.Position.Address).
		SetNftAccountAccount(p.NFTAccount).
		SetSignerAccount(p.signer()).
		SetRewardVaultAccount(reward.Vault).
		SetRewardMintAccount(reward.Mint).
		SetUserTokenAccountAccount(account.address).
		SetTokenProgramAccount(tokenProgram(reward.TokenFlag)).
		SetMemoProgramAccount(solana.MemoProgramID).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID)
	builder.AccountMetaSlice = append(builder.AccountMetaSlice, hooks.metas...)
	claim, err := builder.ValidateAndBuild()
	if err != nil {
		return nil, err
	}
	return wrapAll([]solana.Instruction{refresh, claim}, account), nil
}

// WithdrawIneligibleRewardsParams are the parameters of
// [Client.WithdrawIneligibleRewards].
type WithdrawIneligibleRewardsParams struct {
	Pool Pool
	// Index is the reward, from 0 to [NumRewards] - 1.
	Index int
	// Authority is the reward's authority, who signs.
	Authority solana.PublicKey
	// Receiver gets the tokens. It defaults to Authority. SOL stays wrapped for
	// anyone else.
	Receiver solana.PublicKey
	// MinAmount is the least to receive, after the transfer fee.
	MinAmount uint64
}

// WithdrawIneligibleRewards builds the withdrawal of what a reward emitted while
// the pool had no liquidity at its price. The emission has to be over.
func (c *Client) WithdrawIneligibleRewards(ctx context.Context, params WithdrawIneligibleRewardsParams) ([]solana.Instruction, error) {
	reward, err := params.Pool.reward(params.Index)
	if err != nil {
		return nil, err
	}
	if err := requireKey("authority", params.Authority); err != nil {
		return nil, err
	}
	receiver := orDefault(params.Receiver, params.Authority)
	account, err := openTokenAccount(params.Authority, receiver, params.Authority, reward.token())
	if err != nil {
		return nil, err
	}
	hooks, err := c.resolveHooks(ctx, reward.withdrawTransfer(account.address, receiver))
	if err != nil {
		return nil, err
	}
	builder := dlmmproidl.NewWithdrawIneligibleRewardsInstructionBuilder().
		SetIndex(uint8(params.Index)).
		SetMinAmount(params.MinAmount).
		SetRemainingAccountsInfo(hooks.info).
		SetPoolAccount(params.Pool.Address).
		SetPoolAuthorityAccount(PoolAuthority).
		SetRewardVaultAccount(reward.Vault).
		SetRewardMintAccount(reward.Mint).
		SetReceiverTokenAccountAccount(account.address).
		SetAuthorityAccount(params.Authority).
		SetTokenProgramAccount(tokenProgram(reward.TokenFlag)).
		SetMemoProgramAccount(solana.MemoProgramID).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID)
	builder.AccountMetaSlice = append(builder.AccountMetaSlice, hooks.metas...)
	withdraw, err := builder.ValidateAndBuild()
	if err != nil {
		return nil, err
	}
	return wrap(withdraw, account), nil
}

// withdrawTransfer is the transfer of the reward from its vault to user's
// account.
func (r PoolReward) withdrawTransfer(destination, user solana.PublicKey) hookTransfer {
	return hookTransfer{
		kind:        dlmmproidl.AccountsType_TransferHookReward,
		token:       r.token(),
		source:      r.Vault,
		destination: destination,
		authority:   PoolAuthority,
		user:        user,
	}
}

// reward returns a reward that is set up.
func (p Pool) reward(index int) (PoolReward, error) {
	if index < 0 || index >= len(p.Rewards) || p.Rewards[index].Mint.IsZero() {
		return PoolReward{}, fmt.Errorf("%w: pool %s has no reward %d", ErrInvalidParameter, p.Address, index)
	}
	return p.Rewards[index], nil
}

// RewardAmount returns what a Q64.64 emission per second pays out over a number
// of seconds, rounded up. The funder pays the transfer fee on top.
func RewardAmount(emissionPerSecond *big.Int, seconds uint64) (uint64, error) {
	if _, err := toU128("emission per second", emissionPerSecond); err != nil {
		return 0, err
	}
	return toU64(mulDiv(emissionPerSecond, bigU64(seconds), oneQ64, roundUp))
}
