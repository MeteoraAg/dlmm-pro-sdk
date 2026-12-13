import { PublicKey } from "@solana/web3.js";
import { getAddressDecoder, type Address } from "@solana/kit";
import BN from "bn.js";
import { describe, expect, it } from "vitest";
import * as legacy from "../../../src/activation";
import * as kit from "../../../src/kit/activation";
import {
  validateInitializePoolWithDynamicParameters as legacyValidate,
  validatePoolInitializationWithCollectFeeMode as legacyCollectFeeMode,
} from "../../../src/helpers/initialize_pool";
import {
  validateInitializePoolWithDynamicParameters as kitValidate,
  validatePoolInitializationWithCollectFeeMode as kitCollectFeeMode,
} from "../../../src/kit/helpers/initialize_pool";
import { PoolError } from "../../../src/errors";
import { PoolError as KitPoolError } from "../../../src/kit/errors";
import { encodeFixedBaseFeeData } from "../../../src/kit/base_fee";
import { createSvmConnection } from "../../helpers/connection";
import { LiteSVM } from "../../helpers/litesvm";
import { createSvmRpc } from "../helpers/rpc";
import { createRandom, expectParity, normalize } from "../helpers/parity";

const rng = createRandom(31);
const N = 400;
const U64 = (1n << 64n) - 1n;
const Q64 = 1n << 64n;
const addressDecoder = getAddressDecoder();
const DEFAULT = "11111111111111111111111111111111" as Address;

function toLegacy(value: unknown): unknown {
  if (typeof value === "bigint") {
    return new BN(value.toString());
  }
  if (typeof value === "string") {
    return new PublicKey(value);
  }
  if (value instanceof Uint8Array) {
    return Array.from(value);
  }
  if (Array.isArray(value)) {
    return value.map(toLegacy);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, field]) => [key, toLegacy(field)]),
    );
  }
  return value;
}

const randomAddress = (): Address =>
  addressDecoder.decode(Uint8Array.from({ length: 32 }, () => rng.int(0, 255)));
const bytes15 = () => Uint8Array.from({ length: 15 }, () => rng.int(0, 255));

function u40(): bigint {
  return rng.pick([
    0n,
    1n,
    (1n << 40n) - 1n,
    1n << 40n,
    rng.uint(40),
    rng.uint(41),
    rng.uint(64),
  ]);
}

function bondingBytes(): Uint8Array {
  const data = new Uint8Array(15);
  if (rng.int(0, 4) === 0) {
    data[0] = rng.int(0, 2);
  }
  if (rng.int(0, 6) === 0) {
    data[rng.int(1, 6)] = rng.int(1, 255);
  }
  const bps = rng.pick([
    0n,
    10_000n,
    10_001n,
    15_000n,
    rng.uint(20),
    rng.uint(64),
    U64,
  ]);
  for (let i = 0; i < 8; i++) {
    data[7 + i] = Number((bps >> BigInt(8 * i)) & 0xffn);
  }
  return data;
}

function timeBytes(point: bigint): Uint8Array {
  const data = new Uint8Array(15);
  for (const [offset, value] of [
    [0, point],
    [
      5,
      rng.pick([point, point + 1n, point - 1n < 0n ? 0n : point - 1n, u40()]),
    ],
    [10, rng.pick([point, point + 7n, u40()])],
  ] as const) {
    for (let i = 0; i < 5; i++) {
      data[offset + i] = Number((value >> BigInt(8 * i)) & 0xffn);
    }
  }
  return data;
}

function info(mode: number, data: Uint8Array) {
  return { activationMode: mode, data };
}

function randomInfo(currentPoint: bigint) {
  const kind = rng.int(0, 9);
  if (kind <= 2) {
    return info(0, rng.int(0, 5) === 0 ? bytes15() : new Uint8Array(15));
  }
  if (kind <= 5) {
    return info(1, bondingBytes());
  }
  if (kind <= 8) {
    const point =
      currentPoint +
      rng.pick([
        -1n,
        0n,
        1n,
        60n,
        2_592_000n,
        2_592_001n,
        6_480_000n,
        6_480_001n,
        rng.uint(24),
      ]);
    return info(2, timeBytes(point < 0n ? 0n : point));
  }
  return info(rng.pick([3, 4, 255]), rng.pick([bytes15(), new Uint8Array(14)]));
}

