import { PublicKey } from "@solana/web3.js";
import { getAddressDecoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import * as legacyCodec from "../../../src/helpers/codec";
import * as legacyLayouts from "../../../src/helpers/layouts";
import * as legacyPermissions from "../../../src/helpers/permissions";
import * as legacyFees from "../../../src/helpers/position_fees";
import * as legacyRemaining from "../../../src/helpers/remaining_accounts";
import * as legacyTick from "../../../src/helpers/tick_array";
import * as kitCodec from "../../../src/kit/helpers/codec";
import * as kitLayouts from "../../../src/kit/helpers/layouts";
import * as kitPermissions from "../../../src/kit/helpers/permissions";
import * as kitFees from "../../../src/kit/helpers/position_fees";
import * as kitRemaining from "../../../src/kit/helpers/remaining_accounts";
import * as kitTick from "../../../src/kit/helpers/tick_array";
import {
  AccountsType,
  getPoolSize,
  getPoolDecoder,
} from "../../../src/kit/generated";
import idl from "../../../src/idl/dlmm-pro/dlmm_pro.json";
import { createRandom, expectParity, toBN } from "../helpers/parity";

const N = 300;
const addressDecoder = getAddressDecoder();

function randomBytes(rng: ReturnType<typeof createRandom>, n: number) {
  return Uint8Array.from({ length: n }, () => rng.int(0, 255));
}

function randomAddress(rng: ReturnType<typeof createRandom>) {
  const bytes = randomBytes(rng, 32);
  return { legacy: new PublicKey(bytes), kit: addressDecoder.decode(bytes) };
}

async function settled<T>(run: () => Promise<T>): Promise<() => T> {
  try {
    const value = await run();
    return () => value;
  } catch (error) {
    return () => {
      throw error;
    };
  }
}

const discriminator = (name: string): number[] => {
  const account = idl.accounts.find((a) => a.name === name);
  if (!account) {
    throw new Error(name);
  }
  return account.discriminator;
};

describe("tick_array parity", () => {
  const rng = createRandom(1);
  const tickId = () =>
    rng.pick([
      rng.int(-450000, 450000),
      rng.int(-443636, 443636),
      -443636,
      443636,
      0,
      1.5,
      NaN,
    ]);
  const spacing = () =>
    rng.pick([rng.int(1, 256), rng.int(1, 256), 1, 256, 0, 257, -1, 2.5]);

  it("pure functions", () => {
    for (let i = 0; i < N; i++) {
      const id = tickId();
      const sp = spacing();
      expectParity(
        () => legacyTick.alignTickDown(id, sp),
        () => kitTick.alignTickDown(id, sp),
      );
      expectParity(
        () => legacyTick.isUsableTickId(id, sp),
        () => kitTick.isUsableTickId(id, sp),
      );
      expectParity(
        () => legacyTick.tickIndexFromId(id, sp),
        () => kitTick.tickIndexFromId(id, sp),
      );
      const index = rng.int(-1200, 1200);
      expectParity(
        () => legacyTick.overflowsDefaultTickArrayBitmap(index),
        () => kitTick.overflowsDefaultTickArrayBitmap(index),
      );
      const ids = Array.from({ length: rng.int(0, 6) }, tickId);
      expectParity(
        () => legacyTick.tickArrayIndexesForTickIds(ids, sp),
        () => kitTick.tickArrayIndexesForTickIds(ids, sp),
      );
    }
    for (const index of [-513, -512, -511, 0, 511, 512]) {
      expectParity(
        () => legacyTick.overflowsDefaultTickArrayBitmap(index),
        () => kitTick.overflowsDefaultTickArrayBitmap(index),
      );
    }
  });

  it("tickIdsInRange", () => {
    for (let i = 0; i < N; i++) {
      const sp = rng.pick([1, 2, 10, 64, 256, 3, 0]);
      const min = rng.pick([
        rng.int(-3000, 3000) * sp,
        -443636,
        rng.int(-450000, 450000),
      ]);
      const max = rng.pick([min + rng.int(-5, 400) * sp, min, 443636]);
      if (max - min > 2_000_000) {
        continue;
      }
      expectParity(
        () => legacyTick.tickIdsInRange(min, max, sp),
        () => kitTick.tickIdsInRange(min, max, sp),
      );
    }
  });

  it("validateTickRanges", () => {
    for (let i = 0; i < N; i++) {
      const sp = rng.pick([1, 5, 64, 256, 0]);
      const count = rng.pick([0, 1, 2, 5, 45, 46]);
      const ranges = Array.from({ length: count }, () => {
        const lower = rng.int(-1000, 1000) * sp;
        return {
          tickLowerId: rng.pick([lower, lower + 1]),
          tickUpperId: rng.pick([lower + rng.int(-1, 50) * sp, lower]),
        };
      });
      expectParity(
        () => legacyTick.validateTickRanges(ranges, sp),
        () => kitTick.validateTickRanges(ranges, sp),
      );
    }
  });

  it("tickArraysForRanges, tickArraysForTickIds, remaining accounts, extension", async () => {
    for (let i = 0; i < N; i++) {
      const pool = randomAddress(rng);
      const program = randomAddress(rng);
      const useProgram = rng.int(0, 1) === 1;
      const sp = rng.pick([1, 5, 64, 256, 0]);
      const ranges = Array.from({ length: rng.pick([0, 1, 3, 46]) }, () => {
        const lower = rng.int(-1500, 1500) * sp;
        return {
          tickLowerId: lower,
          tickUpperId: lower + rng.int(0, 40) * sp,
        };
      });
      const ids = Array.from({ length: rng.int(0, 8) }, tickId);
      const writable = rng.int(0, 1) === 1;

      let kit: () => unknown = await settled(() =>
        useProgram
          ? kitTick.tickArraysForRanges(pool.kit, ranges, sp, program.kit)
          : kitTick.tickArraysForRanges(pool.kit, ranges, sp),
      );
      expectParity(
        () =>
          useProgram
            ? legacyTick.tickArraysForRanges(
                pool.legacy,
                ranges,
                sp,
                program.legacy,
              )
            : legacyTick.tickArraysForRanges(pool.legacy, ranges, sp),
        kit,
      );

      kit = await settled(() =>
        kitTick.tickArraysForTickIds(pool.kit, ids, sp),
      );
      expectParity(
        () => legacyTick.tickArraysForTickIds(pool.legacy, ids, sp),
        kit,
      );

      kit = await settled(async () =>
        (
          await kitTick.tickArrayRemainingAccounts(
            pool.kit,
            ranges,
            sp,
            writable,
            useProgram ? program.kit : undefined,
          )
        ).map((meta) => ({
          address: meta.address,
          writable: meta.role === 1,
          signer: false,
        })),
      );
      expectParity(
        () =>
          legacyTick
            .tickArrayRemainingAccounts(
              pool.legacy,
              ranges,
              sp,
              writable,
              useProgram ? program.legacy : undefined,
            )
            .map((meta) => ({
              address: meta.pubkey,
              writable: meta.isWritable,
              signer: meta.isSigner,
            })),
        kit,
      );

      const flag = rng.pick([0, 1, 2]);
      const indexes = Array.from({ length: rng.int(0, 4) }, () =>
        rng.int(-1000, 1000),
      );
      kit = await settled(() =>
        kitTick.bitmapExtensionForTickArrays(pool.kit, flag, indexes),
      );
      expectParity(
        () =>
          legacyTick.bitmapExtensionForTickArrays(pool.legacy, flag, indexes),
        kit,
      );
    }
  });

  it("tickArrayMetas", () => {
    for (let i = 0; i < 50; i++) {
      const keys = Array.from({ length: rng.int(0, 4) }, () =>
        randomAddress(rng),
      );
      const writable = rng.int(0, 2);
      const flag = writable === 2 ? undefined : writable === 1;
      expectParity(
        () =>
          legacyTick
            .tickArrayMetas(
              keys.map((k) => k.legacy),
              flag,
            )
            .map((m) => ({
              address: m.pubkey,
              writable: m.isWritable,
              signer: m.isSigner,
            })),
        () =>
          kitTick
            .tickArrayMetas(
              keys.map((k) => k.kit),
              flag,
            )
            .map((m) => ({
              address: m.address,
              writable: m.role === 1,
              signer: false,
            })),
      );
    }
  });
});

describe("remaining_accounts parity", () => {
  const rng = createRandom(2);
  const keys = [
    "transferHookX",
    "transferHookY",
    "transferHookReferral",
    "transferHookReward",
  ] as const;
  const enumOf = {
    transferHookX: AccountsType.TransferHookX,
    transferHookY: AccountsType.TransferHookY,
    transferHookReferral: AccountsType.TransferHookReferral,
    transferHookReward: AccountsType.TransferHookReward,
  };

  it("remainingAccountsFromHooks", () => {
    for (let i = 0; i < N; i++) {
      const legacyHooks: Partial<
        Record<(typeof keys)[number], legacyAccountMeta[]>
      > = {};
      const kitHooks: Partial<Record<(typeof keys)[number], kitAccountMeta[]>> =
        {};
      for (const key of keys) {
        const length = rng.pick([undefined, 0, 1, 3, 255, 256]);
        if (length === undefined) {
          continue;
        }
        const metas = Array.from({ length }, () => {
          const a = randomAddress(rng);
          const writable = rng.int(0, 1) === 1;
          return { a, writable };
        });
        legacyHooks[key] = metas.map(({ a, writable }) => ({
          pubkey: a.legacy,
          isSigner: false,
          isWritable: writable,
        }));
        kitHooks[key] = metas.map(({ a, writable }) => ({
          address: a.kit,
          role: writable ? 1 : 0,
        })) as kitAccountMeta[];
      }
      expectParity(
        () => {
          const out = legacyRemaining.remainingAccountsFromHooks(legacyHooks);
          return {
            slices: out.remainingAccountsInfo.slices.map((s) => ({
              accountsType:
                enumOf[Object.keys(s.accountsType)[0] as keyof typeof enumOf],
              length: s.length,
            })),
            accounts: out.remainingAccounts.map((m) => ({
              address: m.pubkey,
              writable: m.isWritable,
            })),
          };
        },
        () => {
          const out = kitRemaining.remainingAccountsFromHooks(kitHooks);
          return {
            slices: out.remainingAccountsInfo.slices,
            accounts: out.remainingAccounts.map((m) => ({
              address: m.address,
              writable: m.role === 1,
            })),
          };
        },
      );
    }
  });
});

type legacyAccountMeta = {
  pubkey: PublicKey;
  isSigner: boolean;
  isWritable: boolean;
};
type kitAccountMeta = Parameters<
  typeof kitRemaining.remainingAccountsFromHooks
>[0][keyof Parameters<
  typeof kitRemaining.remainingAccountsFromHooks
>[0]] extends (infer M)[] | undefined
  ? M
  : never;

describe("permissions parity", () => {
  const rng = createRandom(3);
  it("constants", () => {
    expect(kitPermissions.MAX_POSITION_DELEGATE_PERMISSION).toBe(
      legacyPermissions.MAX_POSITION_DELEGATE_PERMISSION,
    );
    expect(kitPermissions.MAX_LIMIT_ORDER_DELEGATE_PERMISSION).toBe(
      legacyPermissions.MAX_LIMIT_ORDER_DELEGATE_PERMISSION,
    );
  });
  it("masks", () => {
    for (let i = 0; i < N; i++) {
      const flags = Array.from({ length: rng.int(0, 6) }, () =>
        rng.pick([0, 1, 2, 3, 4, 5, -1, 1.5, NaN, rng.int(0, 31)]),
      );
      const count = rng.int(0, 8);
      expectParity(
        () => legacyPermissions.permissionBitmask(flags, count),
        () => kitPermissions.permissionBitmask(flags, count),
      );
      expectParity(
        () => legacyPermissions.positionDelegatePermissionMask(flags),
        () => kitPermissions.positionDelegatePermissionMask(flags),
      );
      expectParity(
        () => legacyPermissions.limitOrderDelegatePermissionMask(flags),
        () => kitPermissions.limitOrderDelegatePermissionMask(flags),
      );
    }
  });
});

describe("position_fees parity", () => {
  const rng = createRandom(4);
  const U128 = (1n << 128n) - 1n;
  const big = () =>
    rng.pick([rng.uint(128), 0n, 1n, U128, U128 - 1n, rng.uint(64)]);
  const small = () => rng.pick([rng.uint(64), 0n, (1n << 64n) - 1n]);
  const tick = () => ({
    liquidityGross: rng.pick([0n, rng.uint(100), 1n]),
    feeGrowthOutsideX: big(),
    feeGrowthOutsideY: big(),
  });
  const bnTick = (t: ReturnType<typeof tick>) => ({
    liquidityGross: toBN(t.liquidityGross),
    feeGrowthOutsideX: toBN(t.feeGrowthOutsideX),
    feeGrowthOutsideY: toBN(t.feeGrowthOutsideY),
  });
  const position = () => ({
    unlockedLiquidity: rng.pick([rng.uint(100), big()]),
    permanentLockedLiquidity: rng.pick([rng.uint(100), 0n]),
    vestingLiquidity: rng.pick([rng.uint(100), 0n]),
    releasedVestingLiquidity: 0n,
    feeGrowthCheckpointX: big(),
    feeGrowthCheckpointY: big(),
    feePendingX: small(),
    feePendingY: small(),
    tickLowerId: 0,
    tickUpperId: 0,
  });
  const bnPosition = (p: ReturnType<typeof position>) => ({
    ...p,
    unlockedLiquidity: toBN(p.unlockedLiquidity),
    permanentLockedLiquidity: toBN(p.permanentLockedLiquidity),
    vestingLiquidity: toBN(p.vestingLiquidity),
    releasedVestingLiquidity: toBN(p.releasedVestingLiquidity),
    feeGrowthCheckpointX: toBN(p.feeGrowthCheckpointX),
    feeGrowthCheckpointY: toBN(p.feeGrowthCheckpointY),
    feePendingX: toBN(p.feePendingX),
    feePendingY: toBN(p.feePendingY),
  });

  it("positionTotalLiquidity, getFeeGrowthInside, getPendingFees", () => {
    for (let i = 0; i < N * 2; i++) {
      const p = position();
      expectParity(
        () => legacyFees.positionTotalLiquidity(bnPosition(p) as never),
        () => kitFees.positionTotalLiquidity(p),
      );
      const lower = tick();
      const upper = tick();
      const args = {
        tickCurrentId: rng.int(-5, 5),
        tickLowerId: rng.int(-5, 5),
        tickUpperId: rng.int(-5, 5),
        feeGrowthGlobalX: big(),
        feeGrowthGlobalY: big(),
      };
      expectParity(
        () =>
          legacyFees.getFeeGrowthInside({
            ...args,
            tickLower: bnTick(lower),
            tickUpper: bnTick(upper),
            feeGrowthGlobalX: toBN(args.feeGrowthGlobalX),
            feeGrowthGlobalY: toBN(args.feeGrowthGlobalY),
          }),
        () =>
          kitFees.getFeeGrowthInside({
            ...args,
            tickLower: lower,
            tickUpper: upper,
          }),
      );
      const inside = { feeGrowthInsideX: big(), feeGrowthInsideY: big() };
      expectParity(
        () =>
          legacyFees.getPendingFees(bnPosition(p) as never, {
            feeGrowthInsideX: toBN(inside.feeGrowthInsideX),
            feeGrowthInsideY: toBN(inside.feeGrowthInsideY),
          }),
        () => kitFees.getPendingFees(p, inside),
      );
    }
  });
});

describe("layouts and codec parity", () => {
  const rng = createRandom(5);
  const layoutPairs = [
    ["POOL_REWARD_INFO_LAYOUT"],
    ["POOL_REWARD_LAYOUT"],
    ["POOL_ACTIVATION_LAYOUT"],
    ["POSITION_LAYOUT"],
    ["POSITION_WITH_REWARD_LAYOUT"],
    ["TICK_LAYOUT"],
    ["TICK_WITH_REWARD_LAYOUT"],
    ["LIMIT_ORDER_DATA_LAYOUT"],
    ["OBSERVATION_LAYOUT"],
  ] as const;

  it("layout spans and decoding", () => {
    for (const [name] of layoutPairs) {
      const legacy = legacyLayouts[name];
      const kit = kitLayouts[name];
      expect(kit.fixedSize).toBe(legacy.span);
      for (let i = 0; i < 100; i++) {
        const bytes = randomBytes(rng, legacy.span + 5);
        const offset = rng.int(0, 5);
        expectParity(
          () => legacy.decode(Buffer.from(bytes), offset),
          () => kit.decode(bytes, offset),
        );
      }
    }
  });

  const seqCases = [
    [
      "PositionArray",
      144,
      legacyCodec.decodePositionsFromData,
      kitCodec.decodePositionsFromData,
      true,
    ],
    [
      "TickArray",
      64,
      legacyCodec.decodeTicksFromData,
      kitCodec.decodeTicksFromData,
      true,
    ],
    [
      "LimitOrder",
      144,
      legacyCodec.decodeLimitOrderDataFromData,
      kitCodec.decodeLimitOrderDataFromData,
      false,
    ],
    [
      "Oracle",
      56,
      legacyCodec.decodeObservationsFromData,
      kitCodec.decodeObservationsFromData,
      false,
    ],
  ] as const;

  it("decodeSeq based decoders", () => {
    for (const [name, header, legacyFn, kitFn, hasReward] of seqCases) {
      const elementSizes: Record<string, number[]> = {
        PositionArray: [
          legacyLayouts.POSITION_LAYOUT.span,
          legacyLayouts.POSITION_WITH_REWARD_LAYOUT.span,
        ],
        TickArray: [
          legacyLayouts.TICK_LAYOUT.span,
          legacyLayouts.TICK_WITH_REWARD_LAYOUT.span,
        ],
        LimitOrder: [legacyLayouts.LIMIT_ORDER_DATA_LAYOUT.span],
        Oracle: [legacyLayouts.OBSERVATION_LAYOUT.span],
      };
      for (let i = 0; i < N; i++) {
        const withReward = hasReward && rng.int(0, 1) === 1;
        const size = elementSizes[name][withReward ? 1 : 0];
        const count = rng.int(0, 4);
        const kind = rng.int(0, 5);
        let length = header + count * size;
        if (kind === 1) {
          length += rng.int(1, size - 1);
        } else if (kind === 2) {
          length = rng.int(0, header - 1);
        } else if (kind === 3) {
          length = rng.int(0, 7);
        }
        const bytes = randomBytes(rng, length);
        bytes.set(discriminator(name).slice(0, length), 0);
        if (kind === 4 && length > 0) {
          bytes[rng.int(0, Math.min(7, length - 1))] ^= 1 + rng.int(0, 254);
        }
        expectParity(
          () =>
            (legacyFn as (d: Buffer, w: boolean) => unknown)(
              Buffer.from(bytes),
              withReward,
            ),
          () =>
            (kitFn as (d: Uint8Array, w: boolean) => unknown)(
              bytes,
              withReward,
            ),
        );
      }
    }
  });

  it("decodePoolExtensionsFromData", () => {
    const poolSize = getPoolSize();
    const probe = new Uint8Array(poolSize);
    probe.set(discriminator("Pool"), 0);
    let extensionsOffset = -1;
    for (let i = 8; i < poolSize; i++) {
      const bytes = probe.slice();
      bytes[i] = 3;
      if (getPoolDecoder().decode(bytes).extensions === 3) {
        extensionsOffset = i;
        break;
      }
    }
    expect(extensionsOffset).toBeGreaterThan(8);

    const rewardSize = legacyLayouts.POOL_REWARD_LAYOUT.span;
    const activationSize = legacyLayouts.POOL_ACTIVATION_LAYOUT.span;
    for (let i = 0; i < N * 2; i++) {
      const extensions = rng.pick([0, 1, 2, 3, 3, 3, 4, 255]);
      const need =
        ((extensions & 1) !== 0 ? rewardSize : 0) +
        ((extensions & 2) !== 0 ? activationSize : 0);
      let length = poolSize + need + rng.pick([0, 0, 0, 1, 7, -1, -3]);
      const kind = rng.int(0, 9);
      if (kind === 0) {
        length = rng.int(0, poolSize - 1);
      }
      length = Math.max(0, length);
      const bytes = randomBytes(rng, length);
      bytes.set(discriminator("Pool").slice(0, length), 0);
      if (extensionsOffset < length) {
        bytes[extensionsOffset] = extensions;
      }
      if (kind === 1 && length > 0) {
        bytes[rng.int(0, Math.min(7, length - 1))] ^= 1 + rng.int(0, 254);
      }
      expectParity(
        () => legacyCodec.decodePoolExtensionsFromData(Buffer.from(bytes)),
        () => kitCodec.decodePoolExtensionsFromData(bytes),
      );
    }
  });

  it("isSupportExtension, encodePoolExtensions", () => {
    for (let i = 0; i < N; i++) {
      const extensions = rng.int(0, 255);
      const extension = rng.int(0, 1);
      expectParity(
        () => legacyCodec.isSupportExtension(extensions, extension),
        () => kitCodec.isSupportExtension(extensions, extension),
      );
      const list = Array.from({ length: rng.int(0, 4) }, () =>
        rng.pick([0, 1, 2, -1, 1.5, NaN]),
      );
      expectParity(
        () => legacyCodec.encodePoolExtensions(list),
        () => kitCodec.encodePoolExtensions(list),
      );
    }
  });

  it("isActionEnabled", () => {
    expectParity(
      () => legacyCodec.isActionEnabled(null, 0),
      () => kitCodec.isActionEnabled(null, 0),
    );
    for (let i = 0; i < N; i++) {
      const disabled = rng.uint(64);
      const action = rng.int(0, 10);
      expectParity(
        () =>
          legacyCodec.isActionEnabled(
            { disabledActions: toBN(disabled) } as never,
            action,
          ),
        () =>
          kitCodec.isActionEnabled(
            { disabledActions: disabled } as never,
            action,
          ),
      );
    }
  });
});
