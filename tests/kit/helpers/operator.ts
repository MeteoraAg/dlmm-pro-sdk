/**
 * The SDK does not wrap operator instructions, so the suite builds them here.
 * `tests/fixtures/dlmm_pro.so` is built with the `local` feature, which drops
 * the hardcoded admin check so any wallet can create operators.
 */
import type { Address, KeyPairSigner } from "@solana/kit";
import type { LiteSVM } from "litesvm";
import {
  deriveDynamicConfig,
  deriveEventAuthority,
  deriveOperator,
  derivePoolAuthority,
  deriveStaticConfig,
  DLMM_PRO_PROGRAM_ADDRESS,
  getCreateDynamicConfigInstruction,
  getCreateOperatorAccountInstruction,
  getCreateStaticConfigInstruction,
  getInitializeCircuitBreakerInstruction,
  getSetCircuitBreakerInstruction,
  getSetPoolStatusInstruction,
  type DynamicConfigParameters,
  type NullableOptions,
  type OperatorPermission,
  type StaticConfigParameters,
} from "../../../src/kit";
import { permissionBitmask } from "../../../src/kit/helpers/permissions";
import { OPERATOR_PERMISSION_COUNT } from "./constants";
import { defaultStaticConfigArgs } from "./setup";
import { sendTransaction } from "./svm";

export async function createWhitelistOperator(
  svm: LiteSVM,
  admin: KeyPairSigner,
  whitelistedAddress: Address,
  permissions: OperatorPermission[],
): Promise<Address> {
  const operator = await deriveOperator(whitelistedAddress);
  await sendTransaction(
    svm,
    [
      getCreateOperatorAccountInstruction({
        operator,
        whitelistedAddress,
        signer: admin,
        payer: admin,
        permission: permissionBitmask(permissions, OPERATOR_PERMISSION_COUNT),
      }),
    ],
    admin,
  );
  return operator;
}

export async function createStaticConfig(
  svm: LiteSVM,
  operator: KeyPairSigner,
  payer: KeyPairSigner,
  index: bigint,
  parameters: NullableOptions<StaticConfigParameters> = defaultStaticConfigArgs(),
): Promise<Address> {
  const [config, operatorPda, eventAuthority] = await Promise.all([
    deriveStaticConfig(index),
    deriveOperator(operator.address),
    deriveEventAuthority(),
  ]);
  await sendTransaction(
    svm,
    [
      getCreateStaticConfigInstruction({
        config,
        operator: operatorPda,
        signer: operator,
        payer,
        eventAuthority,
        program: DLMM_PRO_PROGRAM_ADDRESS,
        index,
        configParameters: parameters,
      }),
    ],
    payer,
  );
  return config;
}

export async function createDynamicConfig(
  svm: LiteSVM,
  operator: KeyPairSigner,
  payer: KeyPairSigner,
  index: bigint,
  poolCreatorAuthority: Address,
  parameters: DynamicConfigParameters = {
    permission: 0n,
    partnerFeeBps: 0,
  },
): Promise<Address> {
  const [config, operatorPda, eventAuthority] = await Promise.all([
    deriveDynamicConfig(poolCreatorAuthority, index),
    deriveOperator(operator.address),
    deriveEventAuthority(),
  ]);
  await sendTransaction(
    svm,
    [
      getCreateDynamicConfigInstruction({
        config,
        operator: operatorPda,
        signer: operator,
        payer,
        poolCreatorAuthority,
        eventAuthority,
        program: DLMM_PRO_PROGRAM_ADDRESS,
        index,
        configParameters: parameters,
      }),
    ],
    payer,
  );
  return config;
}

export async function initializeCircuitBreaker(
  svm: LiteSVM,
  signer: KeyPairSigner,
): Promise<void> {
  const [poolAuthority, operator] = await Promise.all([
    derivePoolAuthority(),
    deriveOperator(signer.address),
  ]);
  await sendTransaction(
    svm,
    [
      getInitializeCircuitBreakerInstruction({
        poolAuthority,
        operator,
        signer,
        payer: signer,
      }),
    ],
    signer,
  );
}

export async function setCircuitBreaker(
  svm: LiteSVM,
  args: {
    signer: KeyPairSigner;
    disabledActions: bigint;
    expectedNonce: bigint;
  },
): Promise<void> {
  const [operator, eventAuthority] = await Promise.all([
    deriveOperator(args.signer.address),
    deriveEventAuthority(),
  ]);
  await sendTransaction(
    svm,
    [
      getSetCircuitBreakerInstruction({
        operator,
        signer: args.signer,
        eventAuthority,
        program: DLMM_PRO_PROGRAM_ADDRESS,
        disabledActions: args.disabledActions,
        expectedNonce: args.expectedNonce,
      }),
    ],
    args.signer,
  );
}

export async function setPoolStatus(
  svm: LiteSVM,
  args: {
    pool: Address;
    signer: KeyPairSigner;
    status: number;
  },
): Promise<void> {
  const [operator, eventAuthority] = await Promise.all([
    deriveOperator(args.signer.address),
    deriveEventAuthority(),
  ]);
  await sendTransaction(
    svm,
    [
      getSetPoolStatusInstruction({
        pool: args.pool,
        operator,
        signer: args.signer,
        eventAuthority,
        program: DLMM_PRO_PROGRAM_ADDRESS,
        status: args.status,
      }),
    ],
    args.signer,
  );
}
