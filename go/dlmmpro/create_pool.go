package dlmmpro

import (
	"context"
	"fmt"
	"math/big"

	"github.com/gagliardetto/solana-go"
	"github.com/gagliardetto/solana-go/sysvar"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// NewPoolParams are the parameters that every new pool takes.
type NewPoolParams struct {
	// TokenXMint and TokenYMint are the tokens. Token Y is the quote: the price is
	// in token Y, and [CollectFeeModeOnlyY] collects fees in it.
	TokenXMint, TokenYMint solana.PublicKey
	// Creator can set up a reward of the pool. It does not sign.
	Creator solana.PublicKey
	// Payer signs, and pays for the accounts. It defaults to Creator.
	Payer solana.PublicKey
	// SqrtPrice is the initial Q64.64 sqrt price. See [SqrtPriceFromPrice].
	SqrtPrice *big.Int
}

// PoolSettings are what a pool without a static config chooses itself.
type PoolSettings struct {
	// BaseFee is the base fee. See [FixedBaseFee], [TimeSchedulerBaseFee] and
	// [MarketCapSchedulerBaseFee].
	BaseFee BaseFee
	// DynamicFee follows the volatility of the pool. See [NewDynamicFee].
	// Optional.
	DynamicFee *dlmmproidl.DynamicFeeParameters
	// TickSpacing is from 1 to [MaxTickSpacing].
	TickSpacing uint16
	// CollectFeeMode can be [CollectFeeModeOnlyY] if token Y is SOL, USDC, or a
	// token with a badge.
	CollectFeeMode CollectFeeMode
	ActivationType ActivationType
	// HasRewards gives the pool [PoolExtensionLiquidityMining].
	HasRewards bool
	// Activation gives the pool [PoolExtensionActivationAccess]. Optional.
	Activation *PoolActivation
}

// CreatePoolParams are the parameters of [Client.CreatePool].
type CreatePoolParams struct {
	NewPoolParams
	// Config sets everything else. If it names a pool creator authority, that
	// signs too.
	Config StaticConfig
}

// CreatePool builds the creation of a pool with a static config. A config has one
// pool per pair of tokens.
//
// The pool it returns can go into other builders, to open a position in the same
// transaction.
func (c *Client) CreatePool(ctx context.Context, params CreatePoolParams) (Pool, []solana.Instruction, error) {
	config := params.Config.Data
	if err := checkTickSpacing(config.TickSpacing); err != nil {
		return Pool{}, nil, err
	}
	address, err := FindPoolAddress(params.Config.Address, params.TokenXMint, params.TokenYMint)
	if err != nil {
		return Pool{}, nil, err
	}
	mints, clock, err := c.fetchPoolMints(ctx, params.TokenXMint, params.TokenYMint)
	if err != nil {
		return Pool{}, nil, err
	}
	created, err := params.newPool(address, mints, dlmmproidl.Pool{
		FeeConfig:       config.FeeConfig,
		TickSpacing:     config.TickSpacing,
		CollectFeeMode:  config.CollectFeeMode,
		ActivationType:  config.ActivationType,
		ActivationPoint: CurrentPoint(clock, ActivationType(config.ActivationType)),
		Extensions:      config.Extensions,
		PoolType:        uint8(PoolTypeStatic),
	})
	if err != nil {
		return Pool{}, nil, err
	}
	data := created.pool.Data
	builder := dlmmproidl.NewInitializePoolWithStaticConfigInstructionBuilder().
		SetInitialSqrtPrice(data.SqrtPrice).
		SetPoolAccount(address).
		SetTokenXMintAccount(data.TokenXMint).
		SetTokenYMintAccount(data.TokenYMint).
		SetConfigAccount(params.Config.Address).
		SetOracleAccount(created.oracle).
		SetPoolAuthorityAccount(PoolAuthority).
		SetReserveXAccount(data.ReserveX).
		SetReserveYAccount(data.ReserveY).
		SetCreatorAccount(data.Creator).
		SetPayerAccount(created.payer).
		SetPoolCreatorAuthorityAccount(config.PoolCreatorAuthority).
		SetTokenXProgramAccount(tokenProgram(data.TokenXFlag)).
		SetTokenYProgramAccount(tokenProgram(data.TokenYFlag)).
		SetSystemProgramAccount(solana.SystemProgramID).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID)
	builder.GetPoolCreatorAuthorityAccount().IsSigner = !config.PoolCreatorAuthority.IsZero()
	if !created.extension.IsZero() {
		builder.SetTickArrayBitmapExtensionAccount(created.extension)
	}
	if !created.badgeX.IsZero() {
		builder.SetTokenBadgeXAccount(created.badgeX)
	}
	if !created.badgeY.IsZero() {
		builder.SetTokenBadgeYAccount(created.badgeY)
	}
	create, err := builder.ValidateAndBuild()
	if err != nil {
		return Pool{}, nil, err
	}
	return created.pool, []solana.Instruction{create}, nil
}

