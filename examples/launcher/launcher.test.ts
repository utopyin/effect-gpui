import { ChildProcessSpawner, type ChildProcess } from "effect/process";
import { GpuiHost } from "effect-gpui";
import * as Platform from "effect-gpui/bun";
import { test } from "node:test";
import { expect } from "expect";
import { Deferred, Effect, FileSystem, Stream } from "effect";
import { NodeFileSystem } from "@effect/platform-node";
import { applicationIcons, makeScanApplications, results } from "./applications.ts";

test("a launcher scan captures the filesystem but reads fresh entries each time", async () => {
  let names = ["Notes.app", "README", ".Hidden.app"];

  const scan = await Effect.runPromise(
    makeScanApplications.pipe(
      Effect.provide(
        FileSystem.layerNoop({
          readDirectoryEntries: (folder) =>
            Effect.sync(() =>
              folder === "/Applications"
                ? names.map((name) => ({ name, type: "Directory" as const }))
                : [],
            ),
          exists: () => Effect.succeed(false),
        }),
      ),
    ),
  );

  expect(await Effect.runPromise(scan)).toEqual(["/Applications/Notes.app"]);
  names = ["Music.app", "Calendar.app"];

  expect(await Effect.runPromise(scan)).toEqual([
    "/Applications/Calendar.app",
    "/Applications/Music.app",
  ]);
});

test("launcher ranks exact names before recent matches and supports subsequences", () => {
  const paths = [
    "/Applications/Calendar.app",
    "/Applications/Local.app",
    "/Applications/System Settings.app",
  ];

  const recent = ["/Applications/Local.app"];

  expect(results(paths, "", recent)[0]).toBe(recent[0]);
  expect(results(paths, "CAL", recent)).toEqual(paths.slice(0, 2));
  expect(results(paths, "systemsettings", recent)).toEqual(paths.slice(2));
  expect(results(paths, "sysset", recent)).toEqual(paths.slice(2));
  expect(results(paths, "no match", recent)).toEqual([]);
});

