import { Schema } from "effect";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

// A hot reload recreates the JS runtime. The host keeps these strings for the
// process, so the next runtime restores the Model and serializable atoms.
export function hotState<Model, Props>(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
  definition: {
    readonly name: string;
    readonly restore?: false | ((model: Model, props: Props) => unknown);
  },
  schema: Schema.Codec<Model, any>,
  props: Props,
) {
  const key = "effect-gpui:hot:1:" + definition.name;
  const { restore } = definition;
  const codec = Schema.toCodecJson(schema);
  const encode = Schema.encodeUnknownSync(codec);
  let model: Model | undefined;
  let atoms: Record<string, unknown> = {};

  try {
    const saved = storage.getItem(key);

    if (saved !== null) {
      const snapshot = JSON.parse(saved);
      atoms = snapshot.atoms ?? {};

      if (restore !== false && "model" in snapshot) {
        model = Schema.decodeUnknownSync(codec)(snapshot.model);
      }
    }
  } catch {
    // A changed schema starts from init. Compatible atoms can still hydrate.
  }

  return {
    model,
    hydrate(registry: AtomRegistry.AtomRegistry) {
      // The registry decodes each value with the new atom's schema on first read.
      for (const [name, value] of Object.entries(atoms)) registry.setSerializable(name, value);
    },
    save(current: Model | undefined, registry: AtomRegistry.AtomRegistry) {
      let encoded;

      if (restore !== false && current !== undefined) {
        try {
          encoded = encode(restore ? restore(current, props) : current);
        } catch {
          // A model that can't round-trip must not prevent the next render.
        }
      }

      const values: Record<string, Schema.Json> = Object.create(null);

      for (const node of registry.getNodes().values()) {
        if (!Atom.isSerializable(node.atom)) continue;
        const serializable = node.atom[Atom.SerializableTypeId];

        try {
          const value = node.value();

          // Refetch queries on mount and never resume a mutation from a snapshot.
          if (!AsyncResult.isAsyncResult(value))
            values[serializable.key] = serializable.encode(value);
        } catch {
          // Keep the remaining atoms if one value cannot be saved.
        }
      }

      try {
        storage.setItem(key, JSON.stringify({ model: encoded, atoms: values }));
      } catch {
        storage.removeItem(key);
      }
    },
  };
}
