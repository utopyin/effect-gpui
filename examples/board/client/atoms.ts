import { Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import { Atom, AtomRpc } from "effect/reactivity";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { BoardRpc, type Change } from "../rpc.ts";
import { endpoint } from "../settings.ts";

// GPUI Shell has fetch but no AbortController or browser Request. Only the
// transport is shell-specific. Effect RPC owns serialization and dispatch.
const http = HttpClient.makeWith<never, never, HttpClientError.HttpClientError, never>(
  (request) =>
    Effect.gen(function* () {
      const req = yield* request;
      const send = yield* FetchHttpClient.Fetch;

      return yield* Effect.tryPromise({
        try: async () => {
          if (req.body._tag !== "Uint8Array") throw new Error("Expected a JSON RPC body");

          const response = await send(endpoint, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: new TextDecoder().decode(req.body.body),
          });

          if (!response.ok) throw new Error(`RPC request failed with status ${response.status}`);
          return HttpClientResponse.fromWeb(req, response);
        },
        catch: (cause) =>
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request: req, cause }),
          }),
      });
    }),
  (request) => Effect.succeed(request),
);

class BoardClient extends AtomRpc.Service<BoardClient>()("BoardClient", {
  group: BoardRpc,
  protocol: Layer.effect(RpcClient.Protocol, RpcClient.makeProtocolHttp(http)).pipe(
    Layer.provide(RpcSerialization.layerJson),
  ),
}) {}

export const reactivityKeys = ["board"];
export const listTasks = BoardClient.query("ListTasks", undefined, { reactivityKeys });
export const changeTask = BoardClient.mutation("ChangeTask");

export type TaskMutation = Atom.Writable<
  Atom.Type<typeof changeTask>,
  { payload: typeof Change.Type; reactivityKeys: typeof reactivityKeys }
>;

// Invalidation starts a second request. Keep the projection visible until that
// request settles, so a successful write never flashes the old list or two copies
// of a new issue. A read failure after commit must not retry the write.
export function saveTask(query: Atom.Atom<Atom.Type<typeof listTasks>>, mutation: TaskMutation) {
  return Atom.fn((payload: typeof Change.Type, get) =>
    Effect.gen(function* () {
      yield* get.setResult(mutation, { payload, reactivityKeys });
      yield* Effect.ignore(get.result(query, { suspendOnWaiting: true }));
    }),
  );
}
