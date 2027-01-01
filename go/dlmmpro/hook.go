package dlmmpro

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"

	"github.com/gagliardetto/solana-go"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

// hookTransfer is a transfer that an instruction makes.
type hookTransfer struct {
	kind                           dlmmproidl.AccountsType
	token                          poolToken
	source, destination, authority solana.PublicKey
	// user owns the source or the destination, whichever is not the vault, and
	// that account may not exist yet. It is zero for an account that has to.
	user solana.PublicKey
}

// hookAccounts are the extra accounts that an instruction passes on to the
// transfer hooks of its transfers.
type hookAccounts struct {
	info  dlmmproidl.RemainingAccountsInfo
	metas solana.AccountMetaSlice
}

func (a *hookAccounts) add(kind dlmmproidl.AccountsType, metas []*solana.AccountMeta) {
	a.info.Slices = append(a.info.Slices, dlmmproidl.RemainingAccountsSlice{
		AccountsType: kind,
		Length:       uint8(len(metas)),
	})
	a.metas = append(a.metas, metas...)
}

// resolveHooks returns the accounts that the transfer hooks of transfers need.
// Only a Token-2022 mint can have a hook.
func (c *Client) resolveHooks(ctx context.Context, transfers ...hookTransfer) (hookAccounts, error) {
	var mints []solana.PublicKey
	for _, transfer := range transfers {
		if transfer.token.program == solana.Token2022ProgramID {
			mints = append(mints, transfer.token.mint)
		}
	}
	if len(mints) == 0 {
		return hookAccounts{}, nil
	}
	hooks, err := c.fetchHooks(ctx, mints)
	if err != nil {
		return hookAccounts{}, err
	}
	var accounts hookAccounts
	for _, transfer := range transfers {
		hook, ok := hooks[transfer.token.mint]
		if !ok {
			continue
		}
		metas, err := c.resolveHook(ctx, hook, transfer)
		if err != nil {
			return hookAccounts{}, fmt.Errorf("extra accounts of transfer hook %s: %w", hook.program, err)
		}
		accounts.add(transfer.kind, metas)
	}
	return accounts, nil
}

// transferHook is the hook of a mint. Without a list it needs no extra accounts.
type transferHook struct {
	program, list      solana.PublicKey
	mintData, listData []byte
}

// fetchHooks reads the hooks of Token-2022 mints. Mints without one are left
// out.
func (c *Client) fetchHooks(ctx context.Context, mints []solana.PublicKey) (map[solana.PublicKey]transferHook, error) {
	raw, err := c.fetchRaw(ctx, mints...)
	if err != nil {
		return nil, err
	}
	hooks := make(map[solana.PublicKey]transferHook)
	var hooked, lists []solana.PublicKey
	for i, address := range mints {
		mint, err := decodeMint(address, raw[i])
		if err != nil {
			return nil, err
		}
		if mint.TransferHook == nil || mint.TransferHook.ProgramID.IsNone() {
			continue
		}
		program := *mint.TransferHook.ProgramID.Get()
		list, err := findAddress(program, []byte("extra-account-metas"), address[:])
		if err != nil {
			return nil, err
		}
		hooks[address] = transferHook{program: program, list: list, mintData: raw[i].Data.GetBinary()}
		hooked = append(hooked, address)
		lists = append(lists, list)
	}
	if len(lists) == 0 {
		return nil, nil
	}
	if raw, err = c.fetchRaw(ctx, lists...); err != nil {
		return nil, err
	}
	for i, address := range hooked {
		if !isEmpty(raw[i]) {
			hook := hooks[address]
			hook.listData = raw[i].Data.GetBinary()
			hooks[address] = hook
		}
	}
	return hooks, nil
}

