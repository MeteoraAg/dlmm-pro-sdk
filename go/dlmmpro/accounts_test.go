package dlmmpro_test

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"reflect"
	"slices"
	"testing"

	bin "github.com/gagliardetto/binary"
	"github.com/gagliardetto/solana-go"
	"github.com/gagliardetto/solana-go/rpc"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// testPool returns a pool of two SPL Token mints, with its price at tick 0.
func testPool(spacing uint16) dlmmpro.Pool {
	return dlmmpro.Pool{Address: key(10), Data: dlmmproidl.Pool{
		TokenXMint:  key(11),
		TokenYMint:  key(12),
		ReserveX:    key(13),
		ReserveY:    key(14),
		TickSpacing: spacing,
		SqrtPrice:   bin.Uint128{Hi: 1},
	}}
}

// truncated encodes values and keeps the first size bytes of each, which is how
// an account without rewards holds its items.
func truncated[T any](t *testing.T, size int, values ...T) []byte {
	t.Helper()
	var data []byte
	for _, value := range values {
		data = append(data, encode(t, value)[:size]...)
	}
	return data
}

func poolData(t *testing.T, pool dlmmpro.Pool) []byte {
	t.Helper()
	data := encode(t, &pool.Data)
	for _, reward := range pool.Rewards {
		data = append(data, encode(t, reward)...)
	}
	return data
}

func setPool(t *testing.T, fake *fakeRPC, pool dlmmpro.Pool) {
	t.Helper()
	fake.set(pool.Address, dlmmproidl.ProgramID, poolData(t, pool))
}

func positionData(t *testing.T, position dlmmpro.Position) []byte {
	t.Helper()
	size := 128
	if position.Pool.Has(dlmmpro.PoolExtensionLiquidityMining) {
		size = 192
	}
	return append(encode(t, &position.Data), truncated(t, size, position.Ranges...)...)
}

