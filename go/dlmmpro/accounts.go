package dlmmpro

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"slices"

	bin "github.com/gagliardetto/binary"
	"github.com/gagliardetto/solana-go"
	token2022 "github.com/gagliardetto/solana-go/programs/token-2022"
	"github.com/gagliardetto/solana-go/rpc"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// Byte offsets of the fields that accounts are searched by.
const (
	poolTokenXMintOffset = 8
	poolTokenYMintOffset = poolTokenXMintOffset + 32
	// accountPoolOffset is where positions and limit orders hold their pool.
	accountPoolOffset = 8
)

// Sizes of the items that follow the fields of an account. They are smaller in
// a pool without rewards.
const (
	positionRangeSize           = 128
	positionRangeWithRewardSize = positionRangeSize + NumRewards*32
	tickSize                    = 160
	tickWithRewardSize          = tickSize + NumRewards*16
	limitOrderTickSize          = 24
	observationSize             = 16
)

// tokenBadgeDiscriminator prefixes a token badge. The DLMM Pro IDL has the type
// but not the account, which belongs to the access registry.
var tokenBadgeDiscriminator = []byte{116, 219, 204, 229, 249, 116, 255, 150}

// FetchPool reads a pool.
func (c *Client) FetchPool(ctx context.Context, address solana.PublicKey) (Pool, error) {
	return fetchOne(ctx, c, address, DecodePool)
}

// FetchPools reads pools, in the order of addresses.
func (c *Client) FetchPools(ctx context.Context, addresses ...solana.PublicKey) ([]Pool, error) {
	return fetchMany(ctx, c, addresses, DecodePool)
}

// FetchAllPools reads every pool of the program.
func (c *Client) FetchAllPools(ctx context.Context) ([]Pool, error) {
	return search(ctx, c, dlmmproidl.PoolDiscriminator, DecodePool)
}

// FetchPoolsByTokenX reads the pools whose token X is mint.
func (c *Client) FetchPoolsByTokenX(ctx context.Context, mint solana.PublicKey) ([]Pool, error) {
	return search(ctx, c, dlmmproidl.PoolDiscriminator, DecodePool, matchKey(poolTokenXMintOffset, mint))
}

// FetchPoolsByTokenY reads the pools whose token Y is mint.
func (c *Client) FetchPoolsByTokenY(ctx context.Context, mint solana.PublicKey) ([]Pool, error) {
	return search(ctx, c, dlmmproidl.PoolDiscriminator, DecodePool, matchKey(poolTokenYMintOffset, mint))
}

// FetchStaticConfig reads a static config.
func (c *Client) FetchStaticConfig(ctx context.Context, address solana.PublicKey) (StaticConfig, error) {
	return fetchOne(ctx, c, address, decodeStaticConfig)
}

// FetchAllStaticConfigs reads every static config of the program.
func (c *Client) FetchAllStaticConfigs(ctx context.Context) ([]StaticConfig, error) {
	return search(ctx, c, dlmmproidl.StaticConfigDiscriminator, decodeStaticConfig)
}

// FetchDynamicConfig reads a dynamic config.
func (c *Client) FetchDynamicConfig(ctx context.Context, address solana.PublicKey) (DynamicConfig, error) {
	return fetchOne(ctx, c, address, decodeDynamicConfig)
}

// FetchAllDynamicConfigs reads every dynamic config of the program.
func (c *Client) FetchAllDynamicConfigs(ctx context.Context) ([]DynamicConfig, error) {
	return search(ctx, c, dlmmproidl.DynamicConfigDiscriminator, decodeDynamicConfig)
}

// FetchPosition reads a position and its pool.
func (c *Client) FetchPosition(ctx context.Context, address solana.PublicKey) (Position, error) {
	return fetchOneInPool(ctx, c, address, DecodePosition)
}

// FetchPositions reads positions and their pools, in the order of addresses.
func (c *Client) FetchPositions(ctx context.Context, addresses ...solana.PublicKey) ([]Position, error) {
	return fetchManyInPools(ctx, c, addresses, DecodePosition)
}

