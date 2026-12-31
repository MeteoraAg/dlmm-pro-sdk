import {
  fetchEncodedAccount,
  fetchEncodedAccounts,
  type Address,
  type Decoder,
  type MaybeEncodedAccount,
  type ReadonlyUint8Array,
} from "@solana/kit";
import { ACCESS_REGISTRY_PROGRAM_ADDRESS } from "../constants";
import type { DlmmProProvider } from "../dlmm_pro";
import {
  CIRCUIT_BREAKER_DISCRIMINATOR,
  DYNAMIC_CONFIG_DISCRIMINATOR,
  getCircuitBreakerDecoder,
  getDynamicConfigDecoder,
  getLimitOrderDecoder,
  getOperatorDecoder,
  getOracleDecoder,
  getPoolDecoder,
  getPositionArrayDecoder,
  getStaticConfigDecoder,
  getTickArrayBitmapExtensionDecoder,
  getTickArrayDecoder,
  getTokenBadgeDecoder,
  LIMIT_ORDER_DISCRIMINATOR,
  OPERATOR_DISCRIMINATOR,
  ORACLE_DISCRIMINATOR,
  POOL_DISCRIMINATOR,
  POSITION_ARRAY_DISCRIMINATOR,
  STATIC_CONFIG_DISCRIMINATOR,
  TICK_ARRAY_BITMAP_EXTENSION_DISCRIMINATOR,
  TICK_ARRAY_DISCRIMINATOR,
  type CircuitBreaker,
  type DynamicConfig,
  type LimitOrder,
  type Operator,
  type Oracle,
  type Pool,
  type PositionArray,
  type StaticConfig,
  type TickArray,
  type TickArrayBitmapExtension,
  type TokenBadge,
} from "../generated";
import type { DlmmProRpc } from "../helpers/account_reads";
import {
  assertAccountDiscriminator,
  decodeLimitOrderDataFromData,
  decodeObservationsFromData,
  decodePoolExtensionsFromData,
  decodePositionsFromData,
  decodeTicksFromData,
  isSupportExtension,
} from "../helpers/codec";
import {
  derivePoolAuthority,
  deriveTickArrayBitmapExtension,
} from "../helpers/pda";
import {
  PoolExtension,
  type DecodePositionsOpts,
  type DecodeTicksOpts,
  type DecodedLimitOrderData,
  type DecodedObservation,
  type DecodedPoolExtensions,
  type DecodedPosition,
  type DecodedPositionWithReward,
  type DecodedTick,
  type DecodedTickWithReward,
} from "../types";

// The RPC rejects a getMultipleAccounts request for more than 100 addresses.
const MAX_MULTIPLE_ACCOUNTS = 100;

function accountDecoder<T>(
  name: string,
  discriminator: ReadonlyUint8Array,
  decoder: Decoder<T>,
): (data: ReadonlyUint8Array) => T {
  return (data) => {
    assertAccountDiscriminator(data, discriminator, name);
    return decoder.decode(data);
  };
}

const decodePool = accountDecoder("Pool", POOL_DISCRIMINATOR, getPoolDecoder());
const decodeStaticConfig = accountDecoder(
  "StaticConfig",
  STATIC_CONFIG_DISCRIMINATOR,
  getStaticConfigDecoder(),
);
const decodeDynamicConfig = accountDecoder(
  "DynamicConfig",
  DYNAMIC_CONFIG_DISCRIMINATOR,
  getDynamicConfigDecoder(),
);
const decodePositionArray = accountDecoder(
  "PositionArray",
  POSITION_ARRAY_DISCRIMINATOR,
  getPositionArrayDecoder(),
);
const decodeLimitOrder = accountDecoder(
  "LimitOrder",
  LIMIT_ORDER_DISCRIMINATOR,
  getLimitOrderDecoder(),
);
const decodeTickArray = accountDecoder(
  "TickArray",
  TICK_ARRAY_DISCRIMINATOR,
  getTickArrayDecoder(),
);
const decodeTickArrayBitmapExtension = accountDecoder(
  "TickArrayBitmapExtension",
  TICK_ARRAY_BITMAP_EXTENSION_DISCRIMINATOR,
  getTickArrayBitmapExtensionDecoder(),
);
const decodeOperator = accountDecoder(
  "Operator",
  OPERATOR_DISCRIMINATOR,
  getOperatorDecoder(),
);
const decodeOracle = accountDecoder(
  "Oracle",
  ORACLE_DISCRIMINATOR,
  getOracleDecoder(),
);
const decodeCircuitBreaker = accountDecoder(
  "CircuitBreaker",
  CIRCUIT_BREAKER_DISCRIMINATOR,
  getCircuitBreakerDecoder(),
);

