import type { ReadonlyUint8Array } from "@solana/kit";
import { PoolError } from "../errors";
import { isUnsigned, U16_MAX, U32_MAX, U64_MAX } from "../math/safe_math";

function encodePodUint(
  value: bigint | number,
  name: string,
  byteLength: number,
  max: bigint,
): Uint8Array {
  if (typeof value === "number" && !Number.isSafeInteger(value)) {
    throw PoolError.invalidParameters(`${name} must be a safe integer`);
  }
  const unsigned = BigInt(value);
  if (!isUnsigned(unsigned, max)) {
    throw PoolError.invalidParameters(`${name} must be a u${byteLength * 8}`);
  }
  return Uint8Array.from({ length: byteLength }, (_, index) =>
    Number((unsigned >> BigInt(8 * index)) & 0xffn),
  );
}

export function encodePodU64(value: bigint | number, name: string): Uint8Array {
  return encodePodUint(value, name, 8, U64_MAX);
}

export function encodePodU32(value: bigint | number, name: string): Uint8Array {
  return encodePodUint(value, name, 4, U32_MAX);
}

export function encodePodU16(value: bigint | number, name: string): Uint8Array {
  return encodePodUint(value, name, 2, U16_MAX);
}

/** The little-endian unsigned integer in `bytes`. */
export function decodePodUint(bytes: ReadonlyUint8Array): bigint {
  return bytes.reduceRight((value, byte) => (value << 8n) | BigInt(byte), 0n);
}

export function toPodBytes(
  data: ReadonlyUint8Array,
  length: number,
): ReadonlyUint8Array {
  if (data.length !== length) {
    throw PoolError.invalidParameters(`data must have ${length} bytes`);
  }
  return data;
}
