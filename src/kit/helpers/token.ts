import {
  AccountRole,
  fetchEncodedAccount,
  getAddressDecoder,
  type Address,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";
import {
  findAssociatedTokenPda,
  getCloseAccountInstruction,
  getSyncNativeInstructionDataEncoder,
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import { NATIVE_MINT } from "../constants";
import { PoolError } from "../errors";
import { TokenProgramFlags } from "../types";
import { readMintAccount, type DlmmProRpc } from "./account_reads";

export async function findAssociatedTokenAccount(
  mint: Address,
  owner: Address,
  tokenProgram: Address,
): Promise<Address> {
  const [account] = await findAssociatedTokenPda({ mint, owner, tokenProgram });
  return account;
}

export function findNftAccount(
  nftMint: Address,
  owner: Address,
): Promise<Address> {
  return findAssociatedTokenAccount(nftMint, owner, TOKEN_2022_PROGRAM_ADDRESS);
}

export function getTokenProgram(tokenProgramFlag: number): Address {
  switch (tokenProgramFlag) {
    case TokenProgramFlags.TokenProgram:
      return TOKEN_PROGRAM_ADDRESS;
    case TokenProgramFlags.TokenProgram2022:
      return TOKEN_2022_PROGRAM_ADDRESS;
    default:
      throw PoolError.typeCastFailed();
  }
}

/** Mint stored in the first 32 bytes of an SPL or Token-2022 token account. */
export async function readTokenAccountMint(
  rpc: DlmmProRpc,
  address: Address,
): Promise<Address> {
  const account = await fetchEncodedAccount(rpc, address);
  if (!account.exists || account.data.length < 32) {
    throw PoolError.invalidAccount();
  }
  return getAddressDecoder().decode(account.data);
}

export async function resolveTokenProgram(
  rpc: DlmmProRpc,
  tokenMint: Address,
): Promise<Address> {
  return (await readMintAccount(rpc, tokenMint)).programAddress;
}

export function isNativeSol(mint: Address): boolean {
  return mint === NATIVE_MINT;
}

/** Transfer lamports into an existing wrapped SOL account and sync its balance. */
export function wrapSOLInstruction(
  from: TransactionSigner,
  to: Address,
  amount: bigint,
): Instruction[] {
  return [
    getTransferSolInstruction({ source: from, destination: to, amount }),
    // The client's SyncNative builder adds the rent sysvar, which the SPL
    // Token program does not read.
    {
      programAddress: TOKEN_PROGRAM_ADDRESS,
      accounts: [{ address: to, role: AccountRole.WRITABLE }],
      data: getSyncNativeInstructionDataEncoder().encode({}),
    },
  ];
}

/** Close the owner's wrapped SOL account and send the lamports to receiver. */
export async function unwrapSOLInstruction(
  owner: TransactionSigner,
  receiver: Address = owner.address,
): Promise<Instruction> {
  return getCloseAccountInstruction(
    {
      account: await findAssociatedTokenAccount(
        NATIVE_MINT,
        owner.address,
        TOKEN_PROGRAM_ADDRESS,
      ),
      destination: receiver,
      owner,
    },
    { programAddress: TOKEN_PROGRAM_ADDRESS },
  );
}