// FetchPositionsByPool reads every position in a pool.
func (c *Client) FetchPositionsByPool(ctx context.Context, pool solana.PublicKey) ([]Position, error) {
	return searchPool(ctx, c, pool, dlmmproidl.PositionArrayDiscriminator, DecodePosition)
}

// FetchPositionsByOwner reads the positions whose NFT owner holds.
func (c *Client) FetchPositionsByOwner(ctx context.Context, owner solana.PublicKey) ([]Position, error) {
	mints, err := c.fetchNFTsByOwner(ctx, owner)
	if err != nil {
		return nil, err
	}
	return fetchByNFTs(ctx, c, mints, FindPositionAddress, DecodePosition)
}

// FetchPositionsByDelegate reads the positions whose NFT is delegated to
// delegate.
func (c *Client) FetchPositionsByDelegate(ctx context.Context, delegate solana.PublicKey) ([]Position, error) {
	mints, err := c.fetchNFTsByDelegate(ctx, delegate)
	if err != nil {
		return nil, err
	}
	return fetchByNFTs(ctx, c, mints, FindPositionAddress, DecodePosition)
}

// FetchLimitOrder reads a limit order and its pool.
func (c *Client) FetchLimitOrder(ctx context.Context, address solana.PublicKey) (LimitOrder, error) {
	return fetchOneInPool(ctx, c, address, DecodeLimitOrder)
}

// FetchLimitOrders reads limit orders and their pools, in the order of
// addresses.
func (c *Client) FetchLimitOrders(ctx context.Context, addresses ...solana.PublicKey) ([]LimitOrder, error) {
	return fetchManyInPools(ctx, c, addresses, DecodeLimitOrder)
}

// FetchLimitOrdersByPool reads every limit order in a pool.
func (c *Client) FetchLimitOrdersByPool(ctx context.Context, pool solana.PublicKey) ([]LimitOrder, error) {
	return searchPool(ctx, c, pool, dlmmproidl.LimitOrderDiscriminator, DecodeLimitOrder)
}

// FetchLimitOrdersByOwner reads the limit orders whose NFT owner holds.
func (c *Client) FetchLimitOrdersByOwner(ctx context.Context, owner solana.PublicKey) ([]LimitOrder, error) {
	mints, err := c.fetchNFTsByOwner(ctx, owner)
	if err != nil {
		return nil, err
	}
	return fetchByNFTs(ctx, c, mints, FindLimitOrderAddress, DecodeLimitOrder)
}

// FetchLimitOrdersByDelegate reads the limit orders whose NFT is delegated to
// delegate.
func (c *Client) FetchLimitOrdersByDelegate(ctx context.Context, delegate solana.PublicKey) ([]LimitOrder, error) {
	mints, err := c.fetchNFTsByDelegate(ctx, delegate)
	if err != nil {
		return nil, err
	}
	return fetchByNFTs(ctx, c, mints, FindLimitOrderAddress, DecodeLimitOrder)
}

// FetchTickArrays reads tick arrays of a pool by their indexes, in that order.
// See [TickArrayIndex].
func (c *Client) FetchTickArrays(ctx context.Context, pool Pool, indexes ...int32) ([]TickArray, error) {
	addresses, err := findTickArrays(pool.Address, indexes)
	if err != nil {
		return nil, err
	}
	return fetchMany(ctx, c, addresses, poolDecoder[TickArray](DecodeTickArray).with(pool))
}

// FetchBitmapExtension reads the bitmap of a pool's outer tick arrays, for a
// pool that has one.
func (c *Client) FetchBitmapExtension(ctx context.Context, pool solana.PublicKey) (*dlmmproidl.TickArrayBitmapExtension, error) {
	address, err := FindBitmapExtensionAddress(pool)
	if err != nil {
		return nil, err
	}
	return fetchOne(ctx, c, address, decodeBitmapExtension)
}

// FetchOracle reads a pool's oracle.
func (c *Client) FetchOracle(ctx context.Context, pool solana.PublicKey) (Oracle, error) {
	address, err := FindOracleAddress(pool)
	if err != nil {
		return Oracle{}, err
	}
	return fetchOne(ctx, c, address, DecodeOracle)
}

