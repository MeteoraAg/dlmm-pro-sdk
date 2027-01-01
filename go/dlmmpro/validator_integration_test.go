//go:build integration

package dlmmpro_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	bin "github.com/gagliardetto/binary"
	"github.com/gagliardetto/solana-go"
	associatedtokenaccount "github.com/gagliardetto/solana-go/programs/associated-token-account"
	"github.com/gagliardetto/solana-go/programs/system"
	"github.com/gagliardetto/solana-go/programs/token"
	token2022 "github.com/gagliardetto/solana-go/programs/token-2022"
	"github.com/gagliardetto/solana-go/rpc"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// The tests share one local validator that runs the programs from
// tests/fixtures.
var (
	validatorRPC *rpc.Client
	client       *dlmmpro.Client
	bank         = solana.NewWallet().PrivateKey
)

const (
	fixtures       = "../../tests/fixtures"
	mintDecimals   = 6
	startingTokens = 1_000_000_000_000_000
)

// programs are the programs of the validator by their file in fixtures.
var programs = map[string]solana.PublicKey{
	"dlmm_pro.so":        dlmmproidl.ProgramID,
	"access_registry.so": dlmmpro.AccessRegistryProgramID,
}

func TestMain(m *testing.M) {
	os.Exit(runWithValidator(m))
}

func runWithValidator(m *testing.M) int {
	dir, err := os.MkdirTemp("", "dlmmpro-validator-")
	if err != nil {
		panic(err)
	}
	defer os.RemoveAll(dir)
	accounts := filepath.Join(dir, "accounts")
	if err := writeGenesisAccounts(accounts); err != nil {
		panic(err)
	}
	// The validator takes the port after the RPC one for websockets.
	port, err := freePorts(4)
	if err != nil {
		panic(err)
	}
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	var output bytes.Buffer
	args := []string{
		"--ledger", filepath.Join(dir, "ledger"),
		"--mint", bank.PublicKey().String(),
		"--rpc-port", fmt.Sprint(port),
		"--faucet-port", fmt.Sprint(port + 2),
		"--gossip-port", fmt.Sprint(port + 3),
		"--account-dir", accounts,
		"--quiet",
	}
	for file, program := range programs {
		args = append(args, "--bpf-program", program.String(), filepath.Join(fixtures, file))
	}
	validator := exec.CommandContext(ctx, "solana-test-validator", args...)
	validator.Stdout, validator.Stderr = &output, &output
	if err := validator.Start(); err != nil {
		panic(fmt.Errorf("start solana-test-validator: %w", err))
	}
	exited := make(chan struct{})
	go func() {
		_ = validator.Wait()
		stop()
		close(exited)
	}()
	defer func() {
		stop()
		<-exited
	}()

	validatorRPC = rpc.New(fmt.Sprintf("http://127.0.0.1:%d", port))
	client = dlmmpro.NewClient(validatorRPC)
	if err := waitUntilReady(ctx); err != nil {
		panic(fmt.Errorf("%w\n%s", err, &output))
	}
	return m.Run()
}

// freePorts returns the first of count free ports in a row.
func freePorts(count int) (int, error) {
	for range 100 {
		first := 20_000 + rand.IntN(20_000)
		if areFree(first, count) {
			return first, nil
		}
	}
	return 0, errors.New("no free ports")
}

func areFree(first, count int) bool {
	for port := first; port < first+count; port++ {
		listener, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
		if err != nil {
			return false
		}
		defer listener.Close()
	}
	return true
}

func waitUntilReady(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	for {
		slot, err := validatorRPC.GetSlot(ctx, rpc.CommitmentConfirmed)
		if err == nil && slot > 0 {
			return nil
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("the validator did not start: %w", err)
		case <-time.After(200 * time.Millisecond):
		}
	}
}

type genesisAccount struct {
	address, owner solana.PublicKey
	data           []byte
}

func writeGenesisAccounts(dir string) error {
	if err := os.Mkdir(dir, 0o755); err != nil {
		return err
	}
	for _, account := range genesisAccounts() {
		content, err := json.Marshal(map[string]any{
			"pubkey": account.address,
			"account": map[string]any{
				"lamports":   solana.LAMPORTS_PER_SOL,
				"data":       []any{account.data, "base64"},
				"owner":      account.owner,
				"executable": false,
				"rentEpoch":  0,
				"space":      len(account.data),
			},
		})
		if err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(dir, account.address.String()+".json"), content, 0o644); err != nil {
			return err
		}
	}
	return nil
}

