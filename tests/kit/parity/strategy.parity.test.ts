import { TOKEN_2022_PROGRAM_ID, unpackMint } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { getAddressDecoder, none, some } from "@solana/kit";
import { getMintEncoder } from "@solana-program/token-2022";
import { describe, it } from "vitest";
import {
  LIMIT_ORDER_MAX_TICK,
  MAX_LIQUIDITY_WEIGHT,
  MAX_TICK_ID,
  MIN_TICK_ID,
  POSITION_MAX_RANGE,
} from "../../../src/kit/constants";
import { I128_MAX, U64_MAX } from "../../../src/kit/math/safe_math";
import { getSqrtPriceFromTickId } from "../../../src/kit/math/tick_math";
import * as kit from "../../../src/kit/strategy";
import { StrategyType } from "../../../src/kit/types";
import * as legacy from "../../../src/strategy";
import {
  createRandom,
  expectParity,
  toBN,
  toMintAccount,
} from "../helpers/parity";

const random = createRandom(20260404);
const addressDecoder = getAddressDecoder();
const strategies = [
  StrategyType.Spot,
  StrategyType.Curve,
  StrategyType.BidAsk,
  StrategyType.Custom,
  StrategyType.Wave,
];

function makeMint(withFee: boolean) {
  const epoch = random.pick([0n, 1n, 5n, 100n]);
  const fee = () => ({
    epoch,
    maximumFee: random.pick([0n, 1n, 1000n, random.uint(40), U64_MAX]),
    transferFeeBasisPoints: random.pick([0, 1, 30, 100, 2500, 10000]),
  });
  const bytes = getMintEncoder().encode({
    mintAuthority: none(),
    supply: random.uint(64),
    decimals: random.int(0, 9),
    isInitialized: true,
    freezeAuthority: none(),
    extensions: withFee
      ? some([
          {
            __kind: "TransferFeeConfig",
            transferFeeConfigAuthority: addressDecoder.decode(
              new Uint8Array(32).fill(2),
            ),
            withdrawWithheldAuthority: addressDecoder.decode(
              new Uint8Array(32).fill(3),
            ),
            withheldAmount: 0n,
            olderTransferFee: {
              ...fee(),
              epoch: epoch === 0n ? 0n : epoch - 1n,
            },
            newerTransferFee: fee(),
          },
        ])
      : none(),
  });
  return {
    kit: toMintAccount(
      new PublicKey(new Uint8Array(32).fill(7)),
      Uint8Array.from(bytes),
    ),
    legacy: unpackMint(
      new PublicKey(new Uint8Array(32).fill(7)),
      {
        data: Buffer.from(bytes),
        owner: TOKEN_2022_PROGRAM_ID,
        executable: false,
        lamports: 1,
        rentEpoch: 0,
      },
      TOKEN_2022_PROGRAM_ID,
    ),
  };
}

const mintPool = [
  ...Array.from({ length: 40 }, () => makeMint(true)),
  ...Array.from({ length: 10 }, () => makeMint(false)),
];
const noMint = { kit: null, legacy: null };

function pickMint() {
  return random.int(0, 3) === 0 ? noMint : random.pick(mintPool);
}

const spacings = [1, 1, 2, 3, 5, 10, 10, 20, 50, 100, 250, 1000, 16384];

function spacing(): number {
  return random.int(0, 40) === 0
    ? random.pick([0, -1, 1.5, 16385, 100000])
    : random.pick(spacings);
}

type WeightArg = { tickId: number; weight: number }[];

type ShapeArgs = {
  strategy: StrategyType;
  minTickId: number;
  maxTickId: number;
  tickSpacing: number;
  currentTickId: number;
  weights?: WeightArg;
  layout?: number;
  maxRanges?: number;
};