func must[T any](t *testing.T) func(T, error) T {
	return func(value T, err error) T {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
}

// filteringRPC is a fakeRPC that applies the memory comparisons of a search.
type filteringRPC struct{ *fakeRPC }

func (r filteringRPC) GetProgramAccountsWithOpts(_ context.Context, program solana.PublicKey, opts *rpc.GetProgramAccountsOpts) (rpc.GetProgramAccountsResult, error) {
	var result rpc.GetProgramAccountsResult
next:
	for _, keyed := range r.programAccounts {
		data := keyed.Account.Data.GetBinary()
		for _, filter := range opts.Filters {
			offset := int(filter.Memcmp.Offset)
			if offset > len(data) || !bytes.HasPrefix(data[offset:], filter.Memcmp.Bytes) {
				continue next
			}
		}
		if keyed.Account.Owner == program {
			result = append(result, keyed)
		}
	}
	return result, nil
}

func keyed(address solana.PublicKey, data []byte) *rpc.KeyedAccount {
	return &rpc.KeyedAccount{Pubkey: address, Account: &rpc.Account{Owner: dlmmproidl.ProgramID, Data: rpc.DataBytesOrJSONFromBytes(data)}}
}

func TestFetchInBatches(t *testing.T) {
	fake := &fakeRPC{}
	addresses := make([]solana.PublicKey, 201)
	for i := range addresses {
		pool := testPool(1)
		pool.Address = solana.PublicKey{1, byte(i), byte(i >> 8)}
		pool.Data.Creator = pool.Address
		setPool(t, fake, pool)
		addresses[i] = pool.Address
	}
	pools := must[[]dlmmpro.Pool](t)(dlmmpro.NewClient(fake).FetchPools(t.Context(), addresses...))
	if !slices.Equal(fake.batches, []int{100, 100, 1}) {
		t.Errorf("batches = %v", fake.batches)
	}
	for i, pool := range pools {
		if pool.Address != addresses[i] || pool.Data.Creator != addresses[i] {
			t.Fatalf("pool %d is %s", i, pool.Address)
		}
	}
}

func TestSearches(t *testing.T) {
	pool, other := testPool(1), testPool(1)
	other.Address, other.Data.TokenXMint, other.Data.TokenYMint = key(15), key(12), key(11)
	position := func(pool solana.PublicKey) []byte {
		return encode(t, &dlmmproidl.PositionArray{Pool: pool})
	}
	order := func(pool solana.PublicKey) []byte {
		return encode(t, &dlmmproidl.LimitOrder{Pool: pool})
	}
	fake := &fakeRPC{programAccounts: rpc.GetProgramAccountsResult{
		keyed(pool.Address, poolData(t, pool)),
		keyed(other.Address, poolData(t, other)),
		keyed(key(20), position(pool.Address)),
		keyed(key(21), position(other.Address)),
		keyed(key(22), order(pool.Address)),
		keyed(key(23), order(other.Address)),
		keyed(key(24), encode(t, &dlmmproidl.StaticConfig{})),
		keyed(key(25), encode(t, &dlmmproidl.DynamicConfig{})),
	}}
	setPool(t, fake, pool)
	client, ctx := dlmmpro.NewClient(filteringRPC{fake}), t.Context()

	tests := []struct {
		name   string
		search func() (any, error)
		want   []solana.PublicKey
	}{
		{"all pools", func() (any, error) { return client.FetchAllPools(ctx) }, []solana.PublicKey{pool.Address, other.Address}},
		{"pools by token X", func() (any, error) { return client.FetchPoolsByTokenX(ctx, key(11)) }, []solana.PublicKey{pool.Address}},
		{"pools by token Y", func() (any, error) { return client.FetchPoolsByTokenY(ctx, key(11)) }, []solana.PublicKey{other.Address}},
		{"positions of a pool", func() (any, error) { return client.FetchPositionsByPool(ctx, pool.Address) }, []solana.PublicKey{key(20)}},
		{"limit orders of a pool", func() (any, error) { return client.FetchLimitOrdersByPool(ctx, pool.Address) }, []solana.PublicKey{key(22)}},
		{"static configs", func() (any, error) { return client.FetchAllStaticConfigs(ctx) }, []solana.PublicKey{key(24)}},
		{"dynamic configs", func() (any, error) { return client.FetchAllDynamicConfigs(ctx) }, []solana.PublicKey{key(25)}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			found := reflect.ValueOf(must[any](t)(test.search()))
			var got []solana.PublicKey
			for i := range found.Len() {
				got = append(got, found.Index(i).FieldByName("Address").Interface().(solana.PublicKey))
			}
			if !slices.Equal(got, test.want) {
				t.Errorf("found %v, want %v", got, test.want)
			}
		})
	}
}

// tokenAccount returns a token account of mint that holds amount.
func tokenAccount(mint solana.PublicKey, amount uint64) *rpc.TokenAccount {
	data := make([]byte, 165)
	copy(data, mint[:])
	binary.LittleEndian.PutUint64(data[64:], amount)
	data[108] = 1
	return &rpc.TokenAccount{Account: rpc.Account{Owner: solana.Token2022ProgramID, Data: rpc.DataBytesOrJSONFromBytes(data)}}
}