// newWallet returns a wallet with SOL.
func newWallet(t *testing.T) solana.PrivateKey {
	t.Helper()
	wallet := solana.NewWallet().PrivateKey
	fund(t, wallet.PublicKey())
	return wallet
}

func fund(t *testing.T, wallet solana.PublicKey) {
	t.Helper()
	send(t, bank, []solana.Instruction{
		system.NewTransferInstruction(100*solana.LAMPORTS_PER_SOL, bank.PublicKey(), wallet).Build(),
	})
}

// mintExtension is what a Token-2022 mint does on a transfer. The zero value is
// an SPL Token mint.
type mintExtension struct {
	fee     *token2022.TransferFee
	hasHook bool
}

// createMint creates the mint of a key and gives owner tokens of it.
func createMint(t *testing.T, owner, mint solana.PrivateKey, extension mintExtension) solana.PublicKey {
	t.Helper()
	address, authority := mint.PublicKey(), owner.PublicKey()
	program, size := solana.TokenProgramID, uint64(token.MINT_SIZE)
	var extensions []solana.Instruction
	switch {
	case extension.fee != nil:
		program, size = solana.Token2022ProgramID, 278
		extensions = append(extensions, token2022.NewInitializeTransferFeeConfigInstruction(
			nil, nil, extension.fee.TransferFeeBasisPoints, extension.fee.MaximumFee, address).Build())
	case extension.hasHook:
		hook := hookProgram
		program, size = solana.Token2022ProgramID, 234
		extensions = append(extensions, token2022.NewInitializeTransferHookInstruction(nil, &hook, address).Build())
	}
	rent, err := validatorRPC.GetMinimumBalanceForRentExemption(t.Context(), size, rpc.CommitmentConfirmed)
	if err != nil {
		t.Fatal(err)
	}
	account, _, err := solana.FindAssociatedTokenAddressWithProgram(authority, address, program)
	if err != nil {
		t.Fatal(err)
	}
	instructions := []solana.Instruction{system.NewCreateAccountInstruction(rent, size, program, authority, address).Build()}
	instructions = append(instructions, extensions...)
	for _, instruction := range []solana.Instruction{
		token.NewInitializeMint2InstructionBuilder().SetDecimals(mintDecimals).SetMintAuthority(authority).SetMintAccount(address).Build(),
		associatedtokenaccount.NewCreateIdempotentInstructionWithTokenProgram(authority, authority, address, program).Build(),
		token.NewMintToInstruction(startingTokens, address, account, authority, nil).Build(),
	} {
		instructions = append(instructions, withTokenProgram(t, instruction, program))
	}
	send(t, owner, instructions, mint)
	return address
}

// withTokenProgram points an instruction that both token programs have at
// program.
func withTokenProgram(t *testing.T, instruction solana.Instruction, program solana.PublicKey) solana.Instruction {
	t.Helper()
	if instruction.ProgramID() != solana.TokenProgramID {
		return instruction
	}
	data, err := instruction.Data()
	if err != nil {
		t.Fatal(err)
	}
	return solana.NewInstruction(program, instruction.Accounts(), data)
}

// send runs instructions in one transaction, which payer and signers sign.
func send(t *testing.T, payer solana.PrivateKey, instructions []solana.Instruction, signers ...solana.PrivateKey) solana.Signature {
	t.Helper()
	signature, err := trySend(t, payer, instructions, signers...)
	if err != nil {
		t.Fatal(err)
	}
	return signature
}

// run returns a function that sends what a builder returns.
func run(t *testing.T, payer solana.PrivateKey, signers ...solana.PrivateKey) func([]solana.Instruction, error) solana.Signature {
	t.Helper()
	return func(instructions []solana.Instruction, err error) solana.Signature {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return send(t, payer, instructions, signers...)
	}
}

