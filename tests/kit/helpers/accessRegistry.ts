/**
 * Test-only builders for the external access-registry program, which owns
 * TokenBadge. Creating registry operators and badges is not part of the
 * published client, so the LiteSVM suite builds those transactions here.
 *
 * `tests/fixtures/access_registry.so` is built from
 * https://github.com/MeteoraAg/access-registry with:
 *
 *   anchor build --ignore-keys -- --features local
 *
 * The `local` feature drops the hardcoded admin check so tests can create
 * operators, mirroring how dlmm-pro is built for tests.
 */
import {
  AccountRole,
  fixEncoderSize,
  getBytesEncoder,
  getStructEncoder,
  getU128Encoder,
  getU8Encoder,
  type AccountMeta,
  type AccountSignerMeta,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import type { LiteSVM } from "litesvm";
import {
  ACCESS_REGISTRY_PROGRAM_ADDRESS,
  AccessRegistryIDL,
  deriveOperator,
  deriveTokenBadge,
  type AccessRegistryOperatorPermission,
} from "../../../src/kit";
import { permissionBitmask } from "../../../src/kit/helpers/permissions";
import { ACCESS_REGISTRY_OPERATOR_PERMISSION_COUNT } from "./constants";
import { sendTransaction } from "./svm";

const MINT_SCORE = 0;

function discriminator(name: string): Uint8Array {
  const instruction = AccessRegistryIDL.instructions.find(
    (item) => item.name === name,
  );
  if (!instruction) {
    throw new Error(`access-registry instruction not found: ${name}`);
  }
  return new Uint8Array(instruction.discriminator);
}

function createAccessRegistryOperatorInstruction(args: {
  operator: Address;
  whitelistedAddress: Address;
  signer: KeyPairSigner;
  payer: KeyPairSigner;
  permission: number;
}): Instruction<string, readonly (AccountMeta | AccountSignerMeta)[]> {
  return {
    programAddress: ACCESS_REGISTRY_PROGRAM_ADDRESS,
    accounts: [
      { address: args.operator, role: AccountRole.WRITABLE },
      { address: args.whitelistedAddress, role: AccountRole.READONLY },
      {
        address: args.signer.address,
        role: AccountRole.READONLY_SIGNER,
        signer: args.signer,
      },
      {
        address: args.payer.address,
        role: AccountRole.WRITABLE_SIGNER,
        signer: args.payer,
      },
      { address: SYSTEM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
    ],
    data: getStructEncoder([
      ["discriminator", fixEncoderSize(getBytesEncoder(), 8)],
      ["permission", getU128Encoder()],
    ]).encode({
      discriminator: discriminator("create_operator_account"),
      permission: args.permission,
    }),
  };
}

function createTokenBadgeInstruction(args: {
  tokenBadge: Address;
  tokenMint: Address;
  operator: Address;
  signer: KeyPairSigner;
  payer: KeyPairSigner;
}): Instruction<string, readonly (AccountMeta | AccountSignerMeta)[]> {
  return {
    programAddress: ACCESS_REGISTRY_PROGRAM_ADDRESS,
    accounts: [
      { address: args.tokenBadge, role: AccountRole.WRITABLE },
      { address: args.tokenMint, role: AccountRole.READONLY },
      { address: args.operator, role: AccountRole.READONLY },
      {
        address: args.signer.address,
        role: AccountRole.READONLY_SIGNER,
        signer: args.signer,
      },
      {
        address: args.payer.address,
        role: AccountRole.WRITABLE_SIGNER,
        signer: args.payer,
      },
      { address: SYSTEM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
    ],
    data: getStructEncoder([
      ["discriminator", fixEncoderSize(getBytesEncoder(), 8)],
      ["mintScore", getU8Encoder()],
    ]).encode({
      discriminator: discriminator("create_token_badge"),
      mintScore: MINT_SCORE,
    }),
  };
}

export async function createAccessRegistryOperator(
  svm: LiteSVM,
  admin: KeyPairSigner,
  whitelistedAddress: Address,
  permissions: AccessRegistryOperatorPermission[],
): Promise<Address> {
  const operator = await deriveOperator(
    whitelistedAddress,
    ACCESS_REGISTRY_PROGRAM_ADDRESS,
  );
  await sendTransaction(
    svm,
    [
      createAccessRegistryOperatorInstruction({
        operator,
        whitelistedAddress,
        signer: admin,
        payer: admin,
        permission: permissionBitmask(
          permissions,
          ACCESS_REGISTRY_OPERATOR_PERMISSION_COUNT,
        ),
      }),
    ],
    admin,
  );
  return operator;
}

export async function createTokenBadge(
  svm: LiteSVM,
  args: {
    tokenMint: Address;
    signer: KeyPairSigner;
    payer: KeyPairSigner;
  },
): Promise<Address> {
  const [tokenBadge, operator] = await Promise.all([
    deriveTokenBadge(args.tokenMint),
    deriveOperator(args.signer.address, ACCESS_REGISTRY_PROGRAM_ADDRESS),
  ]);
  await sendTransaction(
    svm,
    [
      createTokenBadgeInstruction({
        tokenBadge,
        tokenMint: args.tokenMint,
        operator,
        signer: args.signer,
        payer: args.payer,
      }),
    ],
    args.payer,
  );
  return tokenBadge;
}
