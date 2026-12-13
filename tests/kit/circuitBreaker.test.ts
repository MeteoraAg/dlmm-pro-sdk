import { lamports } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  ActionGroup,
  derivePoolAuthority,
  DlmmProClient,
  isActionEnabled,
  OperatorPermission,
} from "../../src/kit";
import {
  createFundedMarket,
  createSvmRpc,
  initializeCircuitBreaker,
  initializeStaticPool,
  initializeSVM,
  pushPrice,
  seedPoolLiquidity,
  setCircuitBreaker,
} from "./helpers";

describe("circuit breaker", () => {
  it("reads the action groups the program has disabled", async () => {
    const svm = initializeSVM();
    const client = new DlmmProClient(createSvmRpc(svm));
    const market = await createFundedMarket({
      svm,
      permissions: [
        OperatorPermission.CreateConfigKey,
        OperatorPermission.CircuitBreaker,
      ],
    });
    const pool = await initializeStaticPool(svm, client, market);

    expect(await client.state.fetchCircuitBreaker()).toBeNull();
    // With lamports the pool authority exists, as a system account.
    svm.airdrop(await derivePoolAuthority(), lamports(1_000_000n));
    expect(await client.state.fetchCircuitBreaker()).toBeNull();
    expect(isActionEnabled(null, ActionGroup.Swap)).toBe(true);

    await initializeCircuitBreaker(svm, market.operator);
    const initialized = await client.state.fetchCircuitBreaker();
    expect(initialized!.disabledActions).toBe(0n);
    expect(isActionEnabled(initialized, ActionGroup.Swap)).toBe(true);

    await setCircuitBreaker(svm, {
      signer: market.operator,
      disabledActions: 1n << BigInt(ActionGroup.Swap),
      expectedNonce: initialized!.nonce,
    });
    const circuitBreaker = await client.state.fetchCircuitBreaker();
    expect(isActionEnabled(circuitBreaker, ActionGroup.Swap)).toBe(false);
    expect(isActionEnabled(circuitBreaker, ActionGroup.AddLiquidity)).toBe(
      true,
    );

    // Adding liquidity still goes through; the swap does not.
    await seedPoolLiquidity(svm, client, market, pool);
    await expect(
      pushPrice(svm, client, market, pool, "up", 1_000n),
    ).rejects.toThrow("ActionDisabled");

    await setCircuitBreaker(svm, {
      signer: market.operator,
      disabledActions: 1n << BigInt(ActionGroup.AddLiquidity),
      expectedNonce: circuitBreaker!.nonce,
    });
    // The other way round: the swap goes through; adding liquidity does not.
    await pushPrice(svm, client, market, pool, "up", 1_000n);
    await expect(seedPoolLiquidity(svm, client, market, pool)).rejects.toThrow(
      "ActionDisabled",
    );
  });
});
