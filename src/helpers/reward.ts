import {
  downScaleCeil,
  safeMul,
  tryCastU64,
  tryCastU128,
  U192_MAX,
} from "../math";
import { Rounding } from "../types";

export function calculateRewardAmount(
  timeDelta: bigint,
  emissionPerSecond: bigint,
  rounding: Rounding,
): bigint {
  tryCastU64(timeDelta);
  tryCastU128(emissionPerSecond);
  const prod = safeMul(timeDelta, emissionPerSecond, U192_MAX);
  const scaled =
    rounding === Rounding.Up ? downScaleCeil(prod, 64) : prod >> 64n;
  return tryCastU64(scaled);
}
