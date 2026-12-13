import { describe, expect, it } from "vitest";
import { deriveOracle, DlmmProClient } from "../../src/kit";
import {
  createFundedMarket,
  createSvmRpc,
  initializeStaticPool,
  initializeSVM,
  pushPrice,
  seedPoolLiquidity,
  sendTransaction,
  warpToTime,
} from "./helpers";

describe("oracle", () => {
  const svm = initializeSVM();
  const client = new DlmmProClient(createSvmRpc(svm));

  it("grows the observation buffer and records samples after swaps", async () => {
    warpToTime(svm, 1_700_000_000n);

    const market = await createFundedMarket({ svm });
    const pool = await initializeStaticPool(svm, client, market);
    await seedPoolLiquidity(svm, client, market, pool);

    const oracle = await deriveOracle(pool);
    const header = await client.state.fetchOracle(oracle);
    expect(header.pool).toBe(pool);
    expect(header.idx).toBe(0);

    await pushPrice(svm, client, market, pool, "up", 5_000n);

    warpToTime(svm, 1_700_000_020n);
    await pushPrice(svm, client, market, pool, "down", 5_000n);

    const oracleSize = () => {
      const account = svm.getAccount(oracle);
      return account.exists ? account.data.length : 0;
    };
    const sizeBefore = oracleSize();
    const { instructions } = await client.pool.increaseOracleLength({
      pool,
      payer: market.payer,
      lengthToAdd: 4,
    });
    await sendTransaction(svm, instructions, market.payer);

    expect(oracleSize()).toBeGreaterThan(sizeBefore);

    const observations = await client.state.decodeObservations(oracle);
    expect(observations.length).toBe(5);
    expect(
      observations.some((sample) => sample.lastUpdatedTimestamp !== 0n),
    ).toBe(true);
  });
});