// FetchTokenBadge reads the badge of a mint with extensions that the program
// does not take from everyone.
func (c *Client) FetchTokenBadge(ctx context.Context, mint solana.PublicKey) (dlmmproidl.TokenBadge, error) {
	address, err := FindTokenBadgeAddress(mint)
	if err != nil {
		return dlmmproidl.TokenBadge{}, err
	}
	return fetchOne(ctx, c, address, decodeTokenBadge)
}

// FetchCircuitBreaker reads the program's circuit breaker. See
// [IsActionEnabled].
func (c *Client) FetchCircuitBreaker(ctx context.Context) (dlmmproidl.CircuitBreaker, error) {
	return fetchOne(ctx, c, PoolAuthority, decodeCircuitBreaker)
}

// DecodePool decodes a pool that was read some other way, for example by a
// subscription.
func DecodePool(address solana.PublicKey, raw *rpc.Account) (Pool, error) {
	pool := Pool{Address: address}
	rest, err := decodeAccount(address, raw, &pool.Data)
	if err != nil {
		return Pool{}, err
	}
	decoder := bin.NewBorshDecoder(rest)
	if pool.Has(PoolExtensionLiquidityMining) {
		var rewards [NumRewards]PoolReward
		if err := decoder.Decode(&rewards); err != nil {
			return Pool{}, fmt.Errorf("decode rewards of pool %s: %w", address, err)
		}
		pool.Rewards = rewards[:]
	}
	if pool.Has(PoolExtensionActivationAccess) {
		var activation dlmmproidl.PoolActivationParameters
		if err := decoder.Decode(&activation); err != nil {
			return Pool{}, fmt.Errorf("decode activation of pool %s: %w", address, err)
		}
		pool.Activation = decodePoolActivation(activation)
	}
	return pool, nil
}

// DecodePosition decodes a position of a pool, like [DecodePool].
func DecodePosition(pool Pool, address solana.PublicKey, raw *rpc.Account) (Position, error) {
	position := Position{Address: address, Pool: pool}
	rest, err := decodeAccount(address, raw, &position.Data)
	if err != nil {
		return Position{}, err
	}
	size := positionRangeSize
	if pool.Has(PoolExtensionLiquidityMining) {
		size = positionRangeWithRewardSize
	}
	if position.Ranges, err = decodeItems[PositionRange](rest, size, positionRangeWithRewardSize); err != nil {
		return Position{}, fmt.Errorf("decode ranges of position %s: %w", address, err)
	}
	return position, nil
}

// DecodeLimitOrder decodes a limit order of a pool, like [DecodePool].
func DecodeLimitOrder(pool Pool, address solana.PublicKey, raw *rpc.Account) (LimitOrder, error) {
	order := LimitOrder{Address: address, Pool: pool}
	rest, err := decodeAccount(address, raw, &order.Data)
	if err != nil {
		return LimitOrder{}, err
	}
	if order.Ticks, err = decodeItems[LimitOrderTick](rest, limitOrderTickSize, limitOrderTickSize); err != nil {
		return LimitOrder{}, fmt.Errorf("decode ticks of limit order %s: %w", address, err)
	}
	return order, nil
}

// DecodeTickArray decodes a tick array of a pool, like [DecodePool].
func DecodeTickArray(pool Pool, address solana.PublicKey, raw *rpc.Account) (TickArray, error) {
	array := TickArray{Address: address}
	rest, err := decodeAccount(address, raw, &array.Data)
	if err != nil {
		return TickArray{}, err
	}
	size := tickSize
	if pool.Has(PoolExtensionLiquidityMining) {
		size = tickWithRewardSize
	}
	if array.Ticks, err = decodeItems[Tick](rest, size, tickWithRewardSize); err != nil {
		return TickArray{}, fmt.Errorf("decode ticks of tick array %s: %w", address, err)
	}
	return array, nil
}

// DecodeOracle decodes an oracle, like [DecodePool].
func DecodeOracle(address solana.PublicKey, raw *rpc.Account) (Oracle, error) {
	oracle := Oracle{Address: address}
	rest, err := decodeAccount(address, raw, &oracle.Data)
	if err != nil {
		return Oracle{}, err
	}
	if oracle.Observations, err = decodeItems[Observation](rest, observationSize, observationSize); err != nil {
		return Oracle{}, fmt.Errorf("decode observations of oracle %s: %w", address, err)
	}
	return oracle, nil
}

