import type { Program } from "@coral-xyz/anchor";
import {
  PublicKey,
  type AccountInfo,
  type Commitment,
  type Connection,
} from "@solana/web3.js";
import { ACCESS_REGISTRY_PROGRAM_ID } from "../constants";
import type { DlmmProProvider } from "../dlmm_pro";
import { createAccessRegistryProgram } from "../helpers/create_program";
import {
  derivePoolAuthority,
  deriveTickArrayBitmapExtension,
} from "../helpers/pda";
import type { AccessRegistry } from "../idl/access-registry/access_registry";
import type { DlmmPro } from "../idl/dlmm-pro/dlmm_pro";
import {
  decodeLimitOrderDataFromData,
  decodeObservationsFromData,
  decodePoolExtensionsFromData,
  decodePositionsFromData,
  decodeTicksFromData,
  isSupportExtension,
} from "../helpers/codec";
import {
  PoolExtension,
  type CircuitBreaker,
  type DecodePositionsOpts,
  type DecodeTicksOpts,
  type DecodedLimitOrderData,
  type DecodedObservation,
  type DecodedPoolExtensions,
  type DecodedPosition,
  type DecodedPositionWithReward,
  type DecodedTick,
  type DecodedTickWithReward,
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
} from "../types";

export class StateService {
  private readonly program: Program<DlmmPro>;
  private readonly accessRegistry: Program<AccessRegistry>;
  private readonly commitment: Commitment;
  private readonly connection: Connection;

  constructor(provider: DlmmProProvider) {
    this.program = provider.program;
    this.accessRegistry = createAccessRegistryProgram(provider.connection);
    this.commitment = provider.commitment;
    this.connection = provider.connection;
  }

  private async getAccountData(
    address: PublicKey,
    owner = this.program.programId,
  ): Promise<Buffer> {
    return this.ownedData(
      address,
      await this.connection.getAccountInfo(address, this.commitment),
      owner,
    );
  }

  private ownedData(
    address: PublicKey,
    info: AccountInfo<Buffer> | null,
    owner: PublicKey,
  ): Buffer {
    if (!info) {
      throw new Error(`Account not found: ${address.toBase58()}`);
    }
    if (!info.owner.equals(owner)) {
      throw new Error(
        `Account ${address.toBase58()} is not owned by ${owner.toBase58()}`,
      );
    }
    return info.data;
  }

  private async fetchAccount<T>(
    address: PublicKey,
    accountName: string,
  ): Promise<T> {
    const data = await this.getAccountData(address);
    return this.program.coder.accounts.decode<T>(accountName, data);
  }

  async fetchPool(poolAddress: PublicKey): Promise<Pool> {
    return this.fetchAccount(poolAddress, "pool");
  }

  async fetchPoolWithExtensions(poolAddress: PublicKey): Promise<{
    pool: Pool;
    extensions: DecodedPoolExtensions;
  }> {
    const data = await this.getAccountData(poolAddress);
    return {
      pool: this.program.coder.accounts.decode<Pool>("pool", data),
      extensions: decodePoolExtensionsFromData(data),
    };
  }

  /**
   * The pool with its extensions, and its tick array bitmap extension, in one
   * read. `tickArrayBitmapExtension` is `null` when the pool has none.
   */
  async fetchPoolAndTickArrayBitmapExtension(poolAddress: PublicKey): Promise<{
    pool: Pool;
    extensions: DecodedPoolExtensions;
    tickArrayBitmapExtension: TickArrayBitmapExtension | null;
  }> {
    const programId = this.program.programId;
    const extensionAddress = deriveTickArrayBitmapExtension(
      poolAddress,
      programId,
    );
    const [poolInfo, extensionInfo] =
      await this.connection.getMultipleAccountsInfo(
        [poolAddress, extensionAddress],
        this.commitment,
      );
    const data = this.ownedData(poolAddress, poolInfo, programId);
    const pool = this.program.coder.accounts.decode<Pool>("pool", data);
    return {
      pool,
      extensions: decodePoolExtensionsFromData(data),
      tickArrayBitmapExtension:
        pool.isBitmapExtensionInitialized === 1
          ? this.program.coder.accounts.decode<TickArrayBitmapExtension>(
              "tickArrayBitmapExtension",
              this.ownedData(extensionAddress, extensionInfo, programId),
            )
          : null,
    };
  }

  async fetchStaticConfig(configAddress: PublicKey): Promise<StaticConfig> {
    return this.fetchAccount(configAddress, "staticConfig");
  }

  async fetchDynamicConfig(configAddress: PublicKey): Promise<DynamicConfig> {
    return this.fetchAccount(configAddress, "dynamicConfig");
  }

  async fetchPositionArray(
    positionArrayAddress: PublicKey,
  ): Promise<PositionArray> {
    return this.fetchAccount(positionArrayAddress, "positionArray");
  }

  /** `withReward` must match the pool's liquidity-mining extension bit. */
  async fetchPositionArrayWithPositions(
    positionArrayAddress: PublicKey,
    opts: { withReward: boolean },
  ): Promise<{
    positionArray: PositionArray;
    positions: DecodedPosition[] | DecodedPositionWithReward[];
  }> {
    const data = await this.getAccountData(positionArrayAddress);
    return {
      positionArray: this.program.coder.accounts.decode<PositionArray>(
        "positionArray",
        data,
      ),
      positions: decodePositionsFromData(data, opts.withReward),
    };
  }

