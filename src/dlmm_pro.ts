import type { Address } from "@solana/kit";
import { DLMM_PRO_PROGRAM_ADDRESS } from "./generated";
import type { DlmmProRpc } from "./helpers/account_reads";
import {
  LimitOrderService,
  PoolService,
  PositionService,
  RewardService,
  StateService,
} from "./services";

export interface DlmmProProvider {
  readonly rpc: DlmmProRpc;
  readonly programAddress: Address;
}

export interface DlmmProClientContext extends DlmmProProvider {
  readonly state: StateService;
}

export class DlmmProClient implements DlmmProClientContext {
  readonly rpc: DlmmProRpc;
  readonly programAddress: Address;
  readonly state: StateService;
  readonly limitOrder: LimitOrderService;
  readonly pool: PoolService;
  readonly position: PositionService;
  readonly reward: RewardService;

  /** Reads use the default commitment of `rpc`. */
  constructor(
    rpc: DlmmProRpc,
    programAddress: Address = DLMM_PRO_PROGRAM_ADDRESS,
  ) {
    this.rpc = rpc;
    this.programAddress = programAddress;
    this.state = new StateService(this);
    this.limitOrder = new LimitOrderService(this);
    this.pool = new PoolService(this);
    this.position = new PositionService(this);
    this.reward = new RewardService(this);
  }
}