func decodeStaticConfig(address solana.PublicKey, raw *rpc.Account) (StaticConfig, error) {
	config := StaticConfig{Address: address}
	_, err := decodeAccount(address, raw, &config.Data)
	return config, err
}

func decodeDynamicConfig(address solana.PublicKey, raw *rpc.Account) (DynamicConfig, error) {
	config := DynamicConfig{Address: address}
	_, err := decodeAccount(address, raw, &config.Data)
	return config, err
}

func decodeBitmapExtension(address solana.PublicKey, raw *rpc.Account) (*dlmmproidl.TickArrayBitmapExtension, error) {
	extension := new(dlmmproidl.TickArrayBitmapExtension)
	if _, err := decodeAccount(address, raw, extension); err != nil {
		return nil, err
	}
	return extension, nil
}

// decodeCircuitBreaker decodes the circuit breaker, which is kept in the pool
// authority. That has no data until it is set up, when nothing is disabled.
func decodeCircuitBreaker(address solana.PublicKey, raw *rpc.Account) (dlmmproidl.CircuitBreaker, error) {
	var breaker dlmmproidl.CircuitBreaker
	if isEmpty(raw) {
		return breaker, nil
	}
	_, err := decodeAccount(address, raw, &breaker)
	return breaker, err
}

func decodeTokenBadge(address solana.PublicKey, raw *rpc.Account) (dlmmproidl.TokenBadge, error) {
	var badge dlmmproidl.TokenBadge
	if isEmpty(raw) {
		return badge, fmt.Errorf("%w: token badge %s", ErrAccountNotFound, address)
	}
	data, ok := bytes.CutPrefix(raw.Data.GetBinary(), tokenBadgeDiscriminator)
	if !ok || raw.Owner != AccessRegistryProgramID {
		return badge, fmt.Errorf("account %s is not a token badge", address)
	}
	if err := bin.NewBorshDecoder(data).Decode(&badge); err != nil {
		return badge, fmt.Errorf("decode token badge %s: %w", address, err)
	}
	return badge, nil
}

// decodeAccount decodes the fields of an account of the program and returns the
// data after them.
func decodeAccount(address solana.PublicKey, raw *rpc.Account, account any) ([]byte, error) {
	if err := checkOwner(address, raw); err != nil {
		return nil, err
	}
	data := raw.Data.GetBinary()
	decoder := bin.NewBorshDecoder(data)
	if err := decoder.Decode(account); err != nil {
		return nil, fmt.Errorf("decode account %s: %w", address, err)
	}
	return data[decoder.Position():], nil
}

func checkOwner(address solana.PublicKey, raw *rpc.Account) error {
	if isEmpty(raw) {
		return fmt.Errorf("%w: %s", ErrAccountNotFound, address)
	}
	if raw.Owner != dlmmproidl.ProgramID {
		return fmt.Errorf("account %s is owned by %s, not by the DLMM Pro program", address, raw.Owner)
	}
	return nil
}

// decodeItems decodes the items of size bytes in data. Fields past size, up to
// fullSize, stay zero.
func decodeItems[T any](data []byte, size, fullSize int) ([]T, error) {
	if len(data)%size != 0 {
		return nil, fmt.Errorf("%d bytes do not split into items of %d", len(data), size)
	}
	items := make([]T, len(data)/size)
	item := make([]byte, fullSize)
	for i := range items {
		copy(item, data[i*size:(i+1)*size])
		if err := bin.NewBorshDecoder(item).Decode(&items[i]); err != nil {
			return nil, err
		}
	}
	return items, nil
}

