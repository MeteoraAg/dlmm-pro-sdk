package dlmmpro_test

import (
	"encoding/binary"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/gagliardetto/solana-go"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// extraMeta is an entry of a transfer hook's ExtraAccountMetaList.
type extraMeta struct {
	kind     byte
	config   []byte
	signer   byte
	writable byte
}

func encodeExtraMetas(metas []extraMeta) []byte {
	data := make([]byte, 12, 16+35*len(metas))
	data = binary.LittleEndian.AppendUint32(data, uint32(len(metas)))
	for _, meta := range metas {
		var config [32]byte
		copy(config[:], meta.config)
		data = append(data, meta.kind)
		data = append(data, config[:]...)
		data = append(data, meta.signer, meta.writable)
	}
	return data
}

// hookMint returns a Token-2022 mint with a transfer hook. A zero hook is one
// that was taken off.
func hookMint(hook solana.PublicKey) []byte {
	const (
		accountTypeOffset           = 165
		transferHookExtension, size = 14, 64
	)
	data := append(splMint(), make([]byte, accountTypeOffset-82)...)
	data = append(data, 1) // a mint
	data = binary.LittleEndian.AppendUint16(data, transferHookExtension)
	data = binary.LittleEndian.AppendUint16(data, size)
	data = append(data, make([]byte, 32)...)
	return append(data, hook[:]...)
}

// The seeds of an entry's address.
func literalSeed(s string) []byte                 { return append([]byte{1, byte(len(s))}, s...) }
func dataSeed(offset, length byte) []byte         { return []byte{2, offset, length} }
func keySeed(index byte) []byte                   { return []byte{3, index} }
func accountSeed(index, offset, size byte) []byte { return []byte{4, index, offset, size} }

func pda(t *testing.T, program solana.PublicKey, seeds ...[]byte) solana.PublicKey {
	t.Helper()
	address, _, err := solana.FindProgramAddress(seeds, program)
	if err != nil {
		t.Fatal(err)
	}
	return address
}

// hookPool returns a pool whose token X, key 11, is of Token-2022.
func hookPool() dlmmpro.Pool {
	pool := testPool(1)
	pool.Data.TokenXFlag = 1
	return pool
}

// hookSwapAccounts returns what a swap by key 52 passes on to the hook of token
// X. Selling sends token X, and buying receives it.
func hookSwapAccounts(t *testing.T, fake *fakeRPC, sell bool) ([]*solana.AccountMeta, error) {
	t.Helper()
	instructions, err := dlmmpro.NewClient(fake).Swap(t.Context(), dlmmpro.SwapParams{
		State: swapState(hookPool(), sell), User: key(52), AmountIn: 1,
	})
	if err != nil {
		return nil, err
	}
	_, accounts := programCall[*dlmmproidl.Swap](t, instructions)
	return accounts[17:], nil
}

func TestTransferHookAccounts(t *testing.T) {
	const hookPDA, addressInData, externalPDA = 1, 2, 128
	hook, mint, owner := key(50), key(11), key(52)
	other, otherProgram := key(53), key(54)
	list := pda(t, hook, []byte("extra-account-metas"), mint[:])
	wallet := userAccount(t, owner, mint, solana.Token2022ProgramID)
	execute := []byte{105, 37, 101, 197, 75, 251, 102, 26}

	// The accounts before the extra ones: 0 source, 1 mint, 2 destination, 3
	// authority, 4 the list.
	tests := []struct {
		name string
		sell bool
		// exists says that the user has its account of the token.
		exists bool
		metas  []extraMeta
		want   []*solana.AccountMeta
	}{
		{"no entries", false, false, nil, nil},
		{"literal addresses", false, false,
			[]extraMeta{{config: other[:], writable: 1}, {config: otherProgram[:], signer: 1}},
			[]*solana.AccountMeta{solana.Meta(other).WRITE(), solana.Meta(otherProgram).SIGNER()}},
		{"PDA of the hook", false, false,
			[]extraMeta{{kind: hookPDA, config: slices.Concat(literalSeed("counter"), keySeed(1)), writable: 1}},
			[]*solana.AccountMeta{solana.Meta(pda(t, hook, []byte("counter"), mint[:])).WRITE()}},
		{"PDA from the instruction", false, false,
			[]extraMeta{{kind: hookPDA, config: dataSeed(0, 8)}},
			[]*solana.AccountMeta{solana.Meta(pda(t, hook, execute))}},
		{"PDA of another program, from an entry before it", false, false,
			[]extraMeta{{config: otherProgram[:]}, {kind: externalPDA + 5, config: keySeed(5)}},
			[]*solana.AccountMeta{solana.Meta(otherProgram), solana.Meta(pda(t, otherProgram, otherProgram[:]))}},
		{"owner of the source", true, true,
			[]extraMeta{{kind: hookPDA, config: accountSeed(0, 32, 32)}},
			[]*solana.AccountMeta{solana.Meta(pda(t, hook, owner[:]))}},
		{"owner of a source that does not exist", true, false,
			[]extraMeta{{kind: hookPDA, config: accountSeed(0, 32, 32)}},
			[]*solana.AccountMeta{solana.Meta(pda(t, hook, owner[:]))}},
		// The swap creates the account that receives the tokens.
		{"owner of a destination that does not exist", false, false,
			[]extraMeta{{kind: hookPDA, config: accountSeed(2, 32, 32)}},
			[]*solana.AccountMeta{solana.Meta(pda(t, hook, owner[:]))}},
		{"owner of a reserve that does not exist", true, false,
			[]extraMeta{{kind: hookPDA, config: accountSeed(2, 32, 32)}},
			[]*solana.AccountMeta{solana.Meta(pda(t, hook, dlmmpro.PoolAuthority[:]))}},
		{"address in an account", true, true,
			[]extraMeta{{kind: addressInData, config: []byte{2, 0, 32}}},
			[]*solana.AccountMeta{solana.Meta(owner)}},
		// An account keeps the rights that it has in the transfer.
		{"mint as writable and signer", false, false,
			[]extraMeta{{config: mint[:], signer: 1, writable: 1}},
			[]*solana.AccountMeta{solana.Meta(mint)}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			fake := &fakeRPC{}
			fake.set(mint, solana.Token2022ProgramID, hookMint(hook))
			fake.set(list, hook, encodeExtraMetas(test.metas))
			if test.exists {
				fake.set(wallet, solana.Token2022ProgramID, slices.Concat(mint[:], owner[:], make([]byte, 101)))
			}
			got, err := hookSwapAccounts(t, fake, test.sell)
			if err != nil {
				t.Fatal(err)
			}
			want := append(test.want, solana.Meta(hook), solana.Meta(list))
			if !slices.EqualFunc(got, want, func(a, b *solana.AccountMeta) bool { return *a == *b }) {
				t.Errorf("accounts = %v, want %v", got, want)
			}
		})
	}
}

