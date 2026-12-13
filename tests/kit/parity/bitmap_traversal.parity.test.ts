import { PublicKey } from "@solana/web3.js";
import { getAddressDecoder } from "@solana/kit";
import { describe, it } from "vitest";
import {
  getNonZeroLiquidityNextIndex as legacyNext,
  tickArraysForSwap as legacySwap,
} from "../../../src/quote/bitmap_traversal";
import {
  getNonZeroLiquidityNextIndex as kitNext,
  tickArraysForSwap as kitSwap,
} from "../../../src/kit/quote/bitmap_traversal";
import { createRandom, expectParity, toBN } from "../helpers/parity";

const rng = createRandom(11);
const N = 600;

function limbs(count: number, density: "sparse" | "dense" | "empty"): bigint[] {
  return Array.from({ length: count }, () => {
    if (density === "empty") {
      return 0n;
    }
    if (density === "dense") {
      return rng.pick([rng.uint(64), (1n << 64n) - 1n, rng.uint(64)]);
    }
    return rng.int(0, 5) === 0 ? 1n << BigInt(rng.int(0, 63)) : 0n;
  });
}

function bitmaps() {
  const density = () => rng.pick(["sparse", "dense", "empty"] as const);
  const inline = limbs(16, density());
  const extension = {
    positiveBitmap: Array.from({ length: 6 }, () => limbs(8, density())),
    negativeBitmap: Array.from({ length: 6 }, () => limbs(8, density())),
  };
  return { inline, extension };
}

const bnExtension = (e: ReturnType<typeof bitmaps>["extension"]) => ({
  positiveBitmap: e.positiveBitmap.map((row) => row.map(toBN)),
  negativeBitmap: e.negativeBitmap.map((row) => row.map(toBN)),
});

describe("getNonZeroLiquidityNextIndex parity", () => {
  it("random bitmaps, both directions, with and without extension", () => {
    for (let i = 0; i < N * 3; i++) {
      const { inline, extension } = bitmaps();
      const initialized = rng.int(0, 1);
      const swapForY = rng.int(0, 1) === 1;
      const from = rng.pick([
        rng.int(-600, 600),
        rng.int(-3700, 3700),
        -512,
        511,
        512,
        -513,
        -3584,
        3583,
        3584,
        -3585,
      ]);
      const withExtension = rng.int(0, 4) !== 0;
      expectParity(
        () =>
          legacyNext(
            {
              tickCurrentId: 0,
              tickSpacing: 1,
              tickArrayBitmap: inline.map(toBN),
              isBitmapExtensionInitialized: initialized,
            } as never,
            swapForY,
            from,
            withExtension ? (bnExtension(extension) as never) : null,
          ),
        () =>
          kitNext(
            {
              tickCurrentId: 0,
              tickSpacing: 1,
              tickArrayBitmap: inline,
              isBitmapExtensionInitialized: initialized,
            },
            swapForY,
            from,
            withExtension ? extension : null,
          ),
      );
    }
  });
});

describe("tickArraysForSwap parity", () => {
  it("random pools", async () => {
    const decoder = getAddressDecoder();
    for (let i = 0; i < N; i++) {
      const { inline, extension } = bitmaps();
      const poolBytes = Uint8Array.from({ length: 32 }, () => rng.int(0, 255));
      const programBytes = Uint8Array.from({ length: 32 }, () =>
        rng.int(0, 255),
      );
      const tickSpacing = rng.pick([1, 2, 8, 64, 256, rng.int(1, 256), 0]);
      const tickCurrentId = rng.pick([
        rng.int(-443636, 443636),
        rng.int(-20000, 20000),
        0,
      ]);
      const initialized = rng.int(0, 1);
      const swapForY = rng.int(0, 1) === 1;
      const tickIdLimit = rng.pick([
        undefined,
        null,
        rng.int(-443636, 443636),
        tickCurrentId + rng.int(-5000, 5000),
        500000,
      ]);
      const maxTickArrays = rng.pick([undefined, 1, 2, 3, 5, 10, 70, 0, -1]);
      const withExtension = rng.int(0, 4) !== 0;
      const useProgram = rng.int(0, 1) === 1;

      let kit: () => unknown;
      try {
        const value = await kitSwap({
          pool: decoder.decode(poolBytes),
          poolState: {
            tickCurrentId,
            tickSpacing,
            tickArrayBitmap: inline,
            isBitmapExtensionInitialized: initialized,
          },
          extensionState: withExtension ? extension : undefined,
          swapForY,
          tickIdLimit,
          maxTickArrays,
          programAddress: useProgram ? decoder.decode(programBytes) : undefined,
        });
        kit = () => value;
      } catch (error) {
        kit = () => {
          throw error;
        };
      }
      expectParity(
        () =>
          legacySwap({
            pool: new PublicKey(poolBytes),
            poolState: {
              tickCurrentId,
              tickSpacing,
              tickArrayBitmap: inline.map(toBN),
              isBitmapExtensionInitialized: initialized,
            } as never,
            extensionState: withExtension
              ? (bnExtension(extension) as never)
              : undefined,
            swapForY,
            tickIdLimit,
            maxTickArrays,
            programId: useProgram ? new PublicKey(programBytes) : undefined,
          }),
        kit,
      );
    }
  });
});