// An NFT is a token account that holds one token. Those of other programs, and
// of the other kind of account, are skipped.
func TestFetchByNFT(t *testing.T) {
	pool := testPool(1)
	fake := &fakeRPC{tokenAccounts: []*rpc.TokenAccount{
		tokenAccount(key(20), 1),
		tokenAccount(key(21), 0),
		tokenAccount(key(22), 2),
		tokenAccount(key(23), 1),
		tokenAccount(key(24), 1),
	}}
	setPool(t, fake, pool)
	// 21 and 22 have accounts that their balance hides. 24 has neither.
	for _, mint := range []byte{20, 21, 22} {
		address := must[solana.PublicKey](t)(dlmmpro.FindPositionAddress(key(mint)))
		fake.set(address, dlmmproidl.ProgramID, encode(t, &dlmmproidl.PositionArray{Pool: pool.Address, NftMint: key(mint)}))
	}
	order := must[solana.PublicKey](t)(dlmmpro.FindLimitOrderAddress(key(23)))
	fake.set(order, dlmmproidl.ProgramID, encode(t, &dlmmproidl.LimitOrder{Pool: pool.Address, NftMint: key(23)}))
	client, ctx := dlmmpro.NewClient(fake), t.Context()

	for name, fetch := range map[string]func(context.Context, solana.PublicKey) ([]dlmmpro.Position, error){
		"owner": client.FetchPositionsByOwner, "delegate": client.FetchPositionsByDelegate,
	} {
		positions := must[[]dlmmpro.Position](t)(fetch(ctx, key(30)))
		if len(positions) != 1 || positions[0].Data.NftMint != key(20) || positions[0].Pool.Address != pool.Address {
			t.Errorf("positions of the %s = %+v", name, positions)
		}
	}
	for name, fetch := range map[string]func(context.Context, solana.PublicKey) ([]dlmmpro.LimitOrder, error){
		"owner": client.FetchLimitOrdersByOwner, "delegate": client.FetchLimitOrdersByDelegate,
	} {
		orders := must[[]dlmmpro.LimitOrder](t)(fetch(ctx, key(30)))
		if len(orders) != 1 || orders[0].Address != order || orders[0].Pool.Address != pool.Address {
			t.Errorf("limit orders of the %s = %+v", name, orders)
		}
	}
}

func TestFetchPoolExtensions(t *testing.T) {
	activation := dlmmproidl.PoolActivationParameters{WhitelistedSwap: key(40), WhitelistedAddLiquidity: key(41), WhitelistedRemoveLiquidity: key(42)}
	// A time based activation holds three points of 40 bits.
	activation.Activations[1].ActivationMode = uint8(dlmmpro.ActivationModeTimeBased)
	activation.Activations[1].Data[0], activation.Activations[1].Data[5], activation.Activations[1].Data[10] = 1, 2, 3
	rewards := []dlmmpro.PoolReward{{Mint: key(43), TokenFlag: 1}, {Mint: key(44)}}
	want := &dlmmpro.PoolActivation{
		WhitelistedSwap: key(40), WhitelistedAddLiquidity: key(41), WhitelistedRemoveLiquidity: key(42),
		Activations: [2]dlmmpro.Activation{{}, {Mode: dlmmpro.ActivationModeTimeBased, SwapPoint: 1, AddLiquidityPoint: 2, RemoveLiquidityPoint: 3}},
	}
	for _, extensions := range []dlmmpro.PoolExtension{
		0, dlmmpro.PoolExtensionLiquidityMining, dlmmpro.PoolExtensionActivationAccess,
		dlmmpro.PoolExtensionLiquidityMining | dlmmpro.PoolExtensionActivationAccess,
	} {
		pool := testPool(1)
		pool.Data.Extensions = uint8(extensions)
		if pool.Has(dlmmpro.PoolExtensionLiquidityMining) {
			pool.Rewards = rewards
		}
		data := poolData(t, pool)
		if pool.Has(dlmmpro.PoolExtensionActivationAccess) {
			pool.Activation = want
			data = append(data, encode(t, activation)...)
		}
		fake := &fakeRPC{}
		fake.set(pool.Address, dlmmproidl.ProgramID, data)
		got := must[dlmmpro.Pool](t)(dlmmpro.NewClient(fake).FetchPool(t.Context(), pool.Address))
		if !reflect.DeepEqual(got.Rewards, pool.Rewards) || !reflect.DeepEqual(got.Activation, pool.Activation) {
			t.Errorf("extensions %d: rewards %v, activation %+v", extensions, got.Rewards, got.Activation)
		}
	}
}

