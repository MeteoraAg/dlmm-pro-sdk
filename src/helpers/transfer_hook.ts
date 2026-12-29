import {
  AccountRole,
  fetchEncodedAccount,
  unwrapOption,
  type Account,
  type AccountMeta,
  type Address,
} from "@solana/kit";
import {
  findExtraAccountMetaListPda,
  resolveExtraAccountMetasForExecute,
  TOKEN_2022_PROGRAM_ADDRESS,
  type Mint,
} from "@solana-program/token-2022";
import { DEFAULT_ADDRESS } from "../constants";
import { DLMM_PRO_PROGRAM_ADDRESS } from "../generated";
import {
  readTransferFeeMint,
  transferFeeMintReader,
  type DlmmProRpc,
} from "./account_reads";
import { deriveReserve } from "./pda";
import { remainingAccountsFromHooks, type HookKey } from "./remaining_accounts";
import { findAssociatedTokenAccount } from "./token";

export type TransferHookLeg = {
  mint: Address;
  source: Address;
  destination: Address;
  authority: Address;
  /**
   * The owner of `destination`. Needed for a hook that reads `destination` when
   * the transaction creates it as an associated token account.
   */
  recipient?: Address;
};

/** Reserve PDAs and the X/Y legs of an instruction moving both tokens between the user and the reserves. */
export async function reserveTransferLegs(args: {
  pool: Address;
  tokenXMint: Address;
  tokenYMint: Address;
  userTokenX: Address;
  userTokenY: Address;
  /** The user for deposits, the pool authority for withdrawals. */
  authority: Address;
  /** The owner of the user token accounts, for withdrawals. */
  recipient?: Address;
  deposit: boolean;
  programAddress?: Address;
}): Promise<{
  reserveX: Address;
  reserveY: Address;
  transferHookX: TransferHookLeg;
  transferHookY: TransferHookLeg;
}> {
  const programAddress = args.programAddress ?? DLMM_PRO_PROGRAM_ADDRESS;
  const [reserveX, reserveY] = await Promise.all([
    deriveReserve(args.tokenXMint, args.pool, programAddress),
    deriveReserve(args.tokenYMint, args.pool, programAddress),
  ]);
  const leg = (
    mint: Address,
    user: Address,
    reserve: Address,
  ): TransferHookLeg => ({
    mint,
    source: args.deposit ? user : reserve,
    destination: args.deposit ? reserve : user,
    authority: args.authority,
    recipient: args.recipient,
  });
  return {
    reserveX,
    reserveY,
    transferHookX: leg(args.tokenXMint, args.userTokenX, reserveX),
    transferHookY: leg(args.tokenYMint, args.userTokenY, reserveY),
  };
}

/**
 * Extra account metas a Token-2022 transfer of `mint` needs. Legacy SPL mints
 * and Token-2022 mints without a transfer hook return an empty list.
 *
 * The metas are resolved for a zero amount, so a hook whose extra accounts
 * depend on the amount needs them passed explicitly. The returned metas are
 * everything after source, mint, destination, and authority — the same slice
 * the program reads from `RemainingAccountsInfo`.
 */
export async function getExtraAccountMetasForTransferHook(
  rpc: DlmmProRpc,
  leg: TransferHookLeg,
): Promise<AccountMeta[]> {
  return transferHookMetas(rpc, leg, await readTransferFeeMint(rpc, leg.mint));
}

async function transferHookMetas(
  rpc: DlmmProRpc,
  leg: TransferHookLeg,
  mint: Account<Mint> | null,
): Promise<AccountMeta[]> {
  const extensions = mint ? unwrapOption(mint.data.extensions) : null;
  const hook = extensions?.find(
    (extension) => extension.__kind === "TransferHook",
  );
  if (!hook || hook.programId === DEFAULT_ADDRESS) {
    return [];
  }
  const [list] = await findExtraAccountMetaListPda(
    { mint: leg.mint },
    { programAddress: hook.programId },
  );
  const listAccount = await fetchEncodedAccount(rpc, list);
  // The program needs the hook program even for a hook without a list. A list
  // address that only received lamports is not a list yet.
  if (!listAccount.exists || listAccount.data.length === 0) {
    return [{ address: hook.programId, role: AccountRole.READONLY }];
  }
  // The resolver takes a recipient only for its associated token account.
  const recipient =
    leg.recipient &&
    leg.destination ===
      (await findAssociatedTokenAccount(
        leg.mint,
        leg.recipient,
        TOKEN_2022_PROGRAM_ADDRESS,
      ))
      ? leg.recipient
      : undefined;
  return resolveExtraAccountMetasForExecute({
    rpc,
    transferHookProgramAddress: hook.programId,
    source: leg.source,
    mint: leg.mint,
    destination: leg.destination,
    owner: leg.authority,
    recipient,
    amount: 0n,
  });
}

/**
 * Pack hook metas for one instruction. A `metas` array is used as-is, even
 * when empty; otherwise the metas are resolved from `leg`. Keys with neither
 * are skipped. `readMint` shares a builder's mint reads with the hooks.
 */
export async function resolveInstructionHooks(
  rpc: DlmmProRpc,
  hooks: Partial<
    Record<HookKey, { metas?: AccountMeta[]; leg?: TransferHookLeg }>
  >,
  readMint = transferFeeMintReader(rpc),
) {
  const resolved: Partial<Record<HookKey, AccountMeta[]>> = {};
  await Promise.all(
    Object.entries(hooks).map(async ([key, { metas, leg }]) => {
      resolved[key as HookKey] =
        metas ??
        (leg && (await transferHookMetas(rpc, leg, await readMint(leg.mint))));
    }),
  );
  return remainingAccountsFromHooks(resolved);
}
