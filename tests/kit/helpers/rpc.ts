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

const METHOD_NOT_FOUND = -32601;

// Kit requests base64 for every account read the SDK makes.
function encodeAccount(svm: LiteSVM, address: Address) {
  const account = svm.getAccount(address);
  if (!account.exists) {
    return null;
  }
  return {
    lamports: Number(account.lamports),
    owner: account.programAddress,
    data: [getBase64Decoder().decode(account.data), "base64"],
    executable: account.executable,
    rentEpoch: 0,
    space: account.data.length,
  };
}

function respond(svm: LiteSVM, request: JsonRpcRequest): JsonRpcResponse {
  const { id, method } = request;
  const params = request.params ?? [];
  const context = { slot: Number(svm.getClock().slot) };
  const ok = (result: unknown): JsonRpcResponse => ({
    jsonrpc: "2.0",
    id,
    result,
  });

  switch (method) {
    case "getAccountInfo":
      return ok({ context, value: encodeAccount(svm, params[0] as Address) });
    case "getMultipleAccounts":
      return ok({
        context,
        value: (params[0] as Address[]).map((address) =>
          encodeAccount(svm, address),
        ),
      });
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
 * reads the local bank instead of a live RPC node.
 */
export function createSvmRpc(svm: LiteSVM): Rpc<SolanaRpcApi> {
  return createSolanaRpcFromTransport(
    async <TResponse>({ payload }: { payload: unknown }) =>
      respond(svm, payload as JsonRpcRequest) as TResponse,
  );
}