function randomContext(currentPoint: bigint) {
  return {
    activationPoint: rng.pick([
      currentPoint,
      currentPoint + 1n,
      currentPoint + 60n,
      0n,
      rng.uint(40),
    ]),
    currentPoint,
    activationType: rng.pick([0, 1, 0, 1, 7]),
    initSqrtPrice: rng.pick([
      Q64,
      Q64 * 3n,
      1n,
      rng.uint(64),
      rng.uint(96),
      (1n << 100n) + rng.uint(80),
    ]),
    tickSpacing: rng.pick([1, 5, 10, 60, 100, 1000, 0]),
    whitelistedAddLiquidity: rng.pick([DEFAULT, randomAddress()]),
  };
}

type Handler = {
  validateInitialize(context: unknown): void;
  canSwap(point: unknown): boolean;
  canAddLiquidity(point: unknown): boolean;
  canRemoveLiquidity(point: unknown): boolean;
};

const modes = [
  ["open", kit.ActivationOpenHandler, legacy.ActivationOpenHandler],
  [
    "bonding curve",
    kit.ActivationBondingCurveHandler,
    legacy.ActivationBondingCurveHandler,
  ],
  [
    "time based",
    kit.ActivationTimeBasedHandler,
    legacy.ActivationTimeBasedHandler,
  ],
] as const;

describe("activation handlers parity", () => {
  for (const [name, KitHandler, LegacyHandler] of modes) {
    it(`${name}: decode, validateInitialize and the can* methods`, () => {
      let decoded = 0;
      let valid = 0;
      for (let i = 0; i < N; i++) {
        const currentPoint = rng.pick([0n, 1_000n, 1_700_000_000n, U64 - 5n]);
        const index = [0, 1, 2][
          name === "open" ? 0 : name === "bonding curve" ? 1 : 2
        ];
        const activation = randomInfo(currentPoint);
        const infoParams =
          rng.int(0, 2) === 0 || activation.activationMode > 2
            ? activation
            : info(index, activation.data);
        const context = randomContext(currentPoint);
        const point = rng.pick([
          0n,
          5n,
          currentPoint,
          currentPoint + 100n,
          U64,
        ]);

        expectParity(
          () =>
            LegacyHandler.fromPoolActivationInfo(toLegacy(infoParams) as never),
          () => KitHandler.fromPoolActivationInfo(infoParams),
        );
        let legacyHandler: Handler;
        let kitHandler: Handler;
        try {
          legacyHandler = LegacyHandler.fromPoolActivationInfo(
            toLegacy(infoParams) as never,
          );
          kitHandler = KitHandler.fromPoolActivationInfo(infoParams);
        } catch {
          continue;
        }
        decoded++;
        expectParity(
          () => legacyHandler.validateInitialize(toLegacy(context)),
          () => kitHandler.validateInitialize(context),
        );
        try {
          kitHandler.validateInitialize(context);
          valid++;
        } catch {
          // counted as invalid
        }
        for (const method of [
          "canSwap",
          "canAddLiquidity",
          "canRemoveLiquidity",
        ] as const) {
          expectParity(
            () => legacyHandler[method](new BN(point.toString()) as never),
            () => kitHandler[method](point as never),
          );
        }
      }
      expect(decoded).toBeGreaterThan(N / 4);
      expect(valid).toBeGreaterThan(5);
    });
  }

  it("open parameters and the encoders", () => {
    expectParity(
      () => legacy.openActivationParameters(),
      () => kit.openActivationParameters(),
    );
    for (let i = 0; i < N; i++) {
      const bps = rng.pick([0n, 1n, 10_001n, rng.uint(64), U64, U64 + 1n, -1n]);
      expectParity(
        () =>
          legacy.bondingCurveActivationParameters({
            targetIncreaseBps: new BN(bps.toString()),
          }),
        () => kit.bondingCurveActivationParameters({ targetIncreaseBps: bps }),
      );
      const n = Number(bps > U64 || bps < 0n ? 5n : bps);
      expectParity(
        () => legacy.encodeBondingCurveActivationData({ targetIncreaseBps: n }),
        () => kit.encodeBondingCurveActivationData({ targetIncreaseBps: n }),
      );
      expectParity(
        () =>
          legacy.encodeBondingCurveActivationData({
            targetIncreaseBps: n + 0.5,
          }),
        () =>
          kit.encodeBondingCurveActivationData({ targetIncreaseBps: n + 0.5 }),
      );
      const params = {
        swapPoint:
          u40() * BigInt(rng.int(0, 1)) + u40() * BigInt(rng.int(0, 1)),
        addLiquidityPoint: u40(),
        removeLiquidityPoint: rng.pick([u40(), -1n]),
      };
      expectParity(
        () => legacy.timeBasedActivationParameters(toLegacy(params) as never),
        () => kit.timeBasedActivationParameters(params),
      );
      expectParity(
        () => legacy.encodeTimeBasedActivationData(toLegacy(params) as never),
        () => kit.encodeTimeBasedActivationData(params),
      );
    }
  });

  it("decode functions on random and wrong-length data", () => {
    for (let i = 0; i < N; i++) {
      const data =
        rng.int(0, 5) === 0
          ? new Uint8Array(rng.int(0, 20)).fill(rng.int(0, 255))
          : bytes15();
      const params = info(rng.int(0, 3), data);
      expectParity(
        () => legacy.decodePodAlignedActivationOpen(toLegacy(params) as never),
        () => kit.decodePodAlignedActivationOpen(params),
      );
      expectParity(
        () =>
          legacy.decodePodAlignedActivationBondingCurve(
            toLegacy(params) as never,
          ),
        () => kit.decodePodAlignedActivationBondingCurve(params),
      );
      expectParity(
        () =>
          legacy.decodePodAlignedActivationTimeBased(toLegacy(params) as never),
        () => kit.decodePodAlignedActivationTimeBased(params),
      );
    }
  });
});