func (c *Client) fetchRaw(ctx context.Context, addresses ...solana.PublicKey) ([]*rpc.Account, error) {
	accounts := make([]*rpc.Account, 0, len(addresses))
	for batch := range slices.Chunk(addresses, maxMultipleAccounts) {
		result, err := c.rpc.GetMultipleAccountsWithOpts(ctx, batch, &rpc.GetMultipleAccountsOpts{
			Commitment: c.commitment,
			Encoding:   solana.EncodingBase64,
		})
		if err != nil {
			return nil, fmt.Errorf("fetch accounts: %w", err)
		}
		if len(result.Value) != len(batch) {
			return nil, fmt.Errorf("fetch accounts: the RPC returned %d of %d", len(result.Value), len(batch))
		}
		accounts = append(accounts, result.Value...)
	}
	return accounts, nil
}

type decoder[T any] func(address solana.PublicKey, raw *rpc.Account) (T, error)

func fetchOne[T any](ctx context.Context, c *Client, address solana.PublicKey, decode decoder[T]) (T, error) {
	raw, err := c.fetchRaw(ctx, address)
	if err != nil {
		var zero T
		return zero, err
	}
	return decode(address, raw[0])
}

func fetchMany[T any](ctx context.Context, c *Client, addresses []solana.PublicKey, decode decoder[T]) ([]T, error) {
	raw, err := c.fetchRaw(ctx, addresses...)
	if err != nil {
		return nil, err
	}
	accounts := make([]T, len(raw))
	for i, account := range raw {
		if accounts[i], err = decode(addresses[i], account); err != nil {
			return nil, err
		}
	}
	return accounts, nil
}

// search reads the accounts of the program that have discriminator and match
// filters.
func search[T any](ctx context.Context, c *Client, discriminator []byte, decode decoder[T], filters ...rpc.RPCFilter) ([]T, error) {
	raw, err := c.rpc.GetProgramAccountsWithOpts(ctx, dlmmproidl.ProgramID, &rpc.GetProgramAccountsOpts{
		Commitment: c.commitment,
		Encoding:   solana.EncodingBase64,
		Filters: append([]rpc.RPCFilter{{
			Memcmp: &rpc.RPCFilterMemcmp{Offset: 0, Bytes: discriminator},
		}}, filters...),
	})
	if err != nil {
		return nil, fmt.Errorf("fetch program accounts: %w", err)
	}
	accounts := make([]T, len(raw))
	for i, keyed := range raw {
		if accounts[i], err = decode(keyed.Pubkey, keyed.Account); err != nil {
			return nil, err
		}
	}
	return accounts, nil
}

// poolDecoder decodes an account whose layout depends on its pool.
type poolDecoder[T any] func(pool Pool, address solana.PublicKey, raw *rpc.Account) (T, error)

func (decode poolDecoder[T]) with(pool Pool) decoder[T] {
	return func(address solana.PublicKey, raw *rpc.Account) (T, error) { return decode(pool, address, raw) }
}

func fetchOneInPool[T any](ctx context.Context, c *Client, address solana.PublicKey, decode poolDecoder[T]) (T, error) {
	accounts, err := fetchManyInPools(ctx, c, []solana.PublicKey{address}, decode)
	if err != nil {
		var zero T
		return zero, err
	}
	return accounts[0], nil
}

func fetchManyInPools[T any](ctx context.Context, c *Client, addresses []solana.PublicKey, decode poolDecoder[T]) ([]T, error) {
	raw, err := c.fetchRaw(ctx, addresses...)
	if err != nil {
		return nil, err
	}
	return decodeInPools(ctx, c, addresses, raw, decode)
}

// decodeInPools reads the pools of accounts and decodes the accounts with them.
func decodeInPools[T any](ctx context.Context, c *Client, addresses []solana.PublicKey, raw []*rpc.Account, decode poolDecoder[T]) ([]T, error) {
	pools := make(map[solana.PublicKey]Pool)
	var poolAddresses []solana.PublicKey
	poolOf := make([]solana.PublicKey, len(raw))
	for i, account := range raw {
		if err := checkOwner(addresses[i], account); err != nil {
			return nil, err
		}
		data := account.Data.GetBinary()
		if len(data) < accountPoolOffset+solana.PublicKeyLength {
			return nil, fmt.Errorf("decode account %s: %w", addresses[i], errors.New("data is too short"))
		}
		pool := solana.PublicKeyFromBytes(data[accountPoolOffset:][:solana.PublicKeyLength])
		poolOf[i] = pool
		if _, seen := pools[pool]; !seen {
			pools[pool] = Pool{}
			poolAddresses = append(poolAddresses, pool)
		}
	}
	fetched, err := c.FetchPools(ctx, poolAddresses...)
	if err != nil {
		return nil, err
	}
	for _, pool := range fetched {
		pools[pool.Address] = pool
	}
	accounts := make([]T, len(raw))
	for i, account := range raw {
		if accounts[i], err = decode(pools[poolOf[i]], addresses[i], account); err != nil {
			return nil, err
		}
	}
	return accounts, nil
}

