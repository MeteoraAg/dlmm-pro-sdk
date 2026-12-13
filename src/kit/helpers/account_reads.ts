import {
  address,
  fetchEncodedAccount,
  type Account,
  type Address,
  type EncodedAccount,
  type GetAccountInfoApi,
  type GetMultipleAccountsApi,
  type Rpc,
} from "@solana/kit";
import {
  decodeMint,
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
  type Mint,
} from "@solana-program/token-2022";

/**
 * The RPC methods the SDK reads accounts with. Reads carry no commitment of
 * their own: they use the default the RPC was created with.
 */
export type DlmmProRpc = Rpc<GetAccountInfoApi & GetMultipleAccountsApi>;

const SYSVAR_CLOCK_ADDRESS = address(
  "SysvarC1ock11111111111111111111111111111111",
);

/** Slot, unix timestamp, and epoch from the Clock sysvar the program reads. */
export async function readClock(
  rpc: DlmmProRpc,
): Promise<{ slot: bigint; timestamp: bigint; epoch: bigint }> {
  const account = await fetchEncodedAccount(rpc, SYSVAR_CLOCK_ADDRESS);
  if (!account.exists) {
    throw new Error("Clock sysvar not found");
  }
  // slot u64, epoch_start_timestamp i64, epoch u64, leader_schedule_epoch u64,
  // unix_timestamp i64
  const view = new DataView(
    account.data.buffer,
    account.data.byteOffset,
    account.data.byteLength,
  );
  return {
    slot: view.getBigUint64(0, true),
    timestamp: view.getBigInt64(32, true),
    epoch: view.getBigUint64(16, true),
  };
}

/** The mint's account; throws unless the SPL Token or Token-2022 program owns it. */
export async function readMintAccount(
  rpc: DlmmProRpc,
  mint: Address,
): Promise<EncodedAccount> {
  const account = await fetchEncodedAccount(rpc, mint);
  if (!account.exists) {
    throw new Error(`Mint account not found: ${mint}`);
  }
  if (
    account.programAddress !== TOKEN_PROGRAM_ADDRESS &&
    account.programAddress !== TOKEN_2022_PROGRAM_ADDRESS
  ) {
    throw new Error(`Mint ${mint} is not owned by a supported token program`);
  }
  return account;
}

/** The Token-2022 mint account, or `null` for an SPL Token mint, which has no transfer fee. */
export async function readTransferFeeMint(
  rpc: DlmmProRpc,
  mint: Address,
): Promise<Account<Mint> | null> {
  const account = await readMintAccount(rpc, mint);
  return account.programAddress === TOKEN_2022_PROGRAM_ADDRESS
    ? decodeMint(account)
    : null;
}

export type TransferFeeMintReader = (
  mint: Address,
) => Promise<Account<Mint> | null>;

/** A `readTransferFeeMint` that reads each mint once and shares the result. */
export function transferFeeMintReader(rpc: DlmmProRpc): TransferFeeMintReader {
  const reads = new Map<Address, Promise<Account<Mint> | null>>();
  return (mint) => {
    const read = reads.get(mint) ?? readTransferFeeMint(rpc, mint);
    reads.set(mint, read);
    return read;
  };
}