  /**
   * The pool and one of its position arrays in one read. The positions are
   * decoded with the pool's liquidity-mining extension bit.
   */
  async fetchPoolAndPositionArray(
    poolAddress: PublicKey,
    positionArrayAddress: PublicKey,
  ): Promise<{
    pool: Pool;
    positionArray: PositionArray;
    positions: DecodedPosition[] | DecodedPositionWithReward[];
  }> {
    const [poolInfo, positionArrayInfo] =
      await this.connection.getMultipleAccountsInfo(
        [poolAddress, positionArrayAddress],
        this.commitment,
      );
    const programId = this.program.programId;
    const pool = this.program.coder.accounts.decode<Pool>(
      "pool",
      this.ownedData(poolAddress, poolInfo, programId),
    );
    const data = this.ownedData(
      positionArrayAddress,
      positionArrayInfo,
      programId,
    );
    const positionArray = this.program.coder.accounts.decode<PositionArray>(
      "positionArray",
      data,
    );
    if (!positionArray.pool.equals(poolAddress)) {
      throw new Error(
        `Position ${positionArrayAddress.toBase58()} does not belong to pool ${poolAddress.toBase58()}`,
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

  async fetchLimitOrder(limitOrderAddress: PublicKey): Promise<LimitOrder> {
    return this.fetchAccount(limitOrderAddress, "limitOrder");
  }

  async fetchTickArray(tickArrayAddress: PublicKey): Promise<TickArray> {
    return this.fetchAccount(tickArrayAddress, "tickArray");
  }

  async fetchTickArraysWithTicks(
    tickArrayAddresses: PublicKey[],
    opts: DecodeTicksOpts,
  ): Promise<
    {
      tickArray: TickArray;
      ticks: DecodedTick[] | DecodedTickWithReward[];
    }[]
  > {
    if (tickArrayAddresses.length === 0) {
      return [];
    }
    const infos = await this.connection.getMultipleAccountsInfo(
      tickArrayAddresses,
      this.commitment,
    );
    return infos.map((info, index) => {
      const data = this.ownedData(
        tickArrayAddresses[index],
        info,
        this.program.programId,
      );
      return {
        tickArray: this.program.coder.accounts.decode<TickArray>(
          "tickArray",
          data,
        ),
        ticks: decodeTicksFromData(data, opts.withReward),
      };
    });
  }

  async fetchTickArrayBitmapExtension(
    extensionAddress: PublicKey,
  ): Promise<TickArrayBitmapExtension> {
    return this.fetchAccount(extensionAddress, "tickArrayBitmapExtension");
  }

  async fetchTokenBadge(address: PublicKey): Promise<TokenBadge> {
    return this.accessRegistry.coder.accounts.decode<TokenBadge>(
      "tokenBadge",
      await this.getAccountData(address, ACCESS_REGISTRY_PROGRAM_ID),
    );
  }

  async fetchOperator(operatorAddress: PublicKey): Promise<Operator> {
    return this.fetchAccount(operatorAddress, "operator");
  }

  async fetchOracle(oracleAddress: PublicKey): Promise<Oracle> {
    return this.fetchAccount(oracleAddress, "oracle");
  }

  /**
   * The global circuit breaker, stored in the pool authority. `null` until an
   * operator initializes it: the pool authority is a system account then.
   */
  async fetchCircuitBreaker(): Promise<CircuitBreaker | null> {
    const info = await this.connection.getAccountInfo(
      derivePoolAuthority(this.program.programId),
      this.commitment,
    );
    if (!info || !info.owner.equals(this.program.programId)) {
      return null;
    }
    return this.program.coder.accounts.decode<CircuitBreaker>(
      "circuitBreaker",
      info.data,
    );
  }

  async decodePositions(
    positionArrayAddress: PublicKey,
    opts: DecodePositionsOpts = {},
  ): Promise<DecodedPosition[] | DecodedPositionWithReward[]> {
    const data = await this.getAccountData(positionArrayAddress);
    let withReward = opts.withReward;
    if (withReward === undefined) {
      const positionArray = this.program.coder.accounts.decode<PositionArray>(
        "positionArray",
        data,
      );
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
    tickArrayAddress: PublicKey,
    opts: DecodeTicksOpts,
  ): Promise<DecodedTick[] | DecodedTickWithReward[]> {
    const data = await this.getAccountData(tickArrayAddress);
    return decodeTicksFromData(data, opts.withReward);
  }

  async decodeLimitOrderData(
    limitOrderAddress: PublicKey,
  ): Promise<DecodedLimitOrderData[]> {
    const data = await this.getAccountData(limitOrderAddress);
    return decodeLimitOrderDataFromData(data);
  }

  async decodeObservations(
    oracleAddress: PublicKey,
  ): Promise<DecodedObservation[]> {
    const data = await this.getAccountData(oracleAddress);
    return decodeObservationsFromData(data);
  }
}
