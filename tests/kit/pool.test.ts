import { beforeAll, describe, expect, it } from "vitest";
import {
  DlmmProClient,
  OperatorPermission,
  PoolErrorCode,
  PoolStatus,
} from "../../src/kit";
import { permissionBitmask } from "../../src/kit/helpers/permissions";
import { U64_MAX } from "../../src/kit/math";
import {
  createDynamicConfig,
  createFundedMarket,
  createSvmRpc,
  defaultDynamicPoolParameters,
  getOrCreateAssociatedTokenAccount,
  getTokenAmount,
  initializeStaticPool,
  initializeSVM,
  nextConfigIndex,
  OPERATOR_PERMISSION_COUNT,
  POOL_STATUS_COUNT,
  pushPrice,
  seedPoolLiquidity,
  sendTransaction,
  setPoolStatus,
  SQRT_PRICE_ONE,
  type Market,
} from "./helpers";

describe("pool", () => {
  const svm = initializeSVM();
  const client = new DlmmProClient(createSvmRpc(svm));
  const permissions = [
    OperatorPermission.CreateConfigKey,
    OperatorPermission.SetPoolStatus,
  ];

  let market: Market;

  beforeAll(async () => {
    market = await createFundedMarket({ svm, permissions });
  });

  it("claims partner fees to the partner's token accounts", async () => {
    const config = await createDynamicConfig(
      svm,
      market.operator,
      market.payer,
      nextConfigIndex(),
      market.creator.address,
      { permission: 0n, partnerFeeBps: 1_000 },
    );
    const { instructions, pool } =
      await client.pool.initializePoolWithDynamicConfig({
        config,
        poolCreatorAuthority: market.creator,
        tokenXMint: market.tokenXMint,
        tokenYMint: market.tokenYMint,
        creator: market.creator.address,
        payer: market.payer,
        parameters: defaultDynamicPoolParameters(SQRT_PRICE_ONE),
      });
    await sendTransaction(svm, instructions, market.payer);
    await seedPoolLiquidity(svm, client, market, pool);
    await pushPrice(svm, client, market, pool, "up", 1_000_000n);

    const { poolPartner } = await client.state.fetchPool(pool);
    expect(poolPartner.pendingFeeX).toBeGreaterThan(0n);
    expect(poolPartner.pendingFeeY).toBe(0n);

    const partnerTokenX = await getOrCreateAssociatedTokenAccount(
      svm,
      market.payer,
      market.tokenXMint,
      market.creator.address,
    );
    const partnerTokenY = await getOrCreateAssociatedTokenAccount(
      svm,
      market.payer,
      market.tokenYMint,
      market.creator.address,
    );
    const xBefore = getTokenAmount(svm, partnerTokenX);
    const yBefore = getTokenAmount(svm, partnerTokenY);
    const { instructions: claimInstructions } =
      await client.pool.claimPartnerFee({
        pool,
        tokenXMint: market.tokenXMint,
        tokenYMint: market.tokenYMint,
        receiverTokenX: partnerTokenX,
        receiverTokenY: partnerTokenY,
        signer: market.creator,
        maxAmountX: U64_MAX,
        maxAmountY: U64_MAX,
      });
    await sendTransaction(svm, claimInstructions, market.creator);

    expect({
      x: getTokenAmount(svm, partnerTokenX) - xBefore,
      y: getTokenAmount(svm, partnerTokenY) - yBefore,
    }).toEqual({
      x: poolPartner.pendingFeeX,
      y: poolPartner.pendingFeeY,
    });
  });

  it("refuses to quote a pool whose status disables swaps", async () => {
    const pool = await initializeStaticPool(svm, client, market);
    await seedPoolLiquidity(svm, client, market, pool);
    const disabled = permissionBitmask([PoolStatus.Swap], POOL_STATUS_COUNT);
    await setPoolStatus(svm, {
      pool,
      signer: market.operator,
      status: disabled,
    });
    expect((await client.state.fetchPool(pool)).poolStatus).toBe(disabled);

    await expect(
      client.pool.quoteExactIn({
        pool,
        inputAmount: 1_000_000n,
        swapForY: false,
      }),
    ).rejects.toMatchObject({ code: PoolErrorCode.InvalidActivationAccess });
  });

  it("decodes a whitelisted operator's address and permissions", async () => {
    const state = await client.state.fetchOperator(market.operatorPda);
    expect(state.whitelistedAddress).toBe(market.operator.address);
    expect(state.permission).toBe(
      BigInt(permissionBitmask(permissions, OPERATOR_PERMISSION_COUNT)),
    );
  });
});