// The access registry's TokenBadge has the layout of the type the dlmm-pro IDL
// declares, behind the account discriminator of its own program.
const TOKEN_BADGE_DISCRIMINATOR = new Uint8Array([
  116, 219, 204, 229, 249, 116, 255, 150,
]);

export class StateService {
  private readonly rpc: DlmmProRpc;
  private readonly programAddress: Address;

  constructor(provider: DlmmProProvider) {
    this.rpc = provider.rpc;
    this.programAddress = provider.programAddress;
  }

  private async getAccountData(
    address: Address,
    owner = this.programAddress,
  ): Promise<ReadonlyUint8Array> {
    return this.ownedData(await fetchEncodedAccount(this.rpc, address), owner);
  }

  private ownedData(
    account: MaybeEncodedAccount,
    owner: Address,
  ): ReadonlyUint8Array {
    if (!account.exists) {
      throw new Error(`Account not found: ${account.address}`);
    }
    if (account.programAddress !== owner) {
      throw new Error(`Account ${account.address} is not owned by ${owner}`);
    }
    return account.data;
  }

  async fetchPool(poolAddress: Address): Promise<Pool> {
    return decodePool(await this.getAccountData(poolAddress));
  }

  async fetchPoolWithExtensions(poolAddress: Address): Promise<{
    pool: Pool;
    extensions: DecodedPoolExtensions;
  }> {
    const data = await this.getAccountData(poolAddress);
    return {
      pool: decodePool(data),
      extensions: decodePoolExtensionsFromData(data),
    };
  }

  /**
   * The pool with its extensions, and its tick array bitmap extension, in one
   * read. `tickArrayBitmapExtension` is `null` when the pool has none.
   */
  async fetchPoolAndTickArrayBitmapExtension(poolAddress: Address): Promise<{
    pool: Pool;
    extensions: DecodedPoolExtensions;
    tickArrayBitmapExtension: TickArrayBitmapExtension | null;
  }> {
    const programAddress = this.programAddress;
    const extensionAddress = await deriveTickArrayBitmapExtension(
      poolAddress,
      programAddress,
    );
    const [poolAccount, extensionAccount] = await fetchEncodedAccounts(
      this.rpc,
      [poolAddress, extensionAddress],
    );
    const data = this.ownedData(poolAccount, programAddress);
    const pool = decodePool(data);
    return {
      pool,
      extensions: decodePoolExtensionsFromData(data),
      tickArrayBitmapExtension:
        pool.isBitmapExtensionInitialized === 1
          ? decodeTickArrayBitmapExtension(
              this.ownedData(extensionAccount, programAddress),
            )
          : null,
    };
  }

  async fetchStaticConfig(configAddress: Address): Promise<StaticConfig> {
    return decodeStaticConfig(await this.getAccountData(configAddress));
  }

  async fetchDynamicConfig(configAddress: Address): Promise<DynamicConfig> {
    return decodeDynamicConfig(await this.getAccountData(configAddress));
  }

  async fetchPositionArray(
    positionArrayAddress: Address,
  ): Promise<PositionArray> {
    return decodePositionArray(await this.getAccountData(positionArrayAddress));
  }

  /** `withReward` must match the pool's liquidity-mining extension bit. */
  async fetchPositionArrayWithPositions(
    positionArrayAddress: Address,
    opts: { withReward: boolean },
  ): Promise<{
    positionArray: PositionArray;
    positions: DecodedPosition[] | DecodedPositionWithReward[];
  }> {
    const data = await this.getAccountData(positionArrayAddress);
    return {
      positionArray: decodePositionArray(data),
      positions: decodePositionsFromData(data, opts.withReward),
    };
  }

  /**
   * The pool and one of its position arrays in one read. The positions are
   * decoded with the pool's liquidity-mining extension bit.
   */
  async fetchPoolAndPositionArray(
    poolAddress: Address,
    positionArrayAddress: Address,
  ): Promise<{
    pool: Pool;
    positionArray: PositionArray;
    positions: DecodedPosition[] | DecodedPositionWithReward[];
  }> {
    const [poolAccount, positionArrayAccount] = await fetchEncodedAccounts(
      this.rpc,
      [poolAddress, positionArrayAddress],
    );
    const programAddress = this.programAddress;
    const pool = decodePool(this.ownedData(poolAccount, programAddress));
    const data = this.ownedData(positionArrayAccount, programAddress);
    const positionArray = decodePositionArray(data);
    if (positionArray.pool !== poolAddress) {
      throw new Error(
        `Position ${positionArrayAddress} does not belong to pool ${poolAddress}`,
      );
    }
    return {
      pool,
      positionArray,
      positions: decodePositionsFromData(
        data,
        isSupportExtension(pool.extensions, PoolExtension.LiquidityMining),
      ),
    };
  }

