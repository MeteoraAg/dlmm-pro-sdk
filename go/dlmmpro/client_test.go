package dlmmpro_test

import (
	"context"
	"testing"

	bin "github.com/gagliardetto/binary"
	"github.com/gagliardetto/solana-go"
	"github.com/gagliardetto/solana-go/rpc"
)

// fakeRPC serves accounts from memory and records what it was asked.
type fakeRPC struct {
	accounts        map[solana.PublicKey]*rpc.Account
	programAccounts rpc.GetProgramAccountsResult
	tokenAccounts   []*rpc.TokenAccount
	batches         []int
	commitments     []rpc.CommitmentType
}

func (f *fakeRPC) GetMultipleAccountsWithOpts(_ context.Context, addresses []solana.PublicKey, opts *rpc.GetMultipleAccountsOpts) (*rpc.GetMultipleAccountsResult, error) {
	f.batches = append(f.batches, len(addresses))
	f.commitments = append(f.commitments, opts.Commitment)
	result := &rpc.GetMultipleAccountsResult{}
	for _, address := range addresses {
		result.Value = append(result.Value, f.accounts[address])
	}
	return result, nil
}

func (f *fakeRPC) GetProgramAccountsWithOpts(_ context.Context, _ solana.PublicKey, opts *rpc.GetProgramAccountsOpts) (rpc.GetProgramAccountsResult, error) {
	f.commitments = append(f.commitments, opts.Commitment)
	return f.programAccounts, nil
}

func (f *fakeRPC) GetTokenAccountsByOwner(_ context.Context, _ solana.PublicKey, _ *rpc.GetTokenAccountsConfig, opts *rpc.GetTokenAccountsOpts) (*rpc.GetTokenAccountsResult, error) {
	f.commitments = append(f.commitments, opts.Commitment)
	return &rpc.GetTokenAccountsResult{Value: f.tokenAccounts}, nil
}

func (f *fakeRPC) GetTokenAccountsByDelegate(ctx context.Context, delegate solana.PublicKey, conf *rpc.GetTokenAccountsConfig, opts *rpc.GetTokenAccountsOpts) (*rpc.GetTokenAccountsResult, error) {
	return f.GetTokenAccountsByOwner(ctx, delegate, conf, opts)
}

func (f *fakeRPC) set(address, owner solana.PublicKey, data []byte) {
	if f.accounts == nil {
		f.accounts = make(map[solana.PublicKey]*rpc.Account)
	}
	f.accounts[address] = &rpc.Account{Owner: owner, Data: rpc.DataBytesOrJSONFromBytes(data)}
}

// key returns a public key of 32 times b.
func key(b byte) solana.PublicKey {
	var k solana.PublicKey
	for i := range k {
		k[i] = b
	}
	return k
}

func encode(t *testing.T, value any) []byte {
	t.Helper()
	data, err := bin.MarshalBorsh(value)
	if err != nil {
		t.Fatal(err)
	}
	return data
}
