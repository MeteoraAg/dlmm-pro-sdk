package dlmmpro

import (
	"bytes"
	"encoding/binary"

	"github.com/gagliardetto/solana-go"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// PoolAuthority owns the reserves of every pool.
var PoolAuthority = mustFindAddress([]byte("pool_auth"))

var eventAuthority = mustFindAddress([]byte("__event_authority"))

// FindPoolAddress returns the address of the pool that config creates for two
// mints, in either order.
func FindPoolAddress(config, mintA, mintB solana.PublicKey) (solana.PublicKey, error) {
	high, low := orderMints(mintA, mintB)
	return findAddress(dlmmproidl.ProgramID, []byte("pool"), config[:], high[:], low[:])
}

// FindLaunchPoolAddress returns the address of the launch pool for two mints, in
// either order.
func FindLaunchPoolAddress(mintA, mintB solana.PublicKey) (solana.PublicKey, error) {
	high, low := orderMints(mintA, mintB)
	return findAddress(dlmmproidl.ProgramID, []byte("l_pool"), high[:], low[:])
}

// FindStaticConfigAddress returns the address of a static config.
func FindStaticConfigAddress(index uint64) (solana.PublicKey, error) {
	return findAddress(dlmmproidl.ProgramID, []byte("s_config"), binary.LittleEndian.AppendUint64(nil, index))
}

// FindDynamicConfigAddress returns the address of a dynamic config.
func FindDynamicConfigAddress(poolCreatorAuthority solana.PublicKey, index uint64) (solana.PublicKey, error) {
	return findAddress(dlmmproidl.ProgramID, []byte("d_config"), poolCreatorAuthority[:], binary.LittleEndian.AppendUint64(nil, index))
}

// FindReserveAddress returns the address of a pool's reserve of one of its
// mints.
func FindReserveAddress(pool, mint solana.PublicKey) (solana.PublicKey, error) {
	return findAddress(dlmmproidl.ProgramID, []byte("reserve"), mint[:], pool[:])
}

// FindOracleAddress returns the address of a pool's oracle.
func FindOracleAddress(pool solana.PublicKey) (solana.PublicKey, error) {
	return findAddress(dlmmproidl.ProgramID, []byte("oracle"), pool[:])
}

// FindBitmapExtensionAddress returns the address of the bitmap of a pool's outer
// tick arrays.
func FindBitmapExtensionAddress(pool solana.PublicKey) (solana.PublicKey, error) {
	return findAddress(dlmmproidl.ProgramID, []byte("bitmap"), pool[:])
}

// FindTickArrayAddress returns the address of a pool's tick array. See
// [TickArrayIndex].
func FindTickArrayAddress(pool solana.PublicKey, index int32) (solana.PublicKey, error) {
	return findAddress(dlmmproidl.ProgramID, []byte("tick_array"), pool[:], binary.LittleEndian.AppendUint32(nil, uint32(index)))
}

// FindRewardVaultAddress returns the address of the vault of a pool's reward.
func FindRewardVaultAddress(pool solana.PublicKey, rewardIndex uint8) (solana.PublicKey, error) {
	return findAddress(dlmmproidl.ProgramID, []byte("reward"), pool[:], []byte{rewardIndex})
}

// FindPositionAddress returns the address of the position of an NFT.
func FindPositionAddress(nftMint solana.PublicKey) (solana.PublicKey, error) {
	return findAddress(dlmmproidl.ProgramID, []byte("position"), nftMint[:])
}

// FindLimitOrderAddress returns the address of the limit order of an NFT.
func FindLimitOrderAddress(nftMint solana.PublicKey) (solana.PublicKey, error) {
	return findAddress(dlmmproidl.ProgramID, []byte("limit_order"), nftMint[:])
}

// FindNFTAccount returns the token account in which owner holds the NFT of a
// position or a limit order, unless it was moved to another one.
func FindNFTAccount(owner, nftMint solana.PublicKey) (solana.PublicKey, error) {
	address, _, err := solana.FindAssociatedTokenAddressWithProgram(owner, nftMint, solana.Token2022ProgramID)
	return address, err
}

// FindTokenBadgeAddress returns the address of a mint's badge.
func FindTokenBadgeAddress(mint solana.PublicKey) (solana.PublicKey, error) {
	return findAddress(AccessRegistryProgramID, []byte("token_badge"), mint[:])
}

func findTickArrays(pool solana.PublicKey, indexes []int32) ([]solana.PublicKey, error) {
	addresses := make([]solana.PublicKey, len(indexes))
	for i, index := range indexes {
		address, err := FindTickArrayAddress(pool, index)
		if err != nil {
			return nil, err
		}
		addresses[i] = address
	}
	return addresses, nil
}

func findAddress(program solana.PublicKey, seeds ...[]byte) (solana.PublicKey, error) {
	address, _, err := solana.FindProgramAddress(seeds, program)
	return address, err
}

func mustFindAddress(seed []byte) solana.PublicKey {
	address, err := findAddress(dlmmproidl.ProgramID, seed)
	if err != nil {
		panic(err)
	}
	return address
}

func orderMints(a, b solana.PublicKey) (high, low solana.PublicKey) {
	if bytes.Compare(a[:], b[:]) > 0 {
		return a, b
	}
	return b, a
}