  async fetchLimitOrder(limitOrderAddress: Address): Promise<LimitOrder> {
    return decodeLimitOrder(await this.getAccountData(limitOrderAddress));
  }

  async fetchTickArray(tickArrayAddress: Address): Promise<TickArray> {
    return decodeTickArray(await this.getAccountData(tickArrayAddress));
  }

  async fetchTickArraysWithTicks(
    tickArrayAddresses: Address[],
    opts: DecodeTicksOpts,
  ): Promise<
    {
      tickArray: TickArray;
      ticks: DecodedTick[] | DecodedTickWithReward[];
    }[]
  > {
    const requests: Promise<MaybeEncodedAccount[]>[] = [];
    for (let i = 0; i < tickArrayAddresses.length; i += MAX_MULTIPLE_ACCOUNTS) {
      requests.push(
        fetchEncodedAccounts(
          this.rpc,
          tickArrayAddresses.slice(i, i + MAX_MULTIPLE_ACCOUNTS),
        ),
      );
    }
    const accounts = (await Promise.all(requests)).flat();
    return accounts.map((account) => {
      const data = this.ownedData(account, this.programAddress);
      return {
        tickArray: decodeTickArray(data),
        ticks: decodeTicksFromData(data, opts.withReward),
      };
    });
  }

  async fetchTickArrayBitmapExtension(
    extensionAddress: Address,
  ): Promise<TickArrayBitmapExtension> {
    return decodeTickArrayBitmapExtension(
      await this.getAccountData(extensionAddress),
    );
  }

  async fetchTokenBadge(address: Address): Promise<TokenBadge> {
    const data = await this.getAccountData(
      address,
      ACCESS_REGISTRY_PROGRAM_ADDRESS,
    );
    assertAccountDiscriminator(data, TOKEN_BADGE_DISCRIMINATOR, "TokenBadge");
    return getTokenBadgeDecoder().decode(
      data,
      TOKEN_BADGE_DISCRIMINATOR.length,
    );
  }

  async fetchOperator(operatorAddress: Address): Promise<Operator> {
    return decodeOperator(await this.getAccountData(operatorAddress));
  }

  async fetchOracle(oracleAddress: Address): Promise<Oracle> {
    return decodeOracle(await this.getAccountData(oracleAddress));
  }

  /**
   * The global circuit breaker, stored in the pool authority. `null` until an
   * operator initializes it: the pool authority is a system account then.
   */
  async fetchCircuitBreaker(): Promise<CircuitBreaker | null> {
    const account = await fetchEncodedAccount(
      this.rpc,
      await derivePoolAuthority(this.programAddress),
    );
    if (!account.exists || account.programAddress !== this.programAddress) {
      return null;
    }
    return decodeCircuitBreaker(account.data);
  }

  async decodePositions(
    positionArrayAddress: Address,
    opts: DecodePositionsOpts = {},
  ): Promise<DecodedPosition[] | DecodedPositionWithReward[]> {
    const data = await this.getAccountData(positionArrayAddress);
    let withReward = opts.withReward;
    if (withReward === undefined) {
      const positionArray = decodePositionArray(data);
      const pool = await this.fetchPool(positionArray.pool);
      withReward = isSupportExtension(
        pool.extensions,
        PoolExtension.LiquidityMining,
      );
    }
    return decodePositionsFromData(data, withReward);
  }

  /** `withReward` must match the pool's liquidity-mining extension bit. */
  async decodeTicks(
    tickArrayAddress: Address,
    opts: DecodeTicksOpts,
  ): Promise<DecodedTick[] | DecodedTickWithReward[]> {
    const data = await this.getAccountData(tickArrayAddress);
    return decodeTicksFromData(data, opts.withReward);
  }

  async decodeLimitOrderData(
    limitOrderAddress: Address,
  ): Promise<DecodedLimitOrderData[]> {
    const data = await this.getAccountData(limitOrderAddress);
    return decodeLimitOrderDataFromData(data);
  }

  async decodeObservations(
    oracleAddress: Address,
  ): Promise<DecodedObservation[]> {
    const data = await this.getAccountData(oracleAddress);
    return decodeObservationsFromData(data);
  }
}
