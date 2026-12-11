import { BN } from "@coral-xyz/anchor";
import { describe, expect, it } from "vitest";
import {
  ActionGroup,
  derivePoolAuthority,
  DlmmProClient,
  isActionEnabled,
  OperatorPermission,
} from "../src";
import {
  createFundedMarket,
  createSvmConnection,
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
    const connection = createSvmConnection(svm);
    const client = new DlmmProClient(connection);
    const market = await createFundedMarket({
      svm,
      client,
      permissions: [
        OperatorPermission.CreateConfigKey,
        OperatorPermission.CircuitBreaker,
      ],
    });
    const pool = await initializeStaticPool(svm, client, market);

    expect(await client.state.fetchCircuitBreaker()).toBeNull();
    // With lamports the pool authority exists, as a system account.
    svm.airdrop(derivePoolAuthority(), 1_000_000n);
    expect(await client.state.fetchCircuitBreaker()).toBeNull();
    expect(isActionEnabled(null, ActionGroup.Swap)).toBe(true);

    await initializeCircuitBreaker(svm, connection, market.operator);
    const initialized = await client.state.fetchCircuitBreaker();
    expect(initialized!.disabledActions.toString()).toBe("0");
    expect(isActionEnabled(initialized, ActionGroup.Swap)).toBe(true);

    await setCircuitBreaker(svm, connection, {
      signer: market.operator,
      disabledActions: new BN(1).shln(ActionGroup.Swap),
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
      pushPrice(svm, client, market, pool, "up", new BN(1_000)),
    ).rejects.toThrow("ActionDisabled");

    await setCircuitBreaker(svm, connection, {
      signer: market.operator,
      disabledActions: new BN(1).shln(ActionGroup.AddLiquidity),
      expectedNonce: circuitBreaker!.nonce,
    });
    // The other way round: the swap goes through; adding liquidity does not.
    await pushPrice(svm, client, market, pool, "up", new BN(1_000));
    await expect(seedPoolLiquidity(svm, client, market, pool)).rejects.toThrow(
      "ActionDisabled",
    );
  });
});