func trySend(t *testing.T, payer solana.PrivateKey, instructions []solana.Instruction, signers ...solana.PrivateKey) (solana.Signature, error) {
	t.Helper()
	ctx := t.Context()
	blockhash, err := validatorRPC.GetLatestBlockhash(ctx, rpc.CommitmentConfirmed)
	if err != nil {
		return solana.Signature{}, err
	}
	transaction, err := solana.NewTransaction(instructions, blockhash.Value.Blockhash, solana.TransactionPayer(payer.PublicKey()))
	if err != nil {
		return solana.Signature{}, err
	}
	keys := append(signers, payer)
	if _, err := transaction.Sign(func(address solana.PublicKey) *solana.PrivateKey {
		for i := range keys {
			if keys[i].PublicKey() == address {
				return &keys[i]
			}
		}
		return nil
	}); err != nil {
		return solana.Signature{}, err
	}
	signature, err := validatorRPC.SendTransactionWithOpts(ctx, transaction, rpc.TransactionOpts{PreflightCommitment: rpc.CommitmentConfirmed})
	if err != nil {
		return solana.Signature{}, err
	}
	for {
		statuses, err := validatorRPC.GetSignatureStatuses(ctx, false, signature)
		if err != nil {
			return signature, err
		}
		if status := statuses.Value[0]; status != nil && status.ConfirmationStatus != rpc.ConfirmationStatusProcessed {
			if status.Err != nil {
				return signature, fmt.Errorf("transaction %s failed: %v", signature, status.Err)
			}
			return signature, nil
		}
		select {
		case <-ctx.Done():
			return signature, ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
}

// readEvent decodes the event of type T that a transaction emitted.
func readEvent[T any](t *testing.T, signature solana.Signature, discriminator []byte) T {
	t.Helper()
	transaction, err := validatorRPC.GetTransaction(t.Context(), signature, &rpc.GetTransactionOpts{
		Commitment: rpc.CommitmentConfirmed,
		Encoding:   solana.EncodingBase64,
	})
	if err != nil {
		t.Fatal(err)
	}
	// Anchor emits an event as an instruction to the program itself, behind a
	// tag of 8 bytes.
	const tagSize = 8
	var event T
	for _, inner := range transaction.Meta.InnerInstructions {
		for _, instruction := range inner.Instructions {
			if len(instruction.Data) < tagSize || !bytes.HasPrefix(instruction.Data[tagSize:], discriminator) {
				continue
			}
			if err := bin.NewBorshDecoder(instruction.Data[tagSize:]).Decode(&event); err != nil {
				t.Fatal(err)
			}
			return event
		}
	}
	t.Fatalf("transaction %s has no %T", signature, event)
	return event
}

// executedAt returns the slot and the clock's time of a transaction.
func executedAt(t *testing.T, signature solana.Signature) (uint64, int64) {
	t.Helper()
	transaction, err := validatorRPC.GetTransaction(t.Context(), signature, &rpc.GetTransactionOpts{
		Commitment: rpc.CommitmentConfirmed, Encoding: solana.EncodingBase64,
	})
	if err != nil {
		t.Fatal(err)
	}
	return transaction.Slot, int64(*transaction.BlockTime)
}

// tokenBalance returns what an associated token account holds, which is nothing
// when it does not exist.
func tokenBalance(t *testing.T, owner, mint, program solana.PublicKey) uint64 {
	t.Helper()
	address, _, err := solana.FindAssociatedTokenAddressWithProgram(owner, mint, program)
	if err != nil {
		t.Fatal(err)
	}
	return accountBalance(t, address)
}

func accountBalance(t *testing.T, address solana.PublicKey) uint64 {
	t.Helper()
	raw, err := validatorRPC.GetAccountInfoWithOpts(t.Context(), address, &rpc.GetAccountInfoOpts{Commitment: rpc.CommitmentConfirmed})
	if errors.Is(err, rpc.ErrNotFound) {
		return 0
	}
	if err != nil {
		t.Fatal(err)
	}
	var account token2022.Account
	if err := bin.NewBinDecoder(raw.GetBinary()).Decode(&account); err != nil {
		t.Fatal(err)
	}
	return account.Amount
}

func solBalance(t *testing.T, address solana.PublicKey) uint64 {
	t.Helper()
	balance, err := validatorRPC.GetBalance(t.Context(), address, rpc.CommitmentConfirmed)
	if err != nil {
		t.Fatal(err)
	}
	return balance.Value
}

func fetchPool(t *testing.T, address solana.PublicKey) dlmmpro.Pool {
	t.Helper()
	pool, err := client.FetchPool(t.Context(), address)
	if err != nil {
		t.Fatal(err)
	}
	return pool
}

func fetchPosition(t *testing.T, address solana.PublicKey) dlmmpro.Position {
	t.Helper()
	position, err := client.FetchPosition(t.Context(), address)
	if err != nil {
		t.Fatal(err)
	}
	return position
}

func fetchLimitOrder(t *testing.T, address solana.PublicKey) dlmmpro.LimitOrder {
	t.Helper()
	order, err := client.FetchLimitOrder(t.Context(), address)
	if err != nil {
		t.Fatal(err)
	}
	return order
}