// CreateCustomPoolParams are the parameters of [Client.CreateCustomPool].
type CreateCustomPoolParams struct {
	NewPoolParams
	PoolSettings
	// Config is the dynamic config. Its pool creator authority signs, and becomes
	// the partner of the pool.
	Config DynamicConfig
}

// CreateCustomPool builds the creation of a pool with a dynamic config and its
// own settings. It returns the pool for other builders, like
// [Client.CreatePool].
func (c *Client) CreateCustomPool(ctx context.Context, params CreateCustomPoolParams) (Pool, []solana.Instruction, error) {
	address, err := FindPoolAddress(params.Config.Address, params.TokenXMint, params.TokenYMint)
	if err != nil {
		return Pool{}, nil, err
	}
	created, parameters, err := c.newCustomPool(ctx, params.NewPoolParams, params.PoolSettings, address, PoolTypeDynamic)
	if err != nil {
		return Pool{}, nil, err
	}
	authority := params.Config.Data.PoolCreatorAuthority
	created.pool.Data.PartnerFeeBps = params.Config.Data.PartnerFeeBps
	created.pool.Data.PoolPartner.Partner = authority
	data := created.pool.Data
	builder := dlmmproidl.NewInitializePoolWithDynamicConfigInstructionBuilder().
		SetParameters(parameters).
		SetPoolAccount(address).
		SetTokenXMintAccount(data.TokenXMint).
		SetTokenYMintAccount(data.TokenYMint).
		SetConfigAccount(params.Config.Address).
		SetOracleAccount(created.oracle).
		SetPoolAuthorityAccount(PoolAuthority).
		SetReserveXAccount(data.ReserveX).
		SetReserveYAccount(data.ReserveY).
		SetCreatorAccount(data.Creator).
		SetPayerAccount(created.payer).
		SetPoolCreatorAuthorityAccount(authority).
		SetTokenXProgramAccount(tokenProgram(data.TokenXFlag)).
		SetTokenYProgramAccount(tokenProgram(data.TokenYFlag)).
		SetSystemProgramAccount(solana.SystemProgramID).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID)
	if !created.extension.IsZero() {
		builder.SetTickArrayBitmapExtensionAccount(created.extension)
	}
	if !created.badgeX.IsZero() {
		builder.SetTokenBadgeXAccount(created.badgeX)
	}
	if !created.badgeY.IsZero() {
		builder.SetTokenBadgeYAccount(created.badgeY)
	}
	create, err := builder.ValidateAndBuild()
	if err != nil {
		return Pool{}, nil, err
	}
	return created.pool, []solana.Instruction{create}, nil
}

// CreateLaunchPoolParams are the parameters of [Client.CreateLaunchPool].
type CreateLaunchPoolParams struct {
	// NewPoolParams name the tokens. Payer has to hold some of both.
	NewPoolParams
	PoolSettings
}

// CreateLaunchPool builds the creation of a pool without a config. There is one
// per pair of tokens. It returns the pool for other builders, like
// [Client.CreatePool].
func (c *Client) CreateLaunchPool(ctx context.Context, params CreateLaunchPoolParams) (Pool, []solana.Instruction, error) {
	address, err := FindLaunchPoolAddress(params.TokenXMint, params.TokenYMint)
	if err != nil {
		return Pool{}, nil, err
	}
	created, parameters, err := c.newCustomPool(ctx, params.NewPoolParams, params.PoolSettings, address, PoolTypeLaunchPool)
	if err != nil {
		return Pool{}, nil, err
	}
	// A single lamport of wrapped SOL is enough to hold some.
	tokenX, err := openPayingAccount(created.payer, created.payer, created.pool.tokenX(), 1)
	if err != nil {
		return Pool{}, nil, err
	}
	tokenY, err := openPayingAccount(created.payer, created.payer, created.pool.tokenY(), 1)
	if err != nil {
		return Pool{}, nil, err
	}
	data := created.pool.Data
	builder := dlmmproidl.NewInitializeLaunchPoolInstructionBuilder().
		SetParameters(parameters).
		SetPoolAccount(address).
		SetTokenXMintAccount(data.TokenXMint).
		SetTokenYMintAccount(data.TokenYMint).
		SetOracleAccount(created.oracle).
		SetPoolAuthorityAccount(PoolAuthority).
		SetReserveXAccount(data.ReserveX).
		SetReserveYAccount(data.ReserveY).
		SetCreatorAccount(data.Creator).
		SetPayerAccount(created.payer).
		SetTokenXProgramAccount(tokenProgram(data.TokenXFlag)).
		SetTokenYProgramAccount(tokenProgram(data.TokenYFlag)).
		SetSystemProgramAccount(solana.SystemProgramID).
		SetUserTokenXAccount(tokenX.address).
		SetUserTokenYAccount(tokenY.address).
		SetEventAuthorityAccount(eventAuthority).
		SetProgramAccount(dlmmproidl.ProgramID)
	if !created.extension.IsZero() {
		builder.SetTickArrayBitmapExtensionAccount(created.extension)
	}
	if !created.badgeX.IsZero() {
		builder.SetTokenBadgeXAccount(created.badgeX)
	}
	if !created.badgeY.IsZero() {
		builder.SetTokenBadgeYAccount(created.badgeY)
	}
	create, err := builder.ValidateAndBuild()
	if err != nil {
		return Pool{}, nil, err
	}
	return created.pool, wrap(create, tokenX, tokenY), nil
}