// A mint without a hook program adds nothing, and a hook without a list only
// itself.
func TestTransferHookWithoutList(t *testing.T) {
	for _, test := range []struct {
		hook solana.PublicKey
		want []solana.PublicKey
	}{
		{solana.PublicKey{}, nil},
		{key(50), []solana.PublicKey{key(50)}},
	} {
		fake := &fakeRPC{}
		fake.set(key(11), solana.Token2022ProgramID, hookMint(test.hook))
		accounts, err := hookSwapAccounts(t, fake, false)
		if err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(addresses(accounts), test.want) {
			t.Errorf("hook %s: accounts = %v", test.hook, addresses(accounts))
		}
	}
}

// Each transfer of an instruction has its own slice, before the tick arrays.
func TestTransferHookSlices(t *testing.T) {
	pool := hookPool()
	pool.Data.TokenYFlag = 1
	fake := &fakeRPC{}
	fake.set(pool.Data.TokenXMint, solana.Token2022ProgramID, hookMint(key(50)))
	fake.set(pool.Data.TokenYMint, solana.Token2022ProgramID, hookMint(key(55)))
	instructions := must[[]solana.Instruction](t)(dlmmpro.NewClient(fake).Swap(t.Context(), dlmmpro.SwapParams{
		State: swapState(pool, false, key(90)), User: key(52), AmountIn: 1, ReferralTokenAccount: key(56),
	}))
	swap, accounts := programCall[*dlmmproidl.Swap](t, instructions)
	want := []dlmmproidl.RemainingAccountsSlice{
		{AccountsType: dlmmproidl.AccountsType_TransferHookX, Length: 1},
		{AccountsType: dlmmproidl.AccountsType_TransferHookY, Length: 1},
		// The fee of a swap of Y for X is in X.
		{AccountsType: dlmmproidl.AccountsType_TransferHookReferral, Length: 1},
	}
	if !slices.Equal(swap.RemainingAccountsInfo.Slices, want) {
		t.Errorf("slices = %+v", swap.RemainingAccountsInfo.Slices)
	}
	if got := addresses(accounts[17:]); !slices.Equal(got, []solana.PublicKey{key(50), key(55), key(50), key(90)}) {
		t.Errorf("accounts = %v", got)
	}
}

func TestTransferHookRefused(t *testing.T) {
	const hookPDA, addressInData = 1, 2
	hook, mint := key(50), key(11)
	entry := func(meta extraMeta) []byte { return encodeExtraMetas([]extraMeta{meta}) }
	for _, test := range []struct {
		name string
		list []byte
		want string
	}{
		{"seed from the amount", entry(extraMeta{kind: hookPDA, config: dataSeed(8, 8)}), "depends on the transferred amount"},
		{"address from the instruction", entry(extraMeta{kind: addressInData, config: []byte{1, 8}}), "depends on the transferred amount"},
		{"address from a later entry", entry(extraMeta{kind: hookPDA, config: keySeed(5)}), "no account 5 before it"},
		{"unknown seed", entry(extraMeta{kind: hookPDA, config: []byte{9}}), "unknown kind of seed 9"},
		{"unknown source", entry(extraMeta{kind: addressInData, config: []byte{3}}), "unknown address source 3"},
		{"unknown entry", entry(extraMeta{kind: 3}), "unknown kind of account 3"},
		{"short list", entry(extraMeta{})[:40], "too short"},
		{"past the end of an account", entry(extraMeta{kind: hookPDA, config: accountSeed(1, 250, 32)}), "too short"},
		// Only the token accounts of the user are made up when they are missing.
		{"data of an account that is not there", encodeExtraMetas([]extraMeta{{config: key(57).Bytes()}, {kind: hookPDA, config: accountSeed(5, 0, 32)}}), dlmmpro.ErrAccountNotFound.Error()},
	} {
		t.Run(test.name, func(t *testing.T) {
			fake := &fakeRPC{}
			fake.set(mint, solana.Token2022ProgramID, hookMint(hook))
			fake.set(pda(t, hook, []byte("extra-account-metas"), mint[:]), hook, test.list)
			_, err := hookSwapAccounts(t, fake, false)
			if err == nil || !strings.Contains(err.Error(), test.want) {
				t.Errorf("error = %v, want one with %q", err, test.want)
			}
			if err != nil && test.want == dlmmpro.ErrAccountNotFound.Error() && !errors.Is(err, dlmmpro.ErrAccountNotFound) {
				t.Errorf("error %v does not wrap the sentinel", err)
			}
		})
	}
}