describe("activation index parity", () => {
  it("getCurrentPoint", () => {
    for (let i = 0; i < N; i++) {
      const type = rng.pick([0, 1, 2, 255, rng.int(0, 255)]);
      const slot = rng.uint(64);
      const timestamp = rng.uint(40);
      expectParity(
        () =>
          legacy.getCurrentPoint(
            type,
            new BN(slot.toString()),
            new BN(timestamp.toString()),
          ),
        () => kit.getCurrentPoint(type, slot, timestamp),
      );
    }
  });

  it("getActivationHandler", () => {
    for (let i = 0; i < N; i++) {
      const params = randomInfo(1_000n);
      expectParity(
        () => legacy.getActivationHandler(toLegacy(params) as never),
        () => kit.getActivationHandler(params),
      );
    }
  });

  it("validateActivationCombination", () => {
    let valid = 0;
    for (let i = 0; i < N; i++) {
      const combination = Array.from(
        { length: rng.pick([0, 1, 2, 2, 2, 3]) },
        () => rng.pick([0, 1, 2, 2]),
      );
      const point = rng.pick([0n, 5n, U64]);
      const other = rng.pick([point, point, 7n]);
      expectParity(
        () =>
          legacy.validateActivationCombination(
            combination,
            new BN(point.toString()),
            new BN(other.toString()),
          ),
        () => kit.validateActivationCombination(combination, point, other),
      );
      try {
        kit.validateActivationCombination(combination, point, other);
        valid++;
      } catch {
        // counted as invalid
      }
    }
    expect(valid).toBeGreaterThan(20);
  });
});

function outcome(error: unknown): unknown {
  return error instanceof PoolError || error instanceof KitPoolError
    ? { code: error.code, message: error.message }
    : { threw: true };
}

async function settle(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return { value: normalize(await run()) };
  } catch (error) {
    return outcome(error);
  }
}