test("the launcher focuses search, opens the keyboard selection and hides without a window", async (t) => {
  const calls: string[] = [];
  const previous = globalThis.__runtime;
  const listeners = new Set<Parameters<NonNullable<typeof previous>["listen"]>[0]>();

  t.after(() => {
    globalThis.__runtime = previous;
  });

  globalThis.__runtime = {
    native: true,
    session: 0,
    app: undefined,
    commit: () => {},
    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start: async () => undefined,
    call(name) {
      calls.push(name);
      return name === "desktop.isVisible" ? true : 1;
    },
  };

  const { default: main } = await import("./main.ts");
  const { component, desktop } = await Effect.runPromise(main.pipe(Effect.provide(Platform.layer)));

  expect(desktop?.window).toMatchObject({ cornerRadius: 26, hideOnBlur: true });

  const mirror = new GpuiHost.Mirror();
  const requests: GpuiHost.Request[] = [];
  const commands: ChildProcess.Command[] = [];
  const opened = Deferred.makeUnsafe<ChildProcessSpawner.ExitCode>();

  const spawner = ChildProcessSpawner.ChildProcessSpawner.of({
    ...ChildProcessSpawner.make(() => Effect.die("Unexpected subprocess")),
    string: () => Effect.succeed("[]"),
    exitCode: (command) =>
      Effect.suspend(() => {
        commands.push(command);
        return Deferred.await(opened);
      }),
  });

  const paths = [
    "/Applications/Calculator.app",
    "/Applications/Calendar.app",
    "/Applications/Notes.app",
    ...Array.from({ length: 10 }, (_, i) => "/Applications/Tool " + i + ".app"),
  ];

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { host } = yield* GpuiHost.mount(
          component,
          { paths },
          {
            onCommit(commit) {
              mirror.apply(commit);
              requests.push(...commit.requests);
            },
          },
        );

        const input = mirror.find((node) => node.tag === "input")!;
        const root = mirror.find((node) => node.events.includes("key_down"))!;

        expect(
          mirror.find((node) => node.props.accessibility_label === "Toggle sort order"),
        ).toBeUndefined();

        expect(root.style).not.toHaveProperty("border");
        expect(root.style).not.toHaveProperty("rounded");

        for (const label of ["Dismiss launcher", "Open application", "Move up", "Move down"]) {
          const button = mirror.find((node) => node.props.accessibility_label === label);
          expect(button?.props.hover_style).toHaveProperty("bg");
          expect(button?.props.active_style).toHaveProperty("bg");
        }

        expect(requests).toContainEqual({ type: "focus", node: input.id });

        const key = (key: string) =>
          host.dispatch({ node: root.id, name: "key_down", payload: { key } });

        const row = (name: string) =>
          mirror.find((node) => node.props.accessibility_label === "Open " + name);

        expect(
          mirror.find((node) => node.style.absolute === true && node.style.bottom === 0)?.style.bg,
        ).toMatchObject({ angle: 180 });

        expect(
          mirror.find((node) => node.style.absolute === true && node.style.bottom === 8),
        ).toBeDefined();

        for (let i = 0; i < 8; i++) key("down");
        yield* Effect.yieldNow;
        expect(row("Calculator")).toBeDefined();
        expect(row("Tool 5")?.style.bg).toBe("#FFFFFF17");
        expect(mirror.find((node) => node.style.opacity === 0.7)).toBeDefined();
        expect(row("Tool 6")).toBeUndefined();
        expect(row("Tool 7")).toBeUndefined();
        key("down");
        yield* Effect.yieldNow;
        expect(row("Calculator")).toBeUndefined();
        expect(row("Tool 6")?.style.bg).toBe("#FFFFFF17");
        key("up");
        yield* Effect.yieldNow;
        expect(row("Calculator")).toBeUndefined();

        requests.length = 0;
        for (const listener of listeners) listener({ type: "window", visible: false });
        yield* Effect.yieldNow;
        for (const listener of listeners) listener({ type: "hotkey", id: 1, state: "pressed" });
        yield* Effect.yieldNow;
        expect(calls).toContain("desktop.show");
        expect(requests).toContainEqual({ type: "focus", node: input.id });
        host.dispatch({ node: input.id, name: "change", payload: "cal", rev: 1 });
        yield* Effect.yieldNow;
        expect(row("Notes")).toBeUndefined();
        expect(row("Calculator")).toBeDefined();
        host.dispatch({ node: root.id, name: "key_down", payload: { key: "down" } });
        host.dispatch({ node: input.id, name: "submit", payload: null });
        yield* Effect.yieldNow;
        expect(commands).toHaveLength(1);
        expect(commands[0]).toMatchObject({ command: "/usr/bin/open", args: [paths[1]] });
        expect(calls).toContain("desktop.hide");
        yield* Deferred.succeed(opened, ChildProcessSpawner.ExitCode(0));
        yield* Effect.yieldNow;
        expect(calls.filter((name) => name === "desktop.hide")).toHaveLength(1);
      }),
    ).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provide(
        FileSystem.layerNoop({
          readDirectoryEntries: (folder) =>
            Effect.succeed(
              folder === "/Applications"
                ? paths.map((path) => ({
                    name: path.slice("/Applications/".length),
                    type: "Directory" as const,
                  }))
                : [],
            ),
          watch: () => Stream.never,
          exists: () => Effect.succeed(false),
        }),
      ),
    ),
  );
});

test("the icon cache warms offscreen apps, survives restarts and drops stale bundles", async () => {
  const batches: string[][] = [];

  const spawner = ChildProcessSpawner.ChildProcessSpawner.of({
    ...ChildProcessSpawner.make(() => Effect.die("Unexpected subprocess")),
    string: (command) =>
      Effect.sync(() => {
        if (command._tag !== "StandardCommand") throw new Error("Expected osascript");

        const paths = command.args.slice(4).map(String);

        batches.push(paths);

        return "[" + paths.map(() => '"aWNvbg=="').join(",") + "]";
      }),
  });

  await Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const apps = Array.from({ length: 35 }, (_, i) => dir + "/" + i + ".app");

      yield* Effect.forEach(apps, (app) => fs.makeDirectory(app));

      const read = (paths: string[]) =>
        applicationIcons(paths, dir + "/cache").pipe(
          Stream.runCollect,
          Effect.map((groups) => Object.assign({}, ...groups)),
        );

      const cold = yield* read(apps);

      expect(batches.flat()).toEqual(apps);
      expect(batches.length).toBeGreaterThan(1);
      expect(Object.keys(cold)).toEqual(apps);
      batches.length = 0;
      expect(yield* read(apps)).toEqual(cold);
      expect(batches).toEqual([]);

      yield* fs.utimes(apps[2]!, 1, 1);
      yield* read(apps.slice(1));
      expect(batches.flat()).toEqual([apps[2]]);
      batches.length = 0;
      yield* read(apps);
      expect(batches.flat()).toEqual([apps[0]]);
    }).pipe(
      Effect.scoped,
      Effect.provide(NodeFileSystem.layer),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    ),
  );
});
