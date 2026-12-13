import {
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type ReadonlyUint8Array,
} from "@solana/kit";
import {
  ACCESS_REGISTRY_PROGRAM_ADDRESS,
  DYNAMIC_CONFIG_PREFIX,
  EVENT_AUTHORITY_PREFIX,
  LAUNCH_POOL_PREFIX,
  LIMIT_ORDER_PREFIX,
  NUM_REWARDS,
  OPERATOR_PREFIX,
  ORACLE_PREFIX,
  POOL_AUTHORITY_PREFIX,
  POOL_PREFIX,
  POSITION_PREFIX,
  RESERVE_PREFIX,
  REWARD_VAULT_PREFIX,
  STATIC_CONFIG_PREFIX,
  TICK_ARRAY_BITMAP_EXTENSION_PREFIX,
  TICK_ARRAY_PREFIX,
  TOKEN_BADGE_PREFIX,
} from "../constants";
import { PoolError } from "../errors";
import { DLMM_PRO_PROGRAM_ADDRESS } from "../generated";
import { encodePodU64 } from "./pod";
import { assertI32, isIntegerIn } from "./validation";

const addressEncoder = getAddressEncoder();

async function derive(
  programAddress: Address,
  seeds: (ReadonlyUint8Array | string)[],
): Promise<Address> {
  const [address] = await getProgramDerivedAddress({ programAddress, seeds });
  return address;
}

function sortMints(a: Address, b: Address): [Address, Address] {
  const bytesA = addressEncoder.encode(a);
  const bytesB = addressEncoder.encode(b);
  const index = bytesA.findIndex((byte, i) => byte !== bytesB[i]);
  return index !== -1 && bytesA[index] > bytesB[index] ? [a, b] : [b, a];
}

export async function derivePoolAuthority(
  programAddress: Address = DLMM_PRO_PROGRAM_ADDRESS,
): Promise<Address> {
  return derive(programAddress, [POOL_AUTHORITY_PREFIX]);
}

/** The PDA Anchor signs the program's events with. */
export async function deriveEventAuthority(
  programAddress: Address = DLMM_PRO_PROGRAM_ADDRESS,
): Promise<Address> {
  return derive(programAddress, [EVENT_AUTHORITY_PREFIX]);
}

export async function deriveOperator(
  whitelistedAddress: Address,
  programAddress: Address = DLMM_PRO_PROGRAM_ADDRESS,
): Promise<Address> {
  return derive(programAddress, [
    OPERATOR_PREFIX,
    addressEncoder.encode(whitelistedAddress),
  ]);
}

export async function deriveStaticConfig(
  index: bigint | number,
  programAddress: Address = DLMM_PRO_PROGRAM_ADDRESS,
): Promise<Address> {
  return derive(programAddress, [
    STATIC_CONFIG_PREFIX,
    encodePodU64(index, "index"),
  ]);
}

export async function deriveDynamicConfig(
  poolCreatorAuthority: Address,
  index: bigint | number,
  programAddress: Address = DLMM_PRO_PROGRAM_ADDRESS,
): Promise<Address> {
  return derive(programAddress, [
    DYNAMIC_CONFIG_PREFIX,
    addressEncoder.encode(poolCreatorAuthority),
    encodePodU64(index, "index"),
  ]);
}

export async function deriveTokenBadge(
  tokenMint: Address,
  programAddress: Address = ACCESS_REGISTRY_PROGRAM_ADDRESS,
): Promise<Address> {
  return derive(programAddress, [
    TOKEN_BADGE_PREFIX,
    addressEncoder.encode(tokenMint),
  ]);
}

export async function derivePool(
  config: Address,
  tokenXMint: Address,
  tokenYMint: Address,
  programAddress: Address = DLMM_PRO_PROGRAM_ADDRESS,
): Promise<Address> {
  const [hi, lo] = sortMints(tokenXMint, tokenYMint);
  return derive(programAddress, [
    POOL_PREFIX,
    addressEncoder.encode(config),
    addressEncoder.encode(hi),
    addressEncoder.encode(lo),
  ]);
}

export async function deriveLaunchPool(
  tokenXMint: Address,
  tokenYMint: Address,
  programAddress: Address = DLMM_PRO_PROGRAM_ADDRESS,
): Promise<Address> {
  const [hi, lo] = sortMints(tokenXMint, tokenYMint);
  return derive(programAddress, [
    LAUNCH_POOL_PREFIX,
    addressEncoder.encode(hi),
    addressEncoder.encode(lo),
  ]);
}

export async function deriveOracle(
  pool: Address,
  programAddress: Address = DLMM_PRO_PROGRAM_ADDRESS,
): Promise<Address> {
  return derive(programAddress, [ORACLE_PREFIX, addressEncoder.encode(pool)]);
}

export async function deriveReserve(
  mint: Address,
  pool: Address,
  programAddress: Address = DLMM_PRO_PROGRAM_ADDRESS,
): Promise<Address> {
  return derive(programAddress, [
    RESERVE_PREFIX,
    addressEncoder.encode(mint),
    addressEncoder.encode(pool),
  ]);
}

export async function deriveTickArrayBitmapExtension(
  pool: Address,
  programAddress: Address = DLMM_PRO_PROGRAM_ADDRESS,
): Promise<Address> {
  return derive(programAddress, [
    TICK_ARRAY_BITMAP_EXTENSION_PREFIX,
    addressEncoder.encode(pool),
  ]);
}

export async function deriveTickArray(
  pool: Address,
  tickArrayIndex: number,
  programAddress: Address = DLMM_PRO_PROGRAM_ADDRESS,
): Promise<Address> {
  assertI32(tickArrayIndex, "tickArrayIndex");
  const index = new Uint8Array(4);
  new DataView(index.buffer).setInt32(0, tickArrayIndex, true);
  return derive(programAddress, [
    TICK_ARRAY_PREFIX,
    addressEncoder.encode(pool),
    index,
  ]);
}

export async function derivePosition(
  nftMint: Address,
  programAddress: Address = DLMM_PRO_PROGRAM_ADDRESS,
): Promise<Address> {
  return derive(programAddress, [
    POSITION_PREFIX,
    addressEncoder.encode(nftMint),
  ]);
}

export async function deriveLimitOrder(
  nftMint: Address,
  programAddress: Address = DLMM_PRO_PROGRAM_ADDRESS,
): Promise<Address> {
  return derive(programAddress, [
    LIMIT_ORDER_PREFIX,
    addressEncoder.encode(nftMint),
  ]);
}

function assertRewardIndex(rewardIndex: number): void {
  if (!isIntegerIn(rewardIndex, 0, NUM_REWARDS - 1)) {
    throw PoolError.invalidRewardIndex();
  }
}

// `reward_index` is a u8 seed: one byte.
export async function deriveRewardVault(
  pool: Address,
  rewardIndex: number,
  programAddress: Address = DLMM_PRO_PROGRAM_ADDRESS,
): Promise<Address> {
  assertRewardIndex(rewardIndex);
  return derive(programAddress, [
    REWARD_VAULT_PREFIX,
    addressEncoder.encode(pool),
    Uint8Array.of(rewardIndex),
  ]);
}