// The items of positions and tick arrays are shorter in a pool without rewards.
func TestFetchItems(t *testing.T) {
	for _, extensions := range []dlmmpro.PoolExtension{0, dlmmpro.PoolExtensionLiquidityMining} {
		pool := testPool(10)
		pool.Data.Extensions = uint8(extensions)
		rewarded := extensions != 0
		if rewarded {
			pool.Rewards = make([]dlmmpro.PoolReward, dlmmpro.NumRewards)
		}
		position := dlmmpro.Position{Address: key(20), Pool: pool, Data: dlmmproidl.PositionArray{Pool: pool.Address}}
		position.Ranges = []dlmmpro.PositionRange{
			{TickRange: dlmmpro.TickRange{LowerID: -10, UpperID: 10}, PendingFeeX: 5},
			{TickRange: dlmmpro.TickRange{LowerID: 20, UpperID: 30}, PendingFeeY: 6},
		}
		ticks := []dlmmpro.Tick{{ID: -10, OrderAge: 7}, {ID: 20, FulfilledOrderAmountY: 8}}
		tickSize := 160
		if rewarded {
			tickSize = 192
			position.Ranges[1].Rewards[1].PendingAmount = 9
			ticks[1].RewardGrowthOutside[1] = bin.Uint128{Lo: 9}
		}
		array := must[solana.PublicKey](t)(dlmmpro.FindTickArrayAddress(pool.Address, -3))
		fake := &fakeRPC{}
		setPool(t, fake, pool)
		fake.set(position.Address, dlmmproidl.ProgramID, positionData(t, position))
		fake.set(array, dlmmproidl.ProgramID, append(encode(t, &dlmmproidl.TickArray{Pool: pool.Address, TickIndex: -3}), truncated(t, tickSize, ticks...)...))
		client := dlmmpro.NewClient(fake)

		got := must[dlmmpro.Position](t)(client.FetchPosition(t.Context(), position.Address))
		if !reflect.DeepEqual(got.Ranges, position.Ranges) {
			t.Errorf("rewards %t: ranges %+v", rewarded, got.Ranges)
		}
		arrays := must[[]dlmmpro.TickArray](t)(client.FetchTickArrays(t.Context(), pool, -3))
		if !reflect.DeepEqual(arrays[0].Ticks, ticks) {
			t.Errorf("rewards %t: ticks %+v", rewarded, arrays[0].Ticks)
		}
	}
}

func TestRefusedAccounts(t *testing.T) {
	pool := testPool(1)
	find := must[solana.PublicKey](t)
	badge := append([]byte{116, 219, 204, 229, 249, 116, 255, 150}, encode(t, dlmmproidl.TokenBadge{})...)
	mint := key(40)
	tests := []struct {
		name    string
		address solana.PublicKey
		owner   solana.PublicKey
		data    []byte
		// items says that the account ends in items, so a cut one is refused.
		items bool
		fetch func(context.Context, *dlmmpro.Client) error
	}{
		{"pool", pool.Address, dlmmproidl.ProgramID, poolData(t, pool), false,
			func(ctx context.Context, c *dlmmpro.Client) error {
				_, err := c.FetchPool(ctx, pool.Address)
				return err
			}},
		{"static config", key(20), dlmmproidl.ProgramID, encode(t, &dlmmproidl.StaticConfig{}), false,
			func(ctx context.Context, c *dlmmpro.Client) error {
				_, err := c.FetchStaticConfig(ctx, key(20))
				return err
			}},
		{"dynamic config", key(20), dlmmproidl.ProgramID, encode(t, &dlmmproidl.DynamicConfig{}), false,
			func(ctx context.Context, c *dlmmpro.Client) error {
				_, err := c.FetchDynamicConfig(ctx, key(20))
				return err
			}},
		{"position", key(20), dlmmproidl.ProgramID, encode(t, &dlmmproidl.PositionArray{Pool: pool.Address}), true,
			func(ctx context.Context, c *dlmmpro.Client) error {
				_, err := c.FetchPosition(ctx, key(20))
				return err
			}},
		{"limit order", key(20), dlmmproidl.ProgramID, encode(t, &dlmmproidl.LimitOrder{Pool: pool.Address}), true,
			func(ctx context.Context, c *dlmmpro.Client) error {
				_, err := c.FetchLimitOrder(ctx, key(20))
				return err
			}},
		{"tick array", find(dlmmpro.FindTickArrayAddress(pool.Address, 1)), dlmmproidl.ProgramID, encode(t, &dlmmproidl.TickArray{}), true,
			func(ctx context.Context, c *dlmmpro.Client) error {
				_, err := c.FetchTickArrays(ctx, pool, 1)
				return err
			}},
		{"bitmap extension", find(dlmmpro.FindBitmapExtensionAddress(pool.Address)), dlmmproidl.ProgramID, encode(t, &dlmmproidl.TickArrayBitmapExtension{}), false,
			func(ctx context.Context, c *dlmmpro.Client) error {
				_, err := c.FetchBitmapExtension(ctx, pool.Address)
				return err
			}},
		{"oracle", find(dlmmpro.FindOracleAddress(pool.Address)), dlmmproidl.ProgramID, encode(t, &dlmmproidl.Oracle{}), true,
			func(ctx context.Context, c *dlmmpro.Client) error {
				_, err := c.FetchOracle(ctx, pool.Address)
				return err
			}},
		{"token badge", find(dlmmpro.FindTokenBadgeAddress(mint)), dlmmpro.AccessRegistryProgramID, badge, false,
			func(ctx context.Context, c *dlmmpro.Client) error { _, err := c.FetchTokenBadge(ctx, mint); return err }},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			fetch := func(owner solana.PublicKey, data []byte) error {
				fake := &fakeRPC{}
				setPool(t, fake, pool)
				if data == nil {
					delete(fake.accounts, test.address)
				} else {
					fake.set(test.address, owner, data)
				}
				return test.fetch(t.Context(), dlmmpro.NewClient(fake))
			}
			if err := fetch(test.owner, test.data); err != nil {
				t.Fatalf("the account itself: %v", err)
			}
			if err := fetch(test.owner, nil); !errors.Is(err, dlmmpro.ErrAccountNotFound) {
				t.Errorf("missing: error %v", err)
			}
			wrong := slices.Clone(test.data)
			wrong[0]++
			bad := map[string]error{
				"of another program": fetch(solana.SystemProgramID, test.data),
				"of another type":    fetch(test.owner, wrong),
				"too short":          fetch(test.owner, test.data[:len(test.data)-1]),
			}
			if test.items {
				bad["with a cut item"] = fetch(test.owner, append(slices.Clone(test.data), 0))
			}
			for name, err := range bad {
				if err == nil {
					t.Errorf("an account %s was accepted", name)
				}
			}
		})
	}
}

