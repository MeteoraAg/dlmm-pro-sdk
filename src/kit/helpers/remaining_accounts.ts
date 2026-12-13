import type { AccountMeta, Instruction } from "@solana/kit";
import { PoolError } from "../errors";
import { AccountsType, type RemainingAccountsInfo } from "../generated";

export type HookKey =
  | "transferHookX"
  | "transferHookY"
  | "transferHookReferral"
  | "transferHookReward";

const HOOK_ORDER: readonly HookKey[] = [
  "transferHookX",
  "transferHookY",
  "transferHookReferral",
  "transferHookReward",
];

const HOOK_TYPES = {
  transferHookX: AccountsType.TransferHookX,
  transferHookY: AccountsType.TransferHookY,
  transferHookReferral: AccountsType.TransferHookReferral,
  transferHookReward: AccountsType.TransferHookReward,
} as const;

export function remainingAccountsFromHooks(
  hooks: Partial<Record<HookKey, AccountMeta[]>>,
): {
  remainingAccountsInfo: RemainingAccountsInfo;
  remainingAccounts: AccountMeta[];
} {
  const slices: RemainingAccountsInfo["slices"] = [];
  const remainingAccounts: AccountMeta[] = [];

  for (const key of HOOK_ORDER) {
    const accounts = hooks[key];
    if (!accounts || accounts.length === 0) {
      continue;
    }
    if (accounts.length > 255) {
      throw PoolError.invalidRemainingAccountSlice();
    }
    slices.push({ accountsType: HOOK_TYPES[key], length: accounts.length });
    remainingAccounts.push(...accounts);
  }

  return {
    remainingAccountsInfo: { slices },
    remainingAccounts,
  };
}

/** The instruction with `remainingAccounts` after the accounts it names. */
export function withRemainingAccounts(
  instruction: Instruction,
  remainingAccounts: readonly AccountMeta[],
): Instruction {
  return {
    ...instruction,
    accounts: [...(instruction.accounts ?? []), ...remainingAccounts],
  };
}
