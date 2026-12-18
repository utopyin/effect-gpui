// The renderer owns stdin. Prefix protocol records so normal console output
// (including output from dependencies) never becomes a UI commit.
const { createInterface } = require("node:readline");
const { pathToFileURL } = require("node:url");
const input = createInterface({ input: process.stdin });
const write = (json) => process.stdout.write("\n\x1egpui:" + json + "\n");
const send = (frame) => write(JSON.stringify(frame));
const listeners = new Set();
let nextHotkey = 0;
let visible;
let storage;

const runtime = {
  native: true,
  listen(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  commit(json) {
    write(`{"type":"commit","value":${json}}`);
  },
  call(name, args = []) {
    // The few synchronous reads use a local mirror. All mutations are
    // serialized with commits so they reach the host in application order.
    switch (name) {
      case "desktop.isVisible":
        return visible;
      case "storage.get":
        return storage.get(args[0]) ?? null;
      case "storage.set":
        storage.set(...args);
        break;
      case "storage.remove":
        storage.delete(args[0]);
        break;
      case "desktop.registerHotkey":
        send({ type: "register", accelerator: args[0], id: ++nextHotkey });

        return nextHotkey;
    }

    send({ type: "call", name, args });
  },
  async start(name) {
    throw new Error("Unsupported host operation: " + name);
  },
};

async function run() {
  for await (const line of input) {
    const frame = JSON.parse(line);

    switch (frame.type) {
      case "init":
        runtime.session = frame.session;
        storage = new Map(Object.entries(frame.storage));
        visible = frame.visible;
        globalThis.__runtime = runtime;
        await import(pathToFileURL(process.env.EFFECT_GPUI_ENTRY).href);

        if (!runtime.app) throw new Error("The bundle did not register an application");

        await runtime.app.start();
        break;
      case "event":
        runtime.app.dispatch(JSON.stringify(frame.event));

        if (frame.seq != null) {
          await new Promise((resolve) => setImmediate(resolve));
          send({ type: "answered", seq: frame.seq });
        }

        break;
      case "push":
        if (frame.event.type === "window") visible = frame.event.visible;

        for (const listener of listeners) listener(frame.event);
        break;
    }
  }

  runtime.app?.dispose();

  while (runtime.app && !runtime.app.disposed) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

run().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    send({ type: "failed", error: String(error.stack ?? error) });
    process.exitCode = 1;
    input.close();
    process.stdin.destroy();
  },
);
