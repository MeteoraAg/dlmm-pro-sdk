import {
  AccountRole,
  fetchEncodedAccount,
  fetchEncodedAccounts,
  unwrapOption,
  upgradeRoleToSigner,
  type Account,
  type AccountMeta,
  type Address,
  type EncodedAccount,
  type ReadonlyUint8Array,
} from "@solana/kit";
import {
  AccountState,
  deEscalateAccountMeta,
  findExtraAccountMetaListPda,
  getExtraAccountMetasDecoder,
  getTokenEncoder,
  resolveExtraAccountMeta,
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
import { derivePoolAuthority, deriveReserve } from "./pda";
import { remainingAccountsFromHooks, type HookKey } from "./remaining_accounts";

/** The Execute instruction of the transfer hook interface: its discriminator and a u64 amount of zero. */
const EXECUTE_ZERO_AMOUNT_DATA = new Uint8Array([
  105, 37, 101, 197, 75, 251, 102, 26, 0, 0, 0, 0, 0, 0, 0, 0,
]);

export type TransferHookLeg = {
  mint: Address;
  source: Address;
  destination: Address;
  authority: Address;
  /**
   * The owner of the user's token account, which is `source` or `destination`.
   * Needed for a hook that reads a token account that the transaction creates.
   */
  user?: Address;
  /** The owner of the vault that `user` pays into. Default: `derivePoolAuthority()`. */
  poolAuthority?: Address;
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
  /** The owner of the user token accounts. */
  user?: Address;
  deposit: boolean;
  programAddress?: Address;
}): Promise<{
  reserveX: Address;
  reserveY: Address;
  transferHookX: TransferHookLeg;
  transferHookY: TransferHookLeg;
}> {
  const programAddress = args.programAddress ?? DLMM_PRO_PROGRAM_ADDRESS;
  const [reserveX, reserveY, poolAuthority] = await Promise.all([
    deriveReserve(args.tokenXMint, args.pool, programAddress),
    deriveReserve(args.tokenYMint, args.pool, programAddress),
    derivePoolAuthority(programAddress),
  ]);
  const leg = (
    mint: Address,
    userToken: Address,
    reserve: Address,
  ): TransferHookLeg => ({
    mint,
    source: args.deposit ? userToken : reserve,
    destination: args.deposit ? reserve : userToken,
    authority: args.authority,
    user: args.user,
    poolAuthority,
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
  // The program needs the hook program even for a hook without a list.
  if (!listAccount.exists || listAccount.data.length === 0) {
    return [{ address: hook.programId, role: AccountRole.READONLY }];
  }
  return resolveHookMetas(rpc, leg, hook.programId, listAccount);
}

/**
 * `resolveExtraAccountMetasForExecute` of the token library, for a transfer whose
 * source or destination can be new. The library covers only a new destination.
 */
async function resolveHookMetas(
  rpc: DlmmProRpc,
  leg: TransferHookLeg,
  hookProgram: Address,
  list: EncodedAccount,
): Promise<AccountMeta[]> {
  const accountData = new Map<Address, ReadonlyUint8Array>();
  if (leg.user) {
    // A transfer that the user signs pays into a vault.
    const destinationOwner =
      leg.authority === leg.user
        ? (leg.poolAuthority ?? (await derivePoolAuthority()))
        : leg.user;
    const accounts = await fetchEncodedAccounts(rpc, [
      leg.source,
      leg.destination,
    ]);
    const owners = [leg.user, destinationOwner];
    for (const [i, account] of accounts.entries()) {
      accountData.set(
        account.address,
        account.exists && account.programAddress === TOKEN_2022_PROGRAM_ADDRESS
          ? account.data
          : newTokenAccountData(leg.mint, owners[i]),
      );
    }
  }

  const executeMetas: AccountMeta<Address>[] = [
    leg.source,
    leg.mint,
    leg.destination,
    leg.authority,
    list.address,
  ].map((address) => ({ address, role: AccountRole.READONLY }));
  const extraMetas: AccountMeta<Address>[] = [];
  for (const extraMeta of getExtraAccountMetasDecoder().decode(list.data)) {
    const previousMetas = [...executeMetas, ...extraMetas];
    const { address, isSigner, isWritable } = await resolveExtraAccountMeta(
      extraMeta,
      previousMetas.map((meta) => meta.address),
      EXECUTE_ZERO_AMOUNT_DATA,
      hookProgram,
      rpc,
      accountData,
    );
    const role = isWritable ? AccountRole.WRITABLE : AccountRole.READONLY;
    extraMetas.push(
      deEscalateAccountMeta(
        { address, role: isSigner ? upgradeRoleToSigner(role) : role },
        previousMetas,
      ),
    );
  }
  return [
    ...extraMetas,
    { address: hookProgram, role: AccountRole.READONLY },
    { address: list.address, role: AccountRole.READONLY },
  ];
}

/** The base fields of a token account right after its creation. */
function newTokenAccountData(
  mint: Address,
  owner: Address,
): ReadonlyUint8Array {
  return getTokenEncoder().encode({
    mint,
    owner,
    amount: 0n,
    delegate: null,
    state: AccountState.Initialized,
    isNative: null,
    delegatedAmount: 0n,
    closeAuthority: null,
    extensions: null,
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