function shapeArgs(maxColumns = 60): ShapeArgs {
  const tickSpacing = spacing();
  const columnCount = random.pick([
    1,
    2,
    3,
    random.int(1, 12),
    random.int(1, maxColumns),
    random.int(1, maxColumns),
    random.int(1, maxColumns),
    random.int(0, 4),
  ]);
  const limit = Math.max(1, Math.floor(MAX_TICK_ID / Math.max(tickSpacing, 1)));
  const lowIndex = random.pick([
    random.int(-30, 30),
    random.int(-limit, limit),
    -limit,
    limit - columnCount + 1,
    -random.int(0, columnCount),
  ]);
  const minTickId = lowIndex * tickSpacing + (random.int(0, 60) === 0 ? 1 : 0);
  const maxTickId = minTickId + (columnCount - 1) * tickSpacing;
  const span = Math.max(columnCount * tickSpacing, 1);
  const currentTickId = random.pick([
    minTickId + random.int(0, span),
    minTickId + random.int(0, span),
    minTickId + random.int(0, span),
    minTickId,
    maxTickId,
    maxTickId + tickSpacing,
    minTickId - random.int(0, 3 * span),
    maxTickId + random.int(0, 3 * span),
    random.int(MIN_TICK_ID, MAX_TICK_ID),
    0,
  ]);
  const strategy = random.pick(strategies);
  const args: ShapeArgs = {
    strategy,
    minTickId,
    maxTickId,
    tickSpacing,
    currentTickId,
  };
  if (strategy === StrategyType.Custom || random.int(0, 12) === 0) {
    const weights: WeightArg = [];
    const entries = random.pick([columnCount, columnCount, random.int(0, 6)]);
    const mode = random.int(0, 4);
    for (let i = 0; i < entries; i += 1) {
      weights.push({
        tickId:
          random.int(0, 30) === 0
            ? minTickId + random.int(0, 3 * span)
            : minTickId + i * tickSpacing,
        weight:
          mode === 0
            ? random.int(0, 3)
            : mode === 1
              ? random.int(0, 600)
              : mode === 2
                ? random.pick([0, 1, 255, 256, 1000, 1.5, -1])
                : random.int(0, 255),
      });
    }
    if (random.int(0, 2) === 0) {
      weights.sort(() => random.int(-1, 1));
    }
    args.weights = weights;
  }
  if (random.int(0, 1) === 0) {
    args.layout = random.pick([0, 1, 1, 0, 2, -1]);
  }
  if (random.int(0, 2) === 0) {
    args.maxRanges = random.pick([
      random.int(1, POSITION_MAX_RANGE),
      random.int(1, 10),
      random.int(1, 3),
      1,
      POSITION_MAX_RANGE,
      0,
      POSITION_MAX_RANGE + 1,
      1.5,
    ]);
  }
  return args;
}

const shapeCases: ShapeArgs[] = Array.from({ length: 1200 }, () => shapeArgs());
const wideCases: ShapeArgs[] = Array.from({ length: 60 }, () => shapeArgs(400));

function validShapes(): ReturnType<typeof legacy.buildLiquidityShape>[] {
  const out = [];
  for (const args of [...shapeCases, ...wideCases]) {
    try {
      out.push(legacy.buildLiquidityShape(args as never));
    } catch {
      // legacy rejects the input
    }
  }
  return out;
}

const shapes = validShapes();

describe("strategy parity: weights and layers", () => {
  it("toWeightsByStrategy", () => {
    for (const args of [...shapeCases, ...wideCases]) {
      expectParity(
        () => legacy.toWeightsByStrategy(args),
        () => kit.toWeightsByStrategy(args),
      );
    }
  });

  it("quantizeWeights", () => {
    for (let i = 0; i < 1000; i += 1) {
      const count = random.int(0, 40);
      const mode = random.int(0, 3);
      const weights = Array.from({ length: count }, (_, index) => ({
        tickId: index * 10 - 100,
        weight:
          mode === 0
            ? random.int(0, 20)
            : mode === 1
              ? random.int(0, 255)
              : mode === 2
                ? random.int(0, 3000)
                : random.pick([0, 1, 7, 100, 255, 256, 5000]),
      }));
      const levels = random.pick([
        random.int(1, 255),
        random.int(1, 10),
        0,
        1,
        255,
        256,
        1.5,
        -1,
        MAX_LIQUIDITY_WEIGHT,
      ]);
      expectParity(
        () => legacy.quantizeWeights(weights, levels),
        () => kit.quantizeWeights(weights, levels),
      );
    }
  });

  it("stackWeightLevels", () => {
    for (let i = 0; i < 1000; i += 1) {
      const tickSpacing = random.pick([1, 2, 10, 60]);
      const count = random.int(0, 40);
      const weights = Array.from({ length: count }, (_, index) => ({
        tickId:
          (random.int(0, 8) === 0 ? random.int(0, count + 3) : index) *
            tickSpacing -
          100,
        weight: random.pick([
          0,
          1,
          2,
          3,
          5,
          random.int(0, 12),
          random.int(0, 255),
        ]),
      }));
      if (random.int(0, 2) === 0) {
        weights.sort(() => random.int(-1, 1));
      }
      expectParity(
        () => legacy.stackWeightLevels(weights, tickSpacing),
        () => kit.stackWeightLevels(weights, tickSpacing),
      );
    }
    for (const shape of shapes) {
      const weights = shape.columns.map((column) => ({
        tickId: column.tickId,
        weight: column.weight,
      }));
      expectParity(
        () => legacy.stackWeightLevels(weights, shape.tickSpacing),
        () => kit.stackWeightLevels(weights, shape.tickSpacing),
      );
    }
  });
});