describe("initialize pool parity", () => {
  const svm = new LiteSVM();
  const clock = svm.getClock();
  clock.slot = 123_456n;
  clock.unixTimestamp = 1_700_000_000n;
  svm.setClock(clock);
  const connection = createSvmConnection(svm);
  const rpc = createSvmRpc((svm as unknown as { inner: never }).inner);

  it("getCurrentPointNumber reads the same clock", async () => {
    for (const type of [0, 1, 2, 9]) {
      expect(await settle(() => kit.getCurrentPointNumber(rpc, type))).toEqual(
        await settle(() => legacy.getCurrentPointNumber(connection, type)),
      );
    }
    expect(await kit.getCurrentPointNumber(rpc, 0)).toBe(123_456n);
    expect(await kit.getCurrentPointNumber(rpc, 1)).toBe(1_700_000_000n);
  });

  function poolFees() {
    const feeNumerator = rng.pick([1_000_000, 500_000_000, 990_000_000, 0, 5]);
    const dynamic = rng.pick([
      null,
      null,
      {
        maxVolatilityAccumulator: 350_000,
        variableFeeControl: 2_000_000,
        filterPeriod: 30,
        decayPeriod: 600,
        reductionFactor: 5_000,
        minDeltaTickForSignificantSwap: 4,
      },
      {
        maxVolatilityAccumulator: 350_000,
        variableFeeControl: 2_000_000,
        filterPeriod: 600,
        decayPeriod: 30,
        reductionFactor: 5_000,
        minDeltaTickForSignificantSwap: 4,
      },
    ]);
    return {
      baseFeeParameter: {
        baseFeeMode: rng.pick([0, 0, 0, 9]),
        data: encodeFixedBaseFeeData(feeNumerator),
      },
      dynamicFeeParameter: dynamic,
    };
  }

  function validParameters() {
    const activationType = rng.pick([0, 1]);
    const currentPoint = activationType === 0 ? 123_456n : 1_700_000_000n;
    const swapPoint = currentPoint + rng.pick([0n, 1n, 60n]);
    const timeBased = rng.int(0, 1) === 0;
    const second = timeBased
      ? info(2, timeBytes(swapPoint))
      : rng.pick([info(0, new Uint8Array(15)), info(1, bondingBytes())]);
    return {
      poolFees: { ...poolFees(), dynamicFeeParameter: null },
      tickSpacing: rng.pick([1, 10, 100]),
      collectFeeMode: rng.pick([0, 1]),
      initialSqrtPrice: Q64,
      activationType,
      activationPoint: timeBased ? swapPoint : rng.pick([null, currentPoint]),
      extensions: rng.pick([0, 2]),
      poolActivation: {
        whitelistedSwap: DEFAULT,
        whitelistedAddLiquidity: randomAddress(),
        whitelistedRemoveLiquidity: DEFAULT,
        activations: [
          info(
            rng.pick([0, 0, 1]) === 1 ? 1 : 0,
            rng.pick([new Uint8Array(15), bondingBytes()]),
          ),
          second,
        ],
      },
    };
  }

  function parameters() {
    if (rng.int(0, 1) === 0) {
      return validParameters();
    }
    const currentSlot = 123_456n;
    const currentTimestamp = 1_700_000_000n;
    const activationType = rng.pick([0, 1, 1, 1, 5]);
    const currentPoint = activationType === 0 ? currentSlot : currentTimestamp;
    const activated = rng.int(0, 5) !== 0;
    const activations = [randomInfo(currentPoint), randomInfo(currentPoint)];
    if (rng.int(0, 1) === 0) {
      activations[0] = info(0, new Uint8Array(15));
    }
    if (rng.int(0, 1) === 0) {
      const swapPoint = currentPoint + rng.pick([0n, 1n, 60n, 5_000_000n]);
      activations[1] = info(2, timeBytes(swapPoint));
    }
    const first = activations[0];
    const swapPoint =
      activations[1].activationMode === 2
        ? BigInt(
            Array.from(activations[1].data.subarray(0, 5)).reduceRight(
              (acc, byte) => (acc << 8n) | BigInt(byte),
              0n,
            ),
          )
        : currentPoint;
    void first;
    return {
      poolFees: poolFees(),
      tickSpacing: rng.pick([1, 1, 10, 100, 0, 70_000]),
      collectFeeMode: rng.pick([0, 1, 1, 2]),
      initialSqrtPrice: rng.pick([
        Q64,
        Q64,
        Q64 * 2n,
        0n,
        4_295_048_016n,
        (1n << 100n) + 5n,
        1n << 128n,
      ]),
      activationType,
      activationPoint: rng.pick([null, swapPoint, swapPoint, 0n, U64 + 1n]),
      extensions: activated ? rng.pick([2, 2, 3]) : rng.pick([0, 1, 4, 255]),
      poolActivation: rng.pick([
        null,
        {
          whitelistedSwap: DEFAULT,
          whitelistedAddLiquidity: rng.pick([DEFAULT, randomAddress()]),
          whitelistedRemoveLiquidity: DEFAULT,
          activations,
        },
        {
          whitelistedSwap: DEFAULT,
          whitelistedAddLiquidity: randomAddress(),
          whitelistedRemoveLiquidity: DEFAULT,
          activations: activations.slice(0, 1),
        },
      ]),
    };
  }

  it("validateInitializePoolWithDynamicParameters", async () => {
    let valid = 0;
    for (let i = 0; i < N * 3; i++) {
      const params = parameters();
      const expected = await settle(() =>
        legacyValidate(connection, toLegacy(params) as never),
      );
      const actual = await settle(() => kitValidate(rpc, params as never));
      expect(actual).toEqual(expected);
      if ("value" in (actual as object)) {
        valid++;
      }
    }
    expect(valid).toBeGreaterThan(20);
  });

  it("validatePoolInitializationWithCollectFeeMode", () => {
    const usdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" as Address;
    const sol = "So11111111111111111111111111111111111111112" as Address;
    for (let i = 0; i < N; i++) {
      const mint = rng.pick([usdc, sol, randomAddress()]);
      const badge = rng.pick([undefined, null, randomAddress()]);
      const mode = rng.pick([0, 1, 2]);
      expectParity(
        () =>
          legacyCollectFeeMode(
            mode,
            new PublicKey(mint),
            badge === undefined || badge === null
              ? badge
              : new PublicKey(badge),
          ),
        () => kitCollectFeeMode(mode, mint, badge),
      );
    }
  });
});
