import {
  MAX_SQRT_PRICE,
  MAX_TICK_ID,
  MIN_SQRT_PRICE,
  MIN_TICK_ID,
} from "../constants";
import { PoolError } from "../errors";
import { bitLength, safeMul, tryCastI32, U128_MAX } from "./safe_math";

const LOG_B_2_X32 = 59543866431248n;
const BIT_PRECISION = 14;
const LOG_B_P_ERR_MARGIN_LOWER_X64 = 184467440737095516n;
const LOG_B_P_ERR_MARGIN_UPPER_X64 = 15793534762490258745n;

// find T to satisfy: getSqrtPriceFromTickId(T) ≤ p < getSqrtPriceFromTickId(T+1)
export function tickIdFromSqrtPrice(sqrtPrice: bigint): number {
  if (sqrtPrice < MIN_SQRT_PRICE || sqrtPrice > MAX_SQRT_PRICE) {
    throw PoolError.invalidParameters(
      "sqrtPrice must be in MIN_SQRT_PRICE..=MAX_SQRT_PRICE",
    );
  }

  const msb = bitLength(sqrtPrice) - 1;
  const log2pIntegerX32 = (BigInt(msb) - 64n) << 32n;

  let bit = 0x8000_0000_0000_0000n;
  let precision = 0;
  let log2pFractionX64 = 0n;

  let r =
    msb >= 64
      ? sqrtPrice >> BigInt(msb - 63)
      : (sqrtPrice << BigInt(63 - msb)) & U128_MAX;

  while (bit > 0n && precision < BIT_PRECISION) {
    r = (r * r) & U128_MAX;
    const isRMoreThanTwo = Number(r >> 127n);
    r >>= BigInt(63 + isRMoreThanTwo);
    log2pFractionX64 += bit * BigInt(isRMoreThanTwo);
    bit >>= 1n;
    precision += 1;
  }

  const log2pFractionX32 = log2pFractionX64 >> 32n;
  const log2pX32 = log2pIntegerX32 + log2pFractionX32;
  const logbpX64 = log2pX32 * LOG_B_2_X32;

  const tickLow = tryCastI32((logbpX64 - LOG_B_P_ERR_MARGIN_LOWER_X64) >> 64n);
  const tickHigh = tryCastI32((logbpX64 + LOG_B_P_ERR_MARGIN_UPPER_X64) >> 64n);

  if (tickLow === tickHigh) {
    return tickLow;
  }

  const actualHighPrice = getSqrtPriceFromTickId(tickHigh);
  if (actualHighPrice <= sqrtPrice) {
    return tickHigh;
  }
  return tickLow;
}

export function getSqrtPriceFromTickId(tickId: number): bigint {
  if (
    !Number.isInteger(tickId) ||
    tickId < MIN_TICK_ID ||
    tickId > MAX_TICK_ID
  ) {
    throw PoolError.invalidParameters(
      "tickId must be an integer in MIN_TICK_ID..=MAX_TICK_ID",
    );
  }
  if (tickId >= 0) {
    return getSqrtPricePositiveTick(tickId);
  }
  return getSqrtPriceNegativeTick(tickId);
}

function getSqrtPricePositiveTick(tick: number): bigint {
  let ratio =
    tick & 1 ? 79232123823359799118286999567n : 79228162514264337593543950336n;

  if (tick & 0x2) {
    ratio = mulShift96(ratio, 79236085330515764027303304731n);
  }
  if (tick < 0x4) {
    return ratio >> 32n;
  }
  if (tick & 0x4) {
    ratio = mulShift96(ratio, 79244008939048815603706035061n);
  }
  if (tick < 0x8) {
    return ratio >> 32n;
  }
  if (tick & 0x8) {
    ratio = mulShift96(ratio, 79259858533276714757314932305n);
  }
  if (tick < 0x10) {
    return ratio >> 32n;
  }
  if (tick & 0x10) {
    ratio = mulShift96(ratio, 79291567232598584799939703904n);
  }
  if (tick < 0x20) {
    return ratio >> 32n;
  }
  if (tick & 0x20) {
    ratio = mulShift96(ratio, 79355022692464371645785046466n);
  }
  if (tick < 0x40) {
    return ratio >> 32n;
  }
  if (tick & 0x40) {
    ratio = mulShift96(ratio, 79482085999252804386437311141n);
  }
  if (tick < 0x80) {
    return ratio >> 32n;
  }
  if (tick & 0x80) {
    ratio = mulShift96(ratio, 79736823300114093921829183326n);
  }
  if (tick < 0x100) {
    return ratio >> 32n;
  }
  if (tick & 0x100) {
    ratio = mulShift96(ratio, 80248749790819932309965073892n);
  }
  if (tick < 0x200) {
    return ratio >> 32n;
  }
  if (tick & 0x200) {
    ratio = mulShift96(ratio, 81282483887344747381513967011n);
  }
  if (tick < 0x400) {
    return ratio >> 32n;
  }
  if (tick & 0x400) {
    ratio = mulShift96(ratio, 83390072131320151908154831281n);
  }
  if (tick < 0x800) {
    return ratio >> 32n;
  }
  if (tick & 0x800) {
    ratio = mulShift96(ratio, 87770609709833776024991924138n);
  }
  if (tick < 0x1000) {
    return ratio >> 32n;
  }
  if (tick & 0x1000) {
    ratio = mulShift96(ratio, 97234110755111693312479820773n);
  }
  if (tick < 0x2000) {
    return ratio >> 32n;
  }
  if (tick & 0x2000) {
    ratio = mulShift96(ratio, 119332217159966728226237229890n);
  }
  if (tick < 0x4000) {
    return ratio >> 32n;
  }
  if (tick & 0x4000) {
    ratio = mulShift96(ratio, 179736315981702064433883588727n);
  }
  if (tick < 0x8000) {
    return ratio >> 32n;
  }
  if (tick & 0x8000) {
    ratio = mulShift96(ratio, 407748233172238350107850275304n);
  }
  if (tick < 0x10000) {
    return ratio >> 32n;
  }
  if (tick & 0x10000) {
    ratio = mulShift96(ratio, 2098478828474011932436660412517n);
  }
  if (tick < 0x20000) {
    return ratio >> 32n;
  }
  if (tick & 0x20000) {
    ratio = mulShift96(ratio, 55581415166113811149459800483533n);
  }
  if (tick < 0x40000) {
    return ratio >> 32n;
  }
  if (tick & 0x40000) {
    ratio = mulShift96(ratio, 38992368544603139932233054999993551n);
  }

  return ratio >> 32n;
}