// searchPool reads the accounts of a pool that have discriminator.
func searchPool[T any](ctx context.Context, c *Client, address solana.PublicKey, discriminator []byte, decode poolDecoder[T]) ([]T, error) {
	pool, err := c.FetchPool(ctx, address)
	if err != nil {
		return nil, err
	}
	return search(ctx, c, discriminator, decode.with(pool), matchKey(accountPoolOffset, address))
}

// fetchByNFTs reads the accounts that find derives from mints. An NFT without
// one belongs to something else and is skipped.
func fetchByNFTs[T any](ctx context.Context, c *Client, mints []solana.PublicKey, find func(nftMint solana.PublicKey) (solana.PublicKey, error), decode poolDecoder[T]) ([]T, error) {
	candidates := make([]solana.PublicKey, len(mints))
	for i, mint := range mints {
		address, err := find(mint)
		if err != nil {
			return nil, err
		}
		candidates[i] = address
	}
	raw, err := c.fetchRaw(ctx, candidates...)
	if err != nil {
		return nil, err
	}
	var addresses []solana.PublicKey
	var accounts []*rpc.Account
	for i, account := range raw {
		if !isEmpty(account) {
			addresses = append(addresses, candidates[i])
			accounts = append(accounts, account)
		}
	}
	return decodeInPools(ctx, c, addresses, accounts, decode)
}

func (c *Client) fetchNFTsByOwner(ctx context.Context, owner solana.PublicKey) ([]solana.PublicKey, error) {
	accounts, err := c.rpc.GetTokenAccountsByOwner(ctx, owner, token2022Accounts(), c.tokenAccountsOpts())
	if err != nil {
		return nil, fmt.Errorf("fetch token accounts of owner %s: %w", owner, err)
	}
	return nftMints(accounts.Value)
}

func (c *Client) fetchNFTsByDelegate(ctx context.Context, delegate solana.PublicKey) ([]solana.PublicKey, error) {
	accounts, err := c.rpc.GetTokenAccountsByDelegate(ctx, delegate, token2022Accounts(), c.tokenAccountsOpts())
	if err != nil {
		return nil, fmt.Errorf("fetch token accounts of delegate %s: %w", delegate, err)
	}
	return nftMints(accounts.Value)
}

func token2022Accounts() *rpc.GetTokenAccountsConfig {
	return &rpc.GetTokenAccountsConfig{ProgramId: &solana.Token2022ProgramID}
}

func (c *Client) tokenAccountsOpts() *rpc.GetTokenAccountsOpts {
	return &rpc.GetTokenAccountsOpts{Commitment: c.commitment, Encoding: solana.EncodingBase64}
}

// nftMints returns the mints of the accounts that hold one token.
func nftMints(accounts []*rpc.TokenAccount) ([]solana.PublicKey, error) {
	var mints []solana.PublicKey
	for _, account := range accounts {
		var holding token2022.Account
		if err := bin.NewBinDecoder(account.Account.Data.GetBinary()).Decode(&holding); err != nil {
			return nil, fmt.Errorf("decode token account %s: %w", account.Pubkey, err)
		}
		if holding.Amount == 1 {
			mints = append(mints, holding.Mint)
		}
	}
	return mints, nil
}

// isEmpty tells if an address has no account. One that was only sent lamports
// has none yet.
func isEmpty(account *rpc.Account) bool {
	return account == nil || len(account.Data.GetBinary()) == 0
}

func matchKey(offset uint64, key solana.PublicKey) rpc.RPCFilter {
	return rpc.RPCFilter{Memcmp: &rpc.RPCFilterMemcmp{Offset: offset, Bytes: key[:]}}
}
