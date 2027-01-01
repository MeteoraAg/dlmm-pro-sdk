package dlmmpro

import (
	"fmt"

	"github.com/gagliardetto/solana-go"
	associatedtokenaccount "github.com/gagliardetto/solana-go/programs/associated-token-account"
	"github.com/gagliardetto/solana-go/programs/system"
	"github.com/gagliardetto/solana-go/programs/token"
)

// poolToken is a token of a pool and the account that holds it.
type poolToken struct{ mint, program, vault solana.PublicKey }

func (p Pool) tokenX() poolToken {
	return poolToken{mint: p.Data.TokenXMint, program: tokenProgram(p.Data.TokenXFlag), vault: p.Data.ReserveX}
}

func (p Pool) tokenY() poolToken {
	return poolToken{mint: p.Data.TokenYMint, program: tokenProgram(p.Data.TokenYFlag), vault: p.Data.ReserveY}
}

func (r PoolReward) token() poolToken {
	return poolToken{mint: r.Mint, program: tokenProgram(r.TokenFlag), vault: r.Vault}
}

// tokenProgram returns the program behind a token flag of a pool.
func tokenProgram(flag uint8) solana.PublicKey {
	if flag == 0 {
		return solana.TokenProgramID
	}
	return solana.Token2022ProgramID
}

// tokenAccount is a token account for one instruction. open has to run before it
// and close after.
type tokenAccount struct {
	address     solana.PublicKey
	open, close []solana.Instruction
}

// openTokenAccount returns owner's associated token account, which is created
// when missing. For SOL, that of a signing owner is closed at the end.
func openTokenAccount(payer, owner, signer solana.PublicKey, t poolToken) (tokenAccount, error) {
	address, _, err := solana.FindAssociatedTokenAddressWithProgram(owner, t.mint, t.program)
	if err != nil {
		return tokenAccount{}, err
	}
	create, err := associatedtokenaccount.NewCreateIdempotentInstructionWithTokenProgram(payer, owner, t.mint, t.program).ValidateAndBuild()
	if err != nil {
		return tokenAccount{}, err
	}
	account := tokenAccount{address: address, open: []solana.Instruction{create}}
	if t.mint == solana.WrappedSol && owner == signer {
		account.close = []solana.Instruction{token.NewCloseAccountInstruction(address, owner, owner, nil).Build()}
	}
	return account, nil
}

// openPayingAccount is openTokenAccount for an account that amount is paid out
// of. SOL is wrapped for it.
func openPayingAccount(payer, owner solana.PublicKey, t poolToken, amount uint64) (tokenAccount, error) {
	account, err := openTokenAccount(payer, owner, owner, t)
	if err != nil {
		return tokenAccount{}, err
	}
	if t.mint == solana.WrappedSol && amount > 0 {
		account.open = append(account.open,
			system.NewTransferInstruction(amount, owner, account.address).Build(),
			token.NewSyncNativeInstruction(account.address).Build(),
		)
	}
	return account, nil
}

// wrap puts an instruction between the ones that open and close its token
// accounts.
func wrap(instruction solana.Instruction, accounts ...tokenAccount) []solana.Instruction {
	return wrapAll([]solana.Instruction{instruction}, accounts...)
}

func wrapAll(instructions []solana.Instruction, accounts ...tokenAccount) []solana.Instruction {
	var wrapped, closing []solana.Instruction
	for _, account := range accounts {
		wrapped = append(wrapped, account.open...)
		closing = append(closing, account.close...)
	}
	return append(append(wrapped, instructions...), closing...)
}

func orDefault(key, fallback solana.PublicKey) solana.PublicKey {
	if key.IsZero() {
		return fallback
	}
	return key
}

// requireKey checks that the caller set an account.
func requireKey(name string, key solana.PublicKey) error {
	if key.IsZero() {
		return fmt.Errorf("%w: %s is not set", ErrInvalidParameter, name)
	}
	return nil
}