func (c *Client) resolveHook(ctx context.Context, hook transferHook, transfer hookTransfer) ([]*solana.AccountMeta, error) {
	if hook.listData == nil {
		return []*solana.AccountMeta{solana.Meta(hook.program)}, nil
	}
	entries, err := decodeExtraMetas(hook.listData)
	if err != nil {
		return nil, err
	}
	mint := transfer.token.mint
	resolver := hookResolver{
		client:   c,
		program:  hook.program,
		transfer: transfer,
		data:     map[solana.PublicKey][]byte{mint: hook.mintData, hook.list: hook.listData},
	}
	for _, key := range []solana.PublicKey{transfer.source, mint, transfer.destination, transfer.authority, hook.list} {
		resolver.metas = append(resolver.metas, solana.Meta(key))
	}
	base := len(resolver.metas)
	for _, entry := range entries {
		if err := resolver.resolve(ctx, entry); err != nil {
			return nil, err
		}
	}
	return append(resolver.metas[base:], solana.Meta(hook.program), solana.Meta(hook.list)), nil
}

var errShortHookData = errors.New("data is too short")

// extraMeta is an entry of a hook's ExtraAccountMetaList.
type extraMeta struct {
	kind               uint8
	address            [32]byte
	isSigner, writable bool
}

const (
	extraMetaSize = 1 + 32 + 1 + 1

	// Kinds of extraMeta. One over externalPDA is a PDA of the program at that
	// index of the accounts.
	literalAddress = 0
	hookPDA        = 1
	addressInData  = 2
	externalPDA    = 128

	// Kinds of seeds in the address of a PDA.
	seedEnd             = 0
	seedLiteral         = 1
	seedInstructionData = 2
	seedAccountKey      = 3
	seedAccountData     = 4

	// Sources of addressInData.
	addressInInstruction = 1
	addressInAccount     = 2
)

// seedArgs is how many arguments each kind of seed has.
var seedArgs = map[uint8]int{seedLiteral: 1, seedInstructionData: 2, seedAccountKey: 1, seedAccountData: 3}

func decodeExtraMetas(data []byte) ([]extraMeta, error) {
	// The discriminator of the hook instruction and the length of the list.
	const headerSize = 8 + 4
	if len(data) < headerSize+4 {
		return nil, errShortHookData
	}
	count := uint64(binary.LittleEndian.Uint32(data[headerSize:]))
	data = data[headerSize+4:]
	if uint64(len(data)) < count*extraMetaSize {
		return nil, errShortHookData
	}
	metas := make([]extraMeta, count)
	for i := range metas {
		entry := data[i*extraMetaSize:]
		metas[i] = extraMeta{kind: entry[0], address: [32]byte(entry[1:33]), isSigner: entry[33] != 0, writable: entry[34] != 0}
	}
	return metas, nil
}

// hookResolver works out the addresses of a hook's extra accounts for one
// transfer. They can depend on the accounts before them.
type hookResolver struct {
	client   *Client
	program  solana.PublicKey
	transfer hookTransfer
	// metas are the accounts of the hook instruction.
	metas []*solana.AccountMeta
	// data is the content of accounts that were read already.
	data map[solana.PublicKey][]byte
}

func (r *hookResolver) resolve(ctx context.Context, entry extraMeta) error {
	address, err := r.address(ctx, entry)
	if err != nil {
		return err
	}
	meta := solana.NewAccountMeta(address, entry.writable, entry.isSigner)
	// The hook cannot get more rights on an account than it already has.
	for _, other := range r.metas {
		if other.PublicKey == address {
			meta.IsSigner = meta.IsSigner && other.IsSigner
			meta.IsWritable = meta.IsWritable && other.IsWritable
		}
	}
	r.metas = append(r.metas, meta)
	return nil
}

