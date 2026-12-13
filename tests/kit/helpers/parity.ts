import {
  address,
  createNoopSigner,
  isSignerRole,
  isWritableRole,
  lamports,
  type Account,
  type Address,
  type Instruction,
  type Rpc,
  type SolanaRpcApi,
  type TransactionSigner,
} from "@solana/kit";
import {
  decodeMint,
  TOKEN_2022_PROGRAM_ADDRESS,
  type Mint,
} from "@solana-program/token-2022";
import { PublicKey, type Transaction } from "@solana/web3.js";
import BN from "bn.js";
import type { LiteSVM as KitLiteSVM } from "litesvm";
import { expect } from "vitest";
import { PoolError } from "../../../src/errors";
import { PoolError as KitPoolError } from "../../../src/kit/errors";
import type { LiteSVM } from "../../helpers/litesvm";
import { createSvmRpc } from "./rpc";

/** A web3.js or Kit value in the one form both sides compare in. */
export function normalize(value: unknown): unknown {
  if (BN.isBN(value)) {
    return BigInt(value.toString());
  }
  if (value instanceof PublicKey) {
    return value.toBase58();
  }
  if (value instanceof Uint8Array) {
    return Array.from(value);
  }
  if (Array.isArray(value)) {
    return value.map(normalize);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, field]) => field !== undefined)
        .map(([key, field]) => [key, normalize(field)]),
    );
  }
  return value;
}

function outcome(run: () => unknown): unknown {
  try {
    return { value: normalize(run()) };
  } catch (error) {
    if (error instanceof PoolError || error instanceof KitPoolError) {
      return { code: error.code, message: error.message };
    }
    return { threw: true };
  }
}

/** Both implementations return the same value or fail the same way. */
export function expectParity(legacy: () => unknown, kit: () => unknown): void {
  expect(outcome(kit)).toEqual(outcome(legacy));
}

export function toBN(value: bigint): BN {
  return new BN(value.toString());
}

export function toAddress(key: PublicKey): Address {
  return address(key.toBase58());
}

/** The Token-2022 mint account at `mint` holding `data`. */
export function toMintAccount(
  mint: PublicKey,
  data: Uint8Array,
): Account<Mint> {
  return decodeMint({
    address: toAddress(mint),
    data,
    executable: false,
    lamports: lamports(1n),
    programAddress: TOKEN_2022_PROGRAM_ADDRESS,
    space: BigInt(data.length),
  });
}

/** A signer that only names its address: the instructions are compared, never signed. */
export function toSigner(key: PublicKey): TransactionSigner {
  return createNoopSigner(toAddress(key));
}

/** A Kit RPC over the bank of the legacy suite's `LiteSVM`. */
export function createLegacySvmRpc(svm: LiteSVM): Rpc<SolanaRpcApi> {
  return createSvmRpc((svm as unknown as { inner: KitLiteSVM }).inner);
}

function legacyInstructions(tx: Transaction): unknown {
  return tx.instructions.map((instruction) => ({
    program: instruction.programId.toBase58(),
    accounts: instruction.keys.map((key) => ({
      address: key.pubkey.toBase58(),
      isSigner: key.isSigner,
      isWritable: key.isWritable,
    })),
    data: Array.from(instruction.data),
  }));
}

function kitInstructions(instructions: readonly Instruction[]): unknown {
  return instructions.map((instruction) => ({
    program: instruction.programAddress,
    accounts: (instruction.accounts ?? []).map((account) => ({
      address: account.address,
      isSigner: isSignerRole(account.role),
      isWritable: isWritableRole(account.role),
    })),
    data: Array.from(instruction.data ?? []),
  }));
}

async function asyncOutcome(
  run: () => Promise<unknown>,
): Promise<
  { value: unknown } | { code: number; message: string } | { threw: true }
> {
  try {
    return { value: await run() };
  } catch (error) {
    if (error instanceof PoolError || error instanceof KitPoolError) {
      return { code: error.code, message: error.message };
    }
    return { threw: true };
  }
}

let resolved = 0;

/**
 * How many async parity cases resolved, not failed alike, since the last
 * call. A test asserts on it so that its cases cannot all pass by failing.
 */
export function takeResolved(): number {
  const count = resolved;
  resolved = 0;
  return count;
}

/** Both implementations resolve to the same value or fail the same way. */
export async function expectAsyncParity(
  legacy: () => Promise<unknown>,
  kit: () => Promise<unknown>,
): Promise<void> {
  const expected = await asyncOutcome(async () => normalize(await legacy()));
  expect(await asyncOutcome(async () => normalize(await kit()))).toEqual(
    expected,
  );
  if ("value" in expected) {
    resolved += 1;
  }
}

/**
 * Both builders return the same instructions, account for account and byte
 * for byte, with the same values next to them, or fail the same way.
 */
export function expectInstructionParity(
  legacy: () => Promise<{ tx: Transaction }>,
  kit: () => Promise<{ instructions: readonly Instruction[] }>,
): Promise<void> {
  return expectAsyncParity(
    async () => {
      const { tx, ...rest } = await legacy();
      return { instructions: legacyInstructions(tx), ...rest };
    },
    async () => {
      const { instructions, ...rest } = await kit();
      return { instructions: kitInstructions(instructions), ...rest };
    },
  );
}

/** A seeded generator, so a failing case can be replayed. */
export function createRandom(seed: number) {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const bits = (count: number): bigint => {
    let value = 0n;
    for (let done = 0; done < count; done += 32) {
      value = (value << 32n) | BigInt(Math.floor(next() * 4294967296));
    }
    return value & ((1n << BigInt(count)) - 1n);
  };
  return {
    /** An integer in `min..=max`. */
    int: (min: number, max: number): number =>
      min + Math.floor(next() * (max - min + 1)),
    /** An unsigned integer of up to `count` bits, with a random bit length. */
    uint: (count: number): bigint =>
      bits(count) >> BigInt(Math.floor(next() * count)),
    /** An integer in `0..=max`. */
    below: (max: bigint): bigint =>
      max === 0n ? 0n : bits(max.toString(2).length + 32) % (max + 1n),
    pick: <T>(items: readonly T[]): T =>
      items[Math.floor(next() * items.length)],
  };
}
