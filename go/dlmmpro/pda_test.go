package dlmmpro_test

import (
	"testing"

	"github.com/gagliardetto/solana-go"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
)

type pdaVectors struct {
	PDAs struct {
		PoolAuthority, StaticConfig, DynamicConfig   string
		Reserve, Oracle, BitmapExtension             string
		Position, LimitOrder, NFTAccount, TokenBadge string
		Pool, LaunchPool, RewardVaults               []string
		TickArrays                                   []struct {
			Index   int32
			Address string
		}
	}
}

func TestPDAs(t *testing.T) {
	want := readVectors[pdaVectors](t, "accounts.json").PDAs
	a, b, pool, mint, owner := key(1), key(2), key(3), key(4), key(5)
	check := func(name, want string, got solana.PublicKey, err error) {
		t.Helper()
		if err != nil || got.String() != want {
			t.Errorf("%s = %s, %v, want %s", name, got, err, want)
		}
	}
	find := func(name, want string) func(solana.PublicKey, error) {
		return func(got solana.PublicKey, err error) {
			t.Helper()
			check(name, want, got, err)
		}
	}
	check("pool authority", want.PoolAuthority, dlmmpro.PoolAuthority, nil)
	for i, mints := range [][2]solana.PublicKey{{a, b}, {b, a}} {
		find("pool", want.Pool[i])(dlmmpro.FindPoolAddress(pool, mints[0], mints[1]))
		find("launch pool", want.LaunchPool[i])(dlmmpro.FindLaunchPoolAddress(mints[0], mints[1]))
	}
	find("static config", want.StaticConfig)(dlmmpro.FindStaticConfigAddress(0x0102030405060708))
	find("dynamic config", want.DynamicConfig)(dlmmpro.FindDynamicConfigAddress(owner, 0x0102030405060708))
	find("reserve", want.Reserve)(dlmmpro.FindReserveAddress(pool, mint))
	find("oracle", want.Oracle)(dlmmpro.FindOracleAddress(pool))
	find("bitmap extension", want.BitmapExtension)(dlmmpro.FindBitmapExtensionAddress(pool))
	for _, array := range want.TickArrays {
		find("tick array", array.Address)(dlmmpro.FindTickArrayAddress(pool, array.Index))
	}
	for i, vault := range want.RewardVaults {
		find("reward vault", vault)(dlmmpro.FindRewardVaultAddress(pool, uint8(i)))
	}
	find("position", want.Position)(dlmmpro.FindPositionAddress(mint))
	find("limit order", want.LimitOrder)(dlmmpro.FindLimitOrderAddress(mint))
	find("NFT account", want.NFTAccount)(dlmmpro.FindNFTAccount(owner, mint))
	find("token badge", want.TokenBadge)(dlmmpro.FindTokenBadgeAddress(mint))
}