describe("strategy parity: ticks", () => {
  it("tickPrice and tickUiPrice", () => {
    const ticks = new Set<number>([
      MIN_TICK_ID - 1,
      MIN_TICK_ID,
      MIN_TICK_ID + 1,
      -1,
      0,
      1,
      MAX_TICK_ID - 1,
      MAX_TICK_ID,
      MAX_TICK_ID + 1,
      1.5,
      NaN,
    ]);
    for (let i = 0; i < 400; i += 1) {
      ticks.add(random.int(MIN_TICK_ID, MAX_TICK_ID));
      ticks.add(random.int(-5000, 5000));
    }
    for (const tick of ticks) {
      expectParity(
        () => legacy.tickPrice(tick),
        () => kit.tickPrice(tick),
      );
      const decimalsX = random.int(0, 12);
      const decimalsY = random.int(0, 12);
      expectParity(
        () => legacy.tickUiPrice(tick, decimalsX, decimalsY),
        () => kit.tickUiPrice(tick, decimalsX, decimalsY),
      );
    }
  });

  it("relativeTickFromSlippage", () => {
    for (let i = 0; i < 1200; i += 1) {
      const tickSpacing = spacing();
      const args = {
        currentTickId: random.pick([
          random.int(-2_147_483_648, 2_147_483_647),
          random.int(MIN_TICK_ID, MAX_TICK_ID),
          random.int(-100, 100),
          -2_147_483_648,
          2_147_483_647,
          2_147_483_648,
          -2_147_483_649,
          1.5,
        ]),
        tickSpacing,
        slippageTicks: random.pick([
          0,
          tickSpacing,
          tickSpacing * random.int(0, 50),
          tickSpacing * random.int(0, 50),
          tickSpacing * random.int(0, 50),
          tickSpacing * random.int(0, 5000),
          tickSpacing * random.int(0, 50),
          tickSpacing * random.int(0, 50),
          random.int(0, 1000),
          -tickSpacing,
          tickSpacing + 1,
          2_147_483_647,
          tickSpacing * Math.floor(2_147_483_647 / Math.max(tickSpacing, 1)),
          1.5,
          NaN,
        ]),
      };
      expectParity(
        () => legacy.relativeTickFromSlippage(args),
        () => kit.relativeTickFromSlippage(args),
      );
    }
  });
});

