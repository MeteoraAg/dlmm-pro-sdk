import {
  createSolanaRpcFromTransport,
  getBase64Decoder,
  type Address,
  type Rpc,
  type SolanaRpcApi,
} from "@solana/kit";
import type { LiteSVM } from "litesvm";

type JsonRpcRequest = {
  jsonrpc: "2.0";
  id: string | number;
  method: string;
  params?: unknown[];
};

type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: string | number;
  result?: unknown;
  error?: { code: number; message: string };
};

/** An account read `createSvmRpc` served, with the addresses it asked for. */
export type AccountRequest = {
  method: "getAccountInfo" | "getMultipleAccounts";
  addresses: Address[];
};

const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const MAX_MULTIPLE_ACCOUNTS = 100;

// Kit requests base64 for every account read the SDK makes.
function encodeAccount(svm: LiteSVM, address: Address) {
  const account = svm.getAccount(address);
  if (!account.exists) {
    return null;
  }
  return {
    lamports: account.lamports,
    owner: account.programAddress,
    data: [getBase64Decoder().decode(account.data), "base64"],
    executable: account.executable,
    rentEpoch: 0,
    space: account.data.length,
  };
}

function respond(
  svm: LiteSVM,
  request: JsonRpcRequest,
  requests?: AccountRequest[],
): JsonRpcResponse {
  const { id, method } = request;
  const params = request.params ?? [];
  const context = { slot: Number(svm.getClock().slot) };
  const ok = (result: unknown): JsonRpcResponse => ({
    jsonrpc: "2.0",
    id,
    result,
  });

  switch (method) {
    case "getAccountInfo": {
      const address = params[0] as Address;
      requests?.push({ method, addresses: [address] });
      return ok({ context, value: encodeAccount(svm, address) });
    }
    case "getMultipleAccounts": {
      const addresses = params[0] as Address[];
      requests?.push({ method, addresses });
      if (addresses.length > MAX_MULTIPLE_ACCOUNTS) {
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: INVALID_PARAMS,
            message: `Too many inputs provided; max ${MAX_MULTIPLE_ACCOUNTS}`,
          },
        };
      }
      return ok({
        context,
        value: addresses.map((address) => encodeAccount(svm, address)),
      });
    }
    default:
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: METHOD_NOT_FOUND,
          message: `LiteSVM RPC does not support method: ${method}`,
        },
      };
  }
}

/**
 * A Kit RPC whose JSON-RPC transport is served from LiteSVM state, so the SDK
 * reads the local bank instead of a live RPC node. Each account read is
 * appended to `requests` when one is passed.
 */
export function createSvmRpc(
  svm: LiteSVM,
  requests?: AccountRequest[],
): Rpc<SolanaRpcApi> {
  return createSolanaRpcFromTransport(
    async <TResponse>({ payload }: { payload: unknown }) =>
      respond(svm, payload as JsonRpcRequest, requests) as TResponse,
  );
}