// newPool is a pool as the instruction that creates it leaves it, and the
// accounts that are created with it.
type newPool struct {
	pool              Pool
	payer             solana.PublicKey
	oracle, extension solana.PublicKey
	badgeX, badgeY    solana.PublicKey
}

// newPool fills in what the parameters set in the settings of a new pool.
func (p NewPoolParams) newPool(address solana.PublicKey, mints []poolMint, data dlmmproidl.Pool) (newPool, error) {
	if p.TokenXMint == p.TokenYMint {
		return newPool{}, fmt.Errorf("%w: both tokens are %s", ErrInvalidParameter, p.TokenXMint)
	}
	if err := requireKey("creator", p.Creator); err != nil {
		return newPool{}, err
	}
	canBeQuote := p.TokenYMint == solana.WrappedSol || p.TokenYMint == usdcMint || !mints[1].badge.IsZero()
	if CollectFeeMode(data.CollectFeeMode) == CollectFeeModeOnlyY && !canBeQuote {
		return newPool{}, fmt.Errorf("%w: token Y %s has no badge, so the pool cannot collect all fees in it", ErrInvalidParameter, p.TokenYMint)
	}
	tickID, err := TickAtSqrtPrice(p.SqrtPrice)
	if err != nil {
		return newPool{}, err
	}
	sqrtPrice, err := toU128("sqrt price", p.SqrtPrice)
	if err != nil {
		return newPool{}, err
	}
	created := newPool{payer: orDefault(p.Payer, p.Creator), badgeX: mints[0].badge, badgeY: mints[1].badge}
	data.TokenXMint, data.TokenYMint = p.TokenXMint, p.TokenYMint
	data.TokenXFlag, data.TokenYFlag = mints[0].flag(), mints[1].flag()
	data.Creator = p.Creator
	data.InitSqrtPrice, data.SqrtPrice = sqrtPrice, sqrtPrice
	data.TickCurrentId = tickID
	if data.ReserveX, err = FindReserveAddress(address, p.TokenXMint); err != nil {
		return newPool{}, err
	}
	if data.ReserveY, err = FindReserveAddress(address, p.TokenYMint); err != nil {
		return newPool{}, err
	}
	if created.oracle, err = FindOracleAddress(address); err != nil {
		return newPool{}, err
	}
	// Liquidity at the price of a pool this far out needs the extension.
	if isOuterTickArray(TickArrayIndex(tickID, data.TickSpacing)) {
		data.IsBitmapExtensionInitialized = 1
		if created.extension, err = FindBitmapExtensionAddress(address); err != nil {
			return newPool{}, err
		}
	}
	created.pool = Pool{Address: address, Data: data}
	if created.pool.Has(PoolExtensionLiquidityMining) {
		created.pool.Rewards = make([]PoolReward, NumRewards)
	}
	return created, nil
}

// newCustomPool is newPool for a pool with its own settings. It also returns
// them as the instruction takes them.
func (c *Client) newCustomPool(ctx context.Context, params NewPoolParams, settings PoolSettings, address solana.PublicKey, poolType PoolType) (newPool, dlmmproidl.InitializePoolWithDynamicParameters, error) {
	var parameters dlmmproidl.InitializePoolWithDynamicParameters
	mints, clock, err := c.fetchPoolMints(ctx, params.TokenXMint, params.TokenYMint)
	if err != nil {
		return newPool{}, parameters, err
	}
	currentPoint := CurrentPoint(clock, settings.ActivationType)
	if parameters, err = settings.parameters(params.SqrtPrice, currentPoint); err != nil {
		return newPool{}, parameters, err
	}
	data := dlmmproidl.Pool{
		FeeConfig:       newFeeConfig(parameters.PoolFees),
		TickSpacing:     settings.TickSpacing,
		CollectFeeMode:  uint8(settings.CollectFeeMode),
		ActivationType:  uint8(settings.ActivationType),
		ActivationPoint: currentPoint,
		Extensions:      parameters.Extensions,
		PoolType:        uint8(poolType),
	}
	if parameters.ActivationPoint != nil {
		data.ActivationPoint = *parameters.ActivationPoint
	}
	created, err := params.newPool(address, mints, data)
	created.pool.Activation = settings.Activation
	return created, parameters, err
}

