import { PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, unpackMint } from "@solana/spl-token";
import { getAddressDecoder, some, none, type Account } from "@solana/kit";
import { getMintEncoder, type Mint } from "@solana-program/token-2022";
import BN from "bn.js";
import { describe, expect, it } from "vitest";
import { getTransferFeeConfig } from "@solana/spl-token";
import * as legacy from "../../../src/quote/transfer_fee";
import * as kit from "../../../src/kit/quote/transfer_fee";
import {
  createRandom,
  expectParity,
  toBN,
  toMintAccount,
} from "../helpers/parity";

const rng = createRandom(21);
const U64 = (1n << 64n) - 1n;
const addressDecoder = getAddressDecoder();

const bps = () =>
  rng.pick([0, 1, 30, 100, 2500, 9999, 10000, rng.int(0, 10000)]);
const maxFee = () =>
  rng.pick([0n, 1n, 5n, 1000n, rng.uint(40), rng.uint(64), U64, U64 - 1n]);
const amount = () =>
  rng.pick([
    0n,
    1n,
    2n,
    99n,
    10_000n,
    rng.uint(30),
    rng.uint(64),
    U64,
    U64 - 1n,
  ]);

function makeMints(count: number) {
  const out: {
    kit: Account<Mint>;
    legacy: ReturnType<typeof unpackMint>;
    epochs: bigint[];
  }[] = [];
  const encoder = getMintEncoder();
  for (let i = 0; i < count; i++) {
    const withFee = rng.int(0, 4) !== 0;
    const newerEpoch = rng.pick([0n, 1n, 100n, rng.uint(20), U64]);
    const bytes = encoder.encode({
      mintAuthority:
        rng.int(0, 1) === 1
          ? some(addressDecoder.decode(new Uint8Array(32).fill(1)))
          : none(),
      supply: rng.uint(64),
      decimals: rng.int(0, 9),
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
              withheldAmount: rng.uint(64),
              olderTransferFee: {
                epoch: newerEpoch === 0n ? 0n : newerEpoch - 1n,
                maximumFee: maxFee(),
                transferFeeBasisPoints: bps(),
              },
              newerTransferFee: {
                epoch: newerEpoch,
                maximumFee: maxFee(),
                transferFeeBasisPoints: bps(),
              },
            },
          ])
        : none(),
    });
    const mintAddress = new PublicKey(new Uint8Array(32).fill(7));
    const decoded = toMintAccount(mintAddress, Uint8Array.from(bytes));
    const mint = unpackMint(
      mintAddress,
      {
        data: Buffer.from(bytes),
        owner: TOKEN_2022_PROGRAM_ID,
        executable: false,
        lamports: 1,
        rentEpoch: 0,
      },
      TOKEN_2022_PROGRAM_ID,
    );
    out.push({ kit: decoded, legacy: mint, epochs: [newerEpoch] });
  }
  return out;
}

const mints = makeMints(60);

function epochsFor(newer: bigint): bigint[] {
  return [
    0n,
    newer === 0n ? 0n : newer - 1n,
    newer,
    newer === U64 ? U64 : newer + 1n,
    rng.uint(64),
    U64,
    -1n,
    U64 + 1n,
  ];
}

describe("transfer_fee parity", () => {
  it("decodes the same mints", () => {
    expect(mints.some((m) => getTransferFeeConfig(m.legacy) !== null)).toBe(
      true,
    );
    expect(mints.some((m) => m.kit.data.extensions.__option === "Some")).toBe(
      true,
    );
    expect(mints.some((m) => m.kit.data.extensions.__option === "None")).toBe(
      true,
    );
  });

  it("calculateTransferFeeExcludedAmount", () => {
    for (const mint of mints) {
      for (let i = 0; i < 40; i++) {
        const epoch = rng.pick(epochsFor(mint.epochs[0]));
        const value = amount();
        expectParity(
          () =>
            legacy.calculateTransferFeeExcludedAmount(
              mint.legacy,
              epoch,
              toBN(value),
            ),
          () => kit.calculateTransferFeeExcludedAmount(mint.kit, epoch, value),
        );
      }
    }
    for (const value of [0n, 5n, U64, U64 + 1n, -1n]) {
      expectParity(
        () =>
          legacy.calculateTransferFeeExcludedAmount(
            null,
            3n,
            new BN(value.toString()),
          ),
        () => kit.calculateTransferFeeExcludedAmount(null, 3n, value),
      );
      expectParity(
        () =>
          legacy.calculateTransferFeeExcludedAmount(
            undefined,
            3n,
            new BN(value.toString()),
          ),
        () => kit.calculateTransferFeeExcludedAmount(undefined, 3n, value),
      );
    }
  });

  it("calculateTransferFeeIncludedAmount and transferFeeIncludedAmountWithinU64", () => {
    for (const mint of mints) {
      for (let i = 0; i < 40; i++) {
        const epoch = rng.pick(epochsFor(mint.epochs[0]));
        const value = amount();
        expectParity(
          () =>
            legacy.calculateTransferFeeIncludedAmount(
              mint.legacy,
              epoch,
              toBN(value),
            ),
          () => kit.calculateTransferFeeIncludedAmount(mint.kit, epoch, value),
        );
        expectParity(
          () =>
            legacy.transferFeeIncludedAmountWithinU64(
              mint.legacy,
              epoch,
              toBN(value),
            ),
          () => kit.transferFeeIncludedAmountWithinU64(mint.kit, epoch, value),
        );
      }
    }
    for (const value of [0n, 5n, U64, U64 + 1n, -1n]) {
      expectParity(
        () =>
          legacy.calculateTransferFeeIncludedAmount(
            null,
            3n,
            new BN(value.toString()),
          ),
        () => kit.calculateTransferFeeIncludedAmount(null, 3n, value),
      );
      expectParity(
        () =>
          legacy.transferFeeIncludedAmountWithinU64(
            null,
            3n,
            new BN(value.toString()),
          ),
        () => kit.transferFeeIncludedAmountWithinU64(null, 3n, value),
      );
    }
  });
});
