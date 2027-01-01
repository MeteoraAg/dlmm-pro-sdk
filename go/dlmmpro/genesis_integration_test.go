//go:build integration

package dlmmpro_test

import (
	"encoding/binary"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	bin "github.com/gagliardetto/binary"
	"github.com/gagliardetto/solana-go"
	token2022 "github.com/gagliardetto/solana-go/programs/token-2022"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// hookProgram accepts every instruction, so it can stand in for a transfer hook.
// The token program still looks up the extra accounts and fails without them.
var hookProgram = solana.ComputeBudget

// badgedMints have a token badge, which only Meteora can create, and a list of
// extra accounts for hookProgram.
var (
	badgedMints     = newKeys(200)
	usedBadgedMints atomic.Int32
)

// Configs are also up to Meteora. configAuthority signs for the pools of the
// ones that are not public.
var (
	configAuthority = solana.NewWallet().PrivateKey
	publicConfig    = staticConfig(1, solana.PublicKey{}, 0)
	rewardConfig    = staticConfig(2, configAuthority.PublicKey(), dlmmpro.PoolExtensionLiquidityMining)
	partnerConfig   = dynamicConfig(3, 2_000)
)

// endedRewardPool never had liquidity, and its reward ended a day ago.
// rewardAuthority can set the next one.
var (
	endedRewardPool = solana.NewWallet().PublicKey()
	rewardAuthority = solana.NewWallet().PrivateKey
)

func newKeys(count int) []solana.PrivateKey {
	keys := make([]solana.PrivateKey, count)
	for i := range keys {
		keys[i] = solana.NewWallet().PrivateKey
	}
	return keys
}

// badgedMint returns a mint with a badge that no other test uses.
func badgedMint(t *testing.T) solana.PrivateKey {
	t.Helper()
	next := int(usedBadgedMints.Add(1)) - 1
	if next >= len(badgedMints) {
		t.Fatal("no mint with a badge is left")
	}
	return badgedMints[next]
}

func staticConfig(index uint64, authority solana.PublicKey, extensions dlmmpro.PoolExtension) dlmmpro.StaticConfig {
	address, err := dlmmpro.FindStaticConfigAddress(index)
	if err != nil {
		panic(err)
	}
	baseFee, err := dlmmpro.FixedBaseFee(25)
	if err != nil {
		panic(err)
	}
	fee, err := baseFee.Parameters()
	if err != nil {
		panic(err)
	}
	return dlmmpro.StaticConfig{Address: address, Data: dlmmproidl.StaticConfig{
		Index:                index,
		PoolCreatorAuthority: authority,
		ActivationType:       uint8(dlmmpro.ActivationTypeTimestamp),
		Extensions:           uint8(extensions),
		TickSpacing:          10,
		FeeConfig:            dlmmproidl.FeeConfig{BaseFee: dlmmproidl.BaseFeeConfig(fee)},
	}}
}

func dynamicConfig(index uint64, partnerFeeBps uint16) dlmmpro.DynamicConfig {
	address, err := dlmmpro.FindDynamicConfigAddress(configAuthority.PublicKey(), index)
	if err != nil {
		panic(err)
	}
	return dlmmpro.DynamicConfig{Address: address, Data: dlmmproidl.DynamicConfig{
		Index:                index,
		PoolCreatorAuthority: configAuthority.PublicKey(),
		PartnerFeeBps:        partnerFeeBps,
	}}
}

// genesisAccounts returns the accounts that the tests cannot create themselves.
func genesisAccounts() []genesisAccount {
	accounts := append(endedReward(),
		genesisAccount{publicConfig.Address, dlmmproidl.ProgramID, encodeAccount(&publicConfig.Data)},
		genesisAccount{rewardConfig.Address, dlmmproidl.ProgramID, encodeAccount(&rewardConfig.Data)},
		genesisAccount{partnerConfig.Address, dlmmproidl.ProgramID, encodeAccount(&partnerConfig.Data)},
		genesisAccount{dlmmpro.PoolAuthority, dlmmproidl.ProgramID, encodeAccount(&dlmmproidl.CircuitBreaker{})},
	)
	for _, mint := range badgedMints {
		address := mint.PublicKey()
		badge, err := dlmmpro.FindTokenBadgeAddress(address)
		if err != nil {
			panic(err)
		}
		list, _, err := solana.FindProgramAddress([][]byte{[]byte("extra-account-metas"), address[:]}, hookProgram)
		if err != nil {
			panic(err)
		}
		accounts = append(accounts,
			genesisAccount{badge, dlmmpro.AccessRegistryProgramID, slices.Concat(
				bin.SighashAccount("TokenBadge"), encodeAccount(&dlmmproidl.TokenBadge{TokenMint: address}))},
			genesisAccount{list, hookProgram, transferParties()})
	}
	return accounts
}

func endedReward() []genesisAccount {
	now := uint64(time.Now().Unix())
	vault, err := dlmmpro.FindRewardVaultAddress(endedRewardPool, dlmmpro.CreatorRewardIndex)
	if err != nil {
		panic(err)
	}
	config := publicConfig.Data
	reward := dlmmpro.PoolReward{
		Mint:              solana.NewWallet().PublicKey(),
		Vault:             vault,
		Authority:         rewardAuthority.PublicKey(),
		EmissionPerSecond: bin.Uint128{Hi: 1_000},
		OpenTime:          now - 3*day,
		EndTime:           now - day,
		LastUpdateTime:    now - 3*day,
	}
	const supply = 2 * day * 1_000
	return []genesisAccount{
		{endedRewardPool, dlmmproidl.ProgramID, slices.Concat(
			encodeAccount(&dlmmproidl.Pool{
				FeeConfig:      config.FeeConfig,
				TickSpacing:    config.TickSpacing,
				ActivationType: config.ActivationType,
				Extensions:     uint8(dlmmpro.PoolExtensionLiquidityMining),
				InitSqrtPrice:  bin.Uint128{Hi: 1},
				SqrtPrice:      bin.Uint128{Hi: 1},
			}),
			encodeAccount([dlmmpro.NumRewards]dlmmpro.PoolReward{reward}))},
		{reward.Mint, solana.TokenProgramID, encodeToken(token2022.Mint{Supply: supply, Decimals: mintDecimals, IsInitialized: true})},
		{vault, solana.TokenProgramID, encodeToken(token2022.Account{
			Mint: reward.Mint, Owner: dlmmpro.PoolAuthority, Amount: supply, State: token2022.AccountStateInitialized,
		})},
	}
}

// transferParties is a list with one extra account, whose address depends on the
// source, the destination and the authority of the transfer.
func transferParties() []byte {
	const (
		execute, metaSize = "\x69\x25\x65\xc5\x4b\xfb\x66\x1a", 35
		hookPDA, keySeed  = 1, 3
	)
	data := binary.LittleEndian.AppendUint32([]byte(execute), 4+metaSize)
	data = binary.LittleEndian.AppendUint32(data, 1)
	meta := [metaSize]byte{hookPDA, keySeed, 0, keySeed, 2, keySeed, 3}
	return append(data, meta[:]...)
}

func encodeAccount(account any) []byte {
	data, err := bin.MarshalBorsh(account)
	if err != nil {
		panic(err)
	}
	return data
}

func encodeToken(account any) []byte {
	data, err := bin.MarshalBin(account)
	if err != nil {
		panic(err)
	}
	return data
}