describe("strategy parity: shapes", () => {
  it("buildLiquidityShape", () => {
    for (const args of [...shapeCases, ...wideCases]) {
      expectParity(
        () => legacy.buildLiquidityShape(args as never),
        () => kit.buildLiquidityShape(args as never),
      );
    }
    for (const strategy of strategies) {
      for (const layout of [0, 1]) {
        for (const tickSpacing of [1, 10, 100]) {
          for (const currentTickId of [-35, 0, 35, 1000, -1000]) {
            const args = {
              strategy,
              minTickId: -20 * tickSpacing,
              maxTickId: 20 * tickSpacing,
              tickSpacing,
              currentTickId,
              layout,
              weights: Array.from({ length: 41 }, (_, index) => ({
                tickId: (index - 20) * tickSpacing,
                weight: index % 7,
              })),
            };
            expectParity(
              () => legacy.buildLiquidityShape(args),
              () => kit.buildLiquidityShape(args),
            );
          }
        }
      }
    }
  });

  it("limitOrderTicksFromShape", () => {
    for (let i = 0; i < 2500; i += 1) {
      const shape = random.pick(shapes);
      const total = random.int(0, 1) === 0;
      const amount = random.pick([
        random.uint(40),
        random.uint(64),
        random.uint(20),
        1n,
        0n,
        -1n,
        U64_MAX,
        U64_MAX / 3n,
        random.uint(64) / 10n,
      ]);
      const args = {
        shape,
        side: random.pick(["bid", "ask"] as const),
        relative: random.pick([undefined, true, false]),
        includeActiveTick: random.pick([undefined, true, false]),
      };
      const both = random.int(0, 30) === 0;
      const neither = random.int(0, 30) === 0;
      const legacyArgs = {
        ...args,
        ...(both || (!neither && !total) ? { unitAmount: toBN(amount) } : {}),
        ...(both || (!neither && total) ? { totalAmount: toBN(amount) } : {}),
      };
      const kitArgs = {
        ...args,
        ...(both || (!neither && !total) ? { unitAmount: amount } : {}),
        ...(both || (!neither && total) ? { totalAmount: amount } : {}),
      };
      expectParity(
        () => legacy.limitOrderTicksFromShape(legacyArgs),
        () => kit.limitOrderTicksFromShape(kitArgs),
      );
    }
    const wide = shapes.filter((shape) => shape.columns.length > 20);
    for (const shape of wide.slice(0, 40)) {
      for (const side of ["bid", "ask"] as const) {
        const args = { shape, side, includeActiveTick: true };
        expectParity(
          () =>
            legacy.limitOrderTicksFromShape({
              ...args,
              unitAmount: toBN(1000n),
            }),
          () => kit.limitOrderTicksFromShape({ ...args, unitAmount: 1000n }),
        );
      }
    }
    for (const shape of shapes.slice(0, 40)) {
      const weightless = {
        ...shape,
        columns: shape.columns.map((column) => ({ ...column, weight: 0 })),
      };
      for (const side of ["bid", "ask"] as const) {
        const args = { shape: weightless, side, includeActiveTick: true };
        expectParity(
          () =>
            legacy.limitOrderTicksFromShape({
              ...args,
              totalAmount: toBN(1000n),
            }),
          () => kit.limitOrderTicksFromShape({ ...args, totalAmount: 1000n }),
        );
      }
    }
    for (const side of ["bid", "ask"] as const) {
      const shape = {
        ...shapes[0],
        columns: Array.from(
          { length: LIMIT_ORDER_MAX_TICK + 1 },
          (_, index) => ({
            ...shapes[0].columns[0],
            tickId: index * 10 - 4000,
            weight: 1,
          }),
        ),
        currentTickId: side === "bid" ? 1000 : -5000,
        tickSpacing: 10,
      };
      expectParity(
        () =>
          legacy.limitOrderTicksFromShape({
            shape,
            side,
            unitAmount: toBN(5n),
          }),
        () => kit.limitOrderTicksFromShape({ shape, side, unitAmount: 5n }),
      );
    }
  });
});

function sqrtAt(tick: number): bigint {
  const clamped = Math.max(MIN_TICK_ID, Math.min(MAX_TICK_ID, tick));
  const base = getSqrtPriceFromTickId(clamped);
  return random.int(0, 4) === 0 ? base + random.below(base >> 12n) : base;
}

function currentFor(shape: {
  ranges: { tickLowerId: number; tickUpperId: number }[];
  currentTickId: number;
}): number {
  const first = shape.ranges[0];
  const last = shape.ranges[shape.ranges.length - 1];
  return random.pick([
    shape.currentTickId,
    shape.currentTickId,
    first.tickLowerId - 1,
    first.tickLowerId,
    last.tickUpperId,
    last.tickUpperId - 1,
    random.int(first.tickLowerId, last.tickUpperId),
    random.int(first.tickLowerId, last.tickUpperId),
  ]);
}