func (r *hookResolver) address(ctx context.Context, entry extraMeta) (solana.PublicKey, error) {
	switch {
	case entry.kind == literalAddress:
		return entry.address, nil
	case entry.kind == addressInData:
		var key []byte
		var err error
		switch config := entry.address; config[0] {
		case addressInInstruction:
			key, err = instructionData(config[1], 32)
		case addressInAccount:
			key, err = r.accountData(ctx, config[1], config[2], 32)
		default:
			err = fmt.Errorf("unknown address source %d", config[0])
		}
		if err != nil {
			return solana.PublicKey{}, err
		}
		return solana.PublicKeyFromBytes(key), nil
	case entry.kind == hookPDA || entry.kind >= externalPDA:
		program := r.program
		if entry.kind >= externalPDA {
			key, err := r.key(entry.kind - externalPDA)
			if err != nil {
				return solana.PublicKey{}, err
			}
			program = key
		}
		seeds, err := r.seeds(ctx, entry.address[:])
		if err != nil {
			return solana.PublicKey{}, err
		}
		return findAddress(program, seeds...)
	}
	return solana.PublicKey{}, fmt.Errorf("unknown kind of account %d", entry.kind)
}

func (r *hookResolver) seeds(ctx context.Context, config []byte) ([][]byte, error) {
	var seeds [][]byte
	for len(config) > 0 && config[0] != seedEnd {
		kind, args := config[0], config[1:]
		size, ok := seedArgs[kind]
		if !ok {
			return nil, fmt.Errorf("unknown kind of seed %d", kind)
		}
		if len(args) < size {
			return nil, errShortHookData
		}
		config = args[size:]
		var seed []byte
		var err error
		switch kind {
		case seedLiteral:
			if seed, err = slice(config, 0, args[0]); err == nil {
				config = config[args[0]:]
			}
		case seedInstructionData:
			seed, err = instructionData(args[0], args[1])
		case seedAccountKey:
			var key solana.PublicKey
			key, err = r.key(args[0])
			seed = key[:]
		case seedAccountData:
			seed, err = r.accountData(ctx, args[0], args[1], args[2])
		}
		if err != nil {
			return nil, err
		}
		seeds = append(seeds, seed)
	}
	return seeds, nil
}

func (r *hookResolver) key(index uint8) (solana.PublicKey, error) {
	if int(index) >= len(r.metas) {
		return solana.PublicKey{}, fmt.Errorf("there is no account %d before it", index)
	}
	return r.metas[index].PublicKey, nil
}

func (r *hookResolver) accountData(ctx context.Context, index, offset, length uint8) ([]byte, error) {
	key, err := r.key(index)
	if err != nil {
		return nil, err
	}
	data, ok := r.data[key]
	if !ok {
		accounts, err := r.client.fetchRaw(ctx, key)
		if err != nil {
			return nil, err
		}
		switch {
		case !isEmpty(accounts[0]):
			data = accounts[0].Data.GetBinary()
		case key == r.transfer.token.vault:
			data = newTokenAccountData(r.transfer.token.mint, PoolAuthority)
		case !r.transfer.user.IsZero() && (key == r.transfer.source || key == r.transfer.destination):
			data = newTokenAccountData(r.transfer.token.mint, r.transfer.user)
		default:
			return nil, fmt.Errorf("%w: %s", ErrAccountNotFound, key)
		}
		r.data[key] = data
	}
	return slice(data, offset, length)
}

// newTokenAccountData returns the content of a token account that the
// instructions before the transfer create.
func newTokenAccountData(mint, owner solana.PublicKey) []byte {
	const ownerOffset, stateOffset, size = 32, 108, 165
	data := make([]byte, size)
	copy(data, mint[:])
	copy(data[ownerOffset:], owner[:])
	data[stateOffset] = 1
	return data
}

// instructionData reads the data of the hook instruction. All that is known of
// it is its discriminator, because the program works out the amount.
func instructionData(offset, length uint8) ([]byte, error) {
	discriminator := []byte{105, 37, 101, 197, 75, 251, 102, 26}
	data, err := slice(discriminator, offset, length)
	if err != nil {
		return nil, errors.New("an address depends on the transferred amount")
	}
	return data, nil
}

func slice(data []byte, offset, length uint8) ([]byte, error) {
	end := int(offset) + int(length)
	if end > len(data) {
		return nil, errShortHookData
	}
	return data[offset:end], nil
}