function getSqrtPriceNegativeTick(tick: number): bigint {
  const absTick = Math.abs(tick);

  let ratio = absTick & 1 ? 18445821805675392311n : 18446744073709551616n;

  if (absTick & 0x2) {
    ratio = safeMul(ratio, 18444899583751176498n, U128_MAX) >> 64n;
  }
  if (absTick < 0x4) {
    return ratio;
  }
  if (absTick & 0x4) {
    ratio = safeMul(ratio, 18443055278223354162n, U128_MAX) >> 64n;
  }
  if (absTick < 0x8) {
    return ratio;
  }
  if (absTick & 0x8) {
    ratio = safeMul(ratio, 18439367220385604838n, U128_MAX) >> 64n;
  }
  if (absTick < 0x10) {
    return ratio;
  }
  if (absTick & 0x10) {
    ratio = safeMul(ratio, 18431993317065449817n, U128_MAX) >> 64n;
  }
  if (absTick < 0x20) {
    return ratio;
  }
  if (absTick & 0x20) {
    ratio = safeMul(ratio, 18417254355718160513n, U128_MAX) >> 64n;
  }
  if (absTick < 0x40) {
    return ratio;
  }
  if (absTick & 0x40) {
    ratio = safeMul(ratio, 18387811781193591352n, U128_MAX) >> 64n;
  }
  if (absTick < 0x80) {
    return ratio;
  }
  if (absTick & 0x80) {
    ratio = safeMul(ratio, 18329067761203520168n, U128_MAX) >> 64n;
  }
  if (absTick < 0x100) {
    return ratio;
  }
  if (absTick & 0x100) {
    ratio = safeMul(ratio, 18212142134806087854n, U128_MAX) >> 64n;
  }
  if (absTick < 0x200) {
    return ratio;
  }
  if (absTick & 0x200) {
    ratio = safeMul(ratio, 17980523815641551639n, U128_MAX) >> 64n;
  }
  if (absTick < 0x400) {
    return ratio;
  }
  if (absTick & 0x400) {
    ratio = safeMul(ratio, 17526086738831147013n, U128_MAX) >> 64n;
  }
  if (absTick < 0x800) {
    return ratio;
  }
  if (absTick & 0x800) {
    ratio = safeMul(ratio, 16651378430235024244n, U128_MAX) >> 64n;
  }
  if (absTick < 0x1000) {
    return ratio;
  }
  if (absTick & 0x1000) {
    ratio = safeMul(ratio, 15030750278693429944n, U128_MAX) >> 64n;
  }
  if (absTick < 0x2000) {
    return ratio;
  }
  if (absTick & 0x2000) {
    ratio = safeMul(ratio, 12247334978882834399n, U128_MAX) >> 64n;
  }
  if (absTick < 0x4000) {
    return ratio;
  }
  if (absTick & 0x4000) {
    ratio = safeMul(ratio, 8131365268884726200n, U128_MAX) >> 64n;
  }
  if (absTick < 0x8000) {
    return ratio;
  }
  if (absTick & 0x8000) {
    ratio = safeMul(ratio, 3584323654723342297n, U128_MAX) >> 64n;
  }
  if (absTick < 0x10000) {
    return ratio;
  }
  if (absTick & 0x10000) {
    ratio = safeMul(ratio, 696457651847595233n, U128_MAX) >> 64n;
  }
  if (absTick < 0x20000) {
    return ratio;
  }
  if (absTick & 0x20000) {
    ratio = safeMul(ratio, 26294789957452057n, U128_MAX) >> 64n;
  }
  if (absTick < 0x40000) {
    return ratio;
  }
  if (absTick & 0x40000) {
    ratio = safeMul(ratio, 37481735321082n, U128_MAX) >> 64n;
  }

  return ratio;
}

// The program's u128 limb version wraps, but never for ticks in
// 0..=MAX_TICK_ID, so the exact product gives the same result there.
function mulShift96(n0: bigint, n1: bigint): bigint {
  return (n0 * n1) >> 96n;
}