const usableShapes = shapes.filter(
  (shape) => shape.ranges.length > 0 && shape.ranges.length <= 40,
);

describe("strategy parity: amounts", () => {
  it("amountsFromShape", () => {
    for (let i = 0; i < 1500; i += 1) {
      const shape = random.pick(usableShapes);
      const currentTickId = currentFor(shape);
      const args = {
        ranges: shape.ranges,
        currentTickId,
        currentSqrtPrice: sqrtAt(currentTickId),
        multiplier: random.pick([
          random.uint(40),
          random.uint(80),
          random.uint(100),
          random.uint(128),
          0n,
          1n,
          I128_MAX / 255n,
          I128_MAX / 255n + 1n,
          I128_MAX,
          I128_MAX + 1n,
        ]),
      };
      expectParity(
        () =>
          legacy.amountsFromShape({
            ...args,
            currentSqrtPrice: toBN(args.currentSqrtPrice),
            multiplier: toBN(args.multiplier),
          }),
        () => kit.amountsFromShape(args),
      );
    }
  });

  it("encodeAddLiquidityByWeight", () => {
    for (let i = 0; i < 1500; i += 1) {
      const shape = random.pick(shapes);
      const ranges =
        random.int(0, 20) === 0
          ? shape.ranges.map((range) => ({
              ...range,
              weight: random.pick([0, 256, range.weight, 1.5]),
            }))
          : shape.ranges;
      const count = ranges.length;
      const positionIndexes = random.pick([
        undefined,
        undefined,
        Array.from({ length: count }, (_, index) => index).sort(() =>
          random.int(-1, 1),
        ),
        Array.from({ length: count }, () => random.int(0, POSITION_MAX_RANGE)),
        Array.from({ length: count }, (_, index) => index * 2),
        Array.from({ length: count + 1 }, (_, index) => index),
      ]);
      const args = {
        ranges,
        positionIndexes,
        maxAmountX: random.pick([
          random.uint(64),
          0n,
          U64_MAX,
          U64_MAX + 1n,
          -1n,
        ]),
        maxAmountY: random.pick([random.uint(64), 0n, U64_MAX, U64_MAX + 1n]),
        multiplier: random.pick([
          random.uint(60),
          random.uint(120),
          1n,
          0n,
          I128_MAX / 255n,
          I128_MAX / 255n + 1n,
          I128_MAX,
          I128_MAX + 1n,
        ]),
        expectedLayoutVersion: random.pick([
          undefined,
          undefined,
          0,
          7,
          65535,
          65536,
          -1,
        ]),
      };
      expectParity(
        () =>
          legacy.encodeAddLiquidityByWeight({
            ...args,
            maxAmountX: toBN(args.maxAmountX),
            maxAmountY: toBN(args.maxAmountY),
            multiplier: toBN(args.multiplier),
          }),
        () => kit.encodeAddLiquidityByWeight(args),
      );
    }
  });

  it("multiplierFromAmounts", () => {
    for (let i = 0; i < 700; i += 1) {
      const shape = random.pick(usableShapes);
      const currentTickId = currentFor(shape);
      const mintX = pickMint();
      const mintY = pickMint();
      const amount = () =>
        random.pick([
          random.uint(64),
          random.uint(64),
          random.uint(48),
          random.uint(32),
          U64_MAX,
          0n,
          1n,
          -1n,
        ]);
      const args = {
        ranges: shape.ranges,
        tickSpacing: random.int(0, 30) === 0 ? spacing() : shape.tickSpacing,
        currentTickId,
        currentSqrtPrice: sqrtAt(currentTickId),
        amountX: amount(),
        amountY: amount(),
        epoch: random.pick([0n, 1n, 5n, 100n, 101n]),
      };
      expectParity(
        () =>
          legacy.multiplierFromAmounts({
            ...args,
            currentSqrtPrice: toBN(args.currentSqrtPrice),
            amountX: toBN(args.amountX),
            amountY: toBN(args.amountY),
            mintX: mintX.legacy,
            mintY: mintY.legacy,
          }),
        () =>
          kit.multiplierFromAmounts({
            ...args,
            mintX: mintX.kit,
            mintY: mintY.kit,
          }),
      );
    }
  });
});