// The bytes at the place of a pool's address are no address in an account of
// another program.
func TestFetchPositionOfAnotherProgram(t *testing.T) {
	fake := &fakeRPC{}
	fake.set(key(20), solana.SystemProgramID, make([]byte, 200))
	_, err := dlmmpro.NewClient(fake).FetchPosition(t.Context(), key(20))
	if err == nil || errors.Is(err, dlmmpro.ErrAccountNotFound) {
		t.Errorf("error %v", err)
	}
}

type emptyRPC struct{ *fakeRPC }

func (emptyRPC) GetMultipleAccountsWithOpts(context.Context, []solana.PublicKey, *rpc.GetMultipleAccountsOpts) (*rpc.GetMultipleAccountsResult, error) {
	return &rpc.GetMultipleAccountsResult{}, nil
}

func TestFetchWithoutResult(t *testing.T) {
	if _, err := dlmmpro.NewClient(emptyRPC{&fakeRPC{}}).FetchPool(t.Context(), key(1)); err == nil {
		t.Error("a reply without the account was accepted")
	}
}

// The pool authority holds the circuit breaker, and has no data until it is set
// up.
func TestFetchCircuitBreaker(t *testing.T) {
	fake := &fakeRPC{}
	client := dlmmpro.NewClient(fake)
	breaker := must[dlmmproidl.CircuitBreaker](t)(client.FetchCircuitBreaker(t.Context()))
	if breaker.DisabledActions != 0 {
		t.Errorf("disabled actions = %d before it is set up", breaker.DisabledActions)
	}
	fake.set(dlmmpro.PoolAuthority, dlmmproidl.ProgramID, encode(t, &dlmmproidl.CircuitBreaker{DisabledActions: 5}))
	breaker = must[dlmmproidl.CircuitBreaker](t)(client.FetchCircuitBreaker(t.Context()))
	if breaker.DisabledActions != 5 {
		t.Errorf("disabled actions = %d, want 5", breaker.DisabledActions)
	}
}
