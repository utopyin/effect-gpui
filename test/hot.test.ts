import { test } from "node:test";
import { expect } from "expect";
import { Schema } from "effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { hotState } from "../src/hot.ts";

function session() {
  const values = new Map<string, string>();

  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}

test("hot reload uses the root codec and restore policy, scoped to this window and component", () => {
  const store = session();
  const registry = AtomRegistry.make();

  const model = Schema.Struct({
    draft: Schema.String,
    pending: Schema.Boolean,
    page: Schema.FiniteFromString,
  });

  const definition = {
    name: "Editor",
    restore: (state: typeof model.Type) => ({ ...state, pending: false }),
  };

  hotState(store, definition, model, {}).save({ draft: "hello", pending: true, page: 2 }, registry);

  expect(hotState(store, definition, model, {}).model).toEqual({
    draft: "hello",
    pending: false,
    page: 2,
  });

  expect(hotState(session(), definition, model, {}).model).toBeUndefined();
  expect(hotState(store, { name: "Other" }, model, {}).model).toBeUndefined();
  expect(hotState(store, { name: "Editor", restore: false }, model, {}).model).toBeUndefined();
  expect(hotState(store, { name: "Editor" }, Schema.Finite, {}).model).toBeUndefined();
  registry.dispose();
});

test("compatible serializable atoms survive a changed model without restoring requests", () => {
  const store = session();
  const before = AtomRegistry.make();
  const after = AtomRegistry.make();
  const count = () => Atom.make(0).pipe(Atom.serializable({ key: "Count", schema: Schema.Finite }));

  const request = () =>
    Atom.make<AsyncResult.AsyncResult<number>>(AsyncResult.success(0)).pipe(
      Atom.serializable({
        key: "Request",
        schema: AsyncResult.Schema({ success: Schema.Finite, error: Schema.Never }),
      }),
    );

  const definition = { name: "Counter" };

  before.set(count(), 42);
  before.set(request(), AsyncResult.success(7));
  hotState(store, definition, Schema.Null, {}).save(null, before);
  before.dispose();

  const next = hotState(store, definition, Schema.String, {});

  expect(next.model).toBeUndefined();
  next.hydrate(after);
  expect(after.get(count())).toBe(42);
  expect(AsyncResult.getOrThrow(after.get(request()))).toBe(0);
  after.dispose();
});
