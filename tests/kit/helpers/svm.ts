import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  appendTransactionMessageInstructions,
  containsBytes,
  createTransactionMessage,
  generateKeyPairSigner,
  lamports,
  pipe,
  setTransactionMessageComputeUnitLimit,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  setTransactionMessageLoadedAccountsDataSizeLimit,
  signTransactionMessageWithSigners,
  type Address,
  type Decoder,
  type Instruction,
  type KeyPairSigner,
  type ReadonlyUint8Array,
  type TransactionSigner,
} from "@solana/kit";
import {
  FailedTransactionMetadata,
  LiteSVM,
  type TransactionMetadata,
} from "litesvm";
import {
  ACCESS_REGISTRY_PROGRAM_ADDRESS,
  DLMM_PRO_PROGRAM_ADDRESS,
} from "../../../src/kit";

const helpersDir = path.dirname(fileURLToPath(import.meta.url));
const LAMPORTS_PER_SOL = 1_000_000_000n;

// tests/fixtures/dlmm_pro.so: dlmm-pro release 0.2.0 (a869c2f), built with `--features local`.
function programSoPath(
  environmentVariable: string,
  fixtureName: string,
): string {
  const soPath =
    process.env[environmentVariable] ??
    path.resolve(helpersDir, `../../fixtures/${fixtureName}`);

  if (!fs.existsSync(soPath)) {
    throw new Error(
      `Program binary not found at ${soPath}. Set ${environmentVariable} to a built program binary.`,
    );
  }

  return soPath;
}

export function initializeSVM(): LiteSVM {
  const svm = new LiteSVM();
  svm.addProgramFromFile(
    DLMM_PRO_PROGRAM_ADDRESS,
    programSoPath("DLMM_PRO_SO_PATH", "dlmm_pro.so"),
  );
  // access-registry d542263, built with `--features local`. It owns TokenBadge,
  // which `OnlyY` pool creation requires.
  svm.addProgramFromFile(
    ACCESS_REGISTRY_PROGRAM_ADDRESS,
    programSoPath("ACCESS_REGISTRY_SO_PATH", "access_registry.so"),
  );
  return svm;
}

export async function createAndFundWallet(
  svm: LiteSVM,
): Promise<KeyPairSigner> {
  const wallet = await generateKeyPairSigner();
  svm.airdrop(wallet.address, lamports(1000n * LAMPORTS_PER_SOL));
  return wallet;
}

/**
 * Sends `instructions` as one v1 transaction, signed by `payer` and by every
 * signer the instructions carry.
 */
export async function sendTransaction(
  svm: LiteSVM,
  instructions: readonly Instruction[],
  payer: TransactionSigner,
): Promise<TransactionMetadata> {
  const message = pipe(
    createTransactionMessage({ version: 1 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        { blockhash: svm.latestBlockhash(), lastValidBlockHeight: 0n },
        m,
      ),
    (m) => setTransactionMessageComputeUnitLimit(1_400_000, m),
    (m) =>
      setTransactionMessageLoadedAccountsDataSizeLimit(64 * 1024 * 1024, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const result = svm.sendTransaction(
    await signTransactionMessageWithSigners(message),
  );
  svm.expireBlockhash();

  if (result instanceof FailedTransactionMetadata) {
    throw new Error(result.meta().prettyLogs());
  }
  return result;
}

// sha256("anchor:event")[..8], the prefix of every `emit_cpi!` instruction.
const EVENT_IX_TAG = new Uint8Array([228, 69, 165, 46, 81, 203, 154, 29]);

/** Decodes the `emit_cpi!` event with `discriminator` through its generated decoder. */
export function findEvent<T>(
  meta: TransactionMetadata,
  discriminator: ReadonlyUint8Array,
  decoder: Decoder<T>,
): T {
  for (const batch of meta.innerInstructions()) {
    for (const inner of batch) {
      const data = inner.instruction().data();
      if (
        containsBytes(data, EVENT_IX_TAG, 0) &&
        containsBytes(data, discriminator, EVENT_IX_TAG.length)
      ) {
        return decoder.decode(data, EVENT_IX_TAG.length);
      }
    }
  }
  throw new Error("event not emitted");
}

export async function sendTransactionExpectingError(
  svm: LiteSVM,
  instructions: readonly Instruction[],
  payer: TransactionSigner,
  message: string,
): Promise<void> {
  try {
    await sendTransaction(svm, instructions, payer);
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    if (text.includes(message)) {
      return;
    }
    throw error;
  }
  throw new Error(`expected transaction to fail with "${message}"`);
}

export function warpToTime(svm: LiteSVM, unixTimestamp: bigint): void {
  const clock = svm.getClock();
  clock.unixTimestamp = unixTimestamp;
  svm.setClock(clock);
}

export function accountExists(svm: LiteSVM, address: Address): boolean {
  const account = svm.getAccount(address);
  return account.exists && account.data.length > 0;
}