// parameters checks the settings by the rules for new pools.
func (s PoolSettings) parameters(sqrtPrice *big.Int, currentPoint uint64) (dlmmproidl.InitializePoolWithDynamicParameters, error) {
	params := dlmmproidl.InitializePoolWithDynamicParameters{
		PoolFees:       dlmmproidl.PoolFeeParameters{DynamicFeeParameter: s.DynamicFee},
		TickSpacing:    s.TickSpacing,
		CollectFeeMode: uint8(s.CollectFeeMode),
		ActivationType: uint8(s.ActivationType),
	}
	var err error
	if params.PoolFees.BaseFeeParameter, err = s.BaseFee.Parameters(); err != nil {
		return params, err
	}
	if s.DynamicFee != nil {
		if err := validateDynamicFee(*s.DynamicFee); err != nil {
			return params, err
		}
	}
	if err := checkTickSpacing(s.TickSpacing); err != nil {
		return params, err
	}
	if s.CollectFeeMode > CollectFeeModeOnlyY {
		return params, fmt.Errorf("%w: collect fee mode %d", ErrInvalidParameter, s.CollectFeeMode)
	}
	if s.ActivationType > ActivationTypeTimestamp {
		return params, fmt.Errorf("%w: activation type %d", ErrInvalidParameter, s.ActivationType)
	}
	if params.InitialSqrtPrice, err = toU128("sqrt price", sqrtPrice); err != nil {
		return params, err
	}
	if s.HasRewards {
		params.Extensions |= uint8(PoolExtensionLiquidityMining)
	}
	if s.Activation == nil {
		return params, nil
	}
	params.Extensions |= uint8(PoolExtensionActivationAccess)
	err = s.Activation.validate(activationContext{
		currentPoint:   currentPoint,
		activationType: s.ActivationType,
		initSqrtPrice:  sqrtPrice,
		tickSpacing:    s.TickSpacing,
	})
	if err != nil {
		return params, err
	}
	params.ActivationPoint = s.Activation.point()
	params.PoolActivation, err = s.Activation.parameters()
	return params, err
}

func newFeeConfig(fees dlmmproidl.PoolFeeParameters) dlmmproidl.FeeConfig {
	config := dlmmproidl.FeeConfig{BaseFee: dlmmproidl.BaseFeeConfig(fees.BaseFeeParameter)}
	if fee := fees.DynamicFeeParameter; fee != nil {
		config.DynamicFee = dlmmproidl.DynamicFeeConfig{
			MaxVolatilityAccumulator:       fee.MaxVolatilityAccumulator,
			VariableFeeControl:             fee.VariableFeeControl,
			FilterPeriod:                   fee.FilterPeriod,
			DecayPeriod:                    fee.DecayPeriod,
			ReductionFactor:                fee.ReductionFactor,
			MinDeltaTickForSignificantSwap: fee.MinDeltaTickForSignificantSwap,
			Initialized:                    1,
		}
	}
	return config
}

// poolMint is the token program of a mint and its token badge, which is zero for
// a mint without one.
type poolMint struct{ program, badge solana.PublicKey }

func (m poolMint) flag() uint8 {
	if m.program == solana.TokenProgramID {
		return 0
	}
	return 1
}

// fetchPoolMints reads mints with their token badges, and the clock.
func (c *Client) fetchPoolMints(ctx context.Context, addresses ...solana.PublicKey) ([]poolMint, sysvar.Clock, error) {
	accounts := []solana.PublicKey{solana.SysVarClockPubkey}
	for _, address := range addresses {
		badge, err := FindTokenBadgeAddress(address)
		if err != nil {
			return nil, sysvar.Clock{}, err
		}
		accounts = append(accounts, address, badge)
	}
	raw, err := c.fetchRaw(ctx, accounts...)
	if err != nil {
		return nil, sysvar.Clock{}, err
	}
	clock, err := decodeClock(raw[0])
	if err != nil {
		return nil, sysvar.Clock{}, err
	}
	mints := make([]poolMint, len(addresses))
	for i, address := range addresses {
		mint, badge := raw[1+2*i], raw[2+2*i]
		if err := checkMint(address, mint); err != nil {
			return nil, sysvar.Clock{}, err
		}
		mints[i].program = mint.Owner
		if !isEmpty(badge) {
			mints[i].badge = accounts[2+2*i]
		}
	}
	return mints, clock, nil
}
