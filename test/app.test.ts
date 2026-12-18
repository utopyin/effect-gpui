import { pathToFileURL } from "node:url";
import fixture from "./fixtures/platform.ts";
import { execFileSync, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { expect } from "expect";
import { readFile, writeFile, chmod, mkdtemp, rm, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Effect, Exit } from "effect";
import { Command } from "effect/cli";
import { build, check, defineApp, hostBinary } from "../src/build.ts";
import { command } from "../src/cli.ts";
import * as Platform from "../src/platform.ts";

const source = (path: string, platform = Platform.embedded) => ({
  url: pathToFileURL(path).href,
  platform,
});

async function withApp(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "gpui-app-"));

  try {
    await writeFile(join(dir, "main.ts"), 'export default "app"');
    await writeFile(join(dir, "fixture.ts"), 'export default "fixture"');
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const runEffect = <A, E>(effect: Effect.Effect<A, E, NodeServices.NodeServices>) =>
  Effect.runPromiseExit(effect.pipe(Effect.provide(NodeServices.layer)));

test("build writes the bundle, the host config and assets, and skips unchanged files", () =>
  withApp(async (dir) => {
    let calls = 0;

    const app = defineApp({
      name: "Demo App",
      entry: source(join(dir, "main.ts")),
      outdir: join(dir, "dist"),
      version: "1.0.0",
      desktop: { window: { width: 320 } },
      assets: () => {
        calls++;
        return { "icons/dot.svg": "<svg/>" };
      },
    });

    expect(Exit.isSuccess(await runEffect(build(app)))).toBe(true);

    const outdir = join(dir, "dist", "app");
    const config = JSON.parse(await readFile(join(outdir, "effect-gpui.json"), "utf8"));

    expect(config).toEqual({
      name: "Demo App",
      id: "local.effect-gpui.demo-app",
      version: "1.0.0",
      window: { width: 320 },
    });

    expect(await readFile(join(outdir, "main.js"), "utf8")).toContain("app");
    expect(await readFile(join(outdir, "icons/dot.svg"), "utf8")).toBe("<svg/>");

    const before = (await stat(join(outdir, "icons/dot.svg"))).mtimeMs;

    await sleep(20);
    await runEffect(build(app));

    expect(calls).toBe(2);
    expect((await stat(join(outdir, "icons/dot.svg"))).mtimeMs).toBe(before);
  }));

test(
  "check runs the app's chosen host for every target",
  { skip: process.platform === "win32" },
  () =>
    withApp(async (dir) => {
      const host = join(dir, "test host");

      await writeFile(host, '#!/bin/sh\nprintf "%s %s\\n" "$1" "$2" >> "$0.log"\n');
      await chmod(host, 0o755);

      const outdir = join(dir, "dist");

      const app = defineApp({
        name: "Demo",
        entry: source(join(dir, "main.ts")),
        fixtures: { fixture: source(join(dir, "fixture.ts")) },
        outdir,
        host,
      });

      expect(Exit.isSuccess(await runEffect(check(app)))).toBe(true);

      expect(await readFile(host + ".log", "utf8")).toBe(
        `check ${join(outdir, "app")}\ncheck ${join(outdir, "fixture")}\n`,
      );
    }),
);

test("build fails on an unknown target", () =>
  withApp(async (dir) => {
    const app = defineApp({
      name: "Demo",
      entry: source(join(dir, "main.ts")),
      outdir: join(dir, "dist"),
    });

    const exit = await runEffect(build(app, { target: "missing" }));

    expect(Exit.isFailure(exit)).toBe(true);
  }));

test("the CLI builds a fixture into its own folder", () =>
  withApp(async (dir) => {
    const app = defineApp({
      name: "Demo",
      entry: source(join(dir, "main.ts")),
      outdir: join(dir, "dist"),
      fixtures: { fixture: source(join(dir, "fixture.ts")) },
    });

    const cli = Command.runWith(command(app), { version: "1.0.0" });
    const exit = await runEffect(cli(["build", "--target", "fixture"]));

    expect(Exit.isSuccess(exit)).toBe(true);
    expect(await readFile(join(dir, "dist", "fixture", "main.js"), "utf8")).toContain("fixture");
  }));

test("the provided platform selects the engine and resolves runtime imports", () =>
  withApp(async (dir) => {
    const Node = await import("../src/node.ts");
    const Bun = await import("../src/bun.ts");
    const entry = join(dir, "main.ts");

    const app = (platform: Platform.Target) =>
      defineApp({ name: "Platform", entry: source(entry, platform), outdir: join(dir, "dist") });

    const node = await Effect.runPromise(Platform.current.pipe(Effect.provide(Node.layer)));
    const bun = await Effect.runPromise(Platform.current.pipe(Effect.provide(Bun.layer)));

    await writeFile(entry, 'export { readFile } from "node:fs/promises"');
    const out = await Effect.runPromise(build(app(node)).pipe(Effect.provide(NodeServices.layer)));
    const config = async () => JSON.parse(await readFile(join(out, "effect-gpui.json"), "utf8"));

    expect((await config()).runtime).toBe("node");
    expect(await readFile(join(out, "main.js"), "utf8")).toContain("node:fs/promises");

    await writeFile(entry, 'export { Database } from "bun:sqlite"');

    await Effect.runPromise(build(app(bun)).pipe(Effect.provide(NodeServices.layer)));

    expect((await config()).runtime).toBe("bun");
    expect(await readFile(join(out, "main.js"), "utf8")).toContain("bun:sqlite");

    await writeFile(entry, 'export default "embedded"');
    await Effect.runPromise(build(app(Platform.embedded)).pipe(Effect.provide(NodeServices.layer)));
    expect((await config()).runtime).toBeUndefined();
  }));

test("the default app entry gets filesystem services on Bun and Node", () =>
  withApp(async (dir) => {
    const platforms = { bun: await import("../src/bun.ts"), node: await import("../src/node.ts") };

    await writeFile(join(dir, "sample.txt"), "from the app process");

    const script = `
      globalThis.__runtime = { native: true, session: 0, commit: console.log };
      await import("./app/main.js");
      const app = globalThis.__runtime.app;
      await app.start();
      app.dispose();
    `;

    for (const engine of ["bun", "node"] as const) {
      const app = await Effect.runPromise(fixture.pipe(Effect.provide(platforms[engine].layer)));
      await Effect.runPromise(
        build({ ...app, outdir: dir }).pipe(Effect.provide(NodeServices.layer)),
      );

      const args = engine === "node" ? ["--input-type=module", "-e", script] : ["-e", script];
      const output = execFileSync(engine, args, { cwd: dir, encoding: "utf8", timeout: 10000 });

      expect(output).toContain("from the app process");
    }
  }));

test("the app and fixture retain their own targets when built together", () =>
  withApp(async (dir) => {
    const Bun = await import("../src/bun.ts");
    const Node = await import("../src/node.ts");

    const application = Effect.gen(function* () {
      const main = yield* fixture.pipe(Effect.provide(Bun.layer));
      const other = yield* fixture.pipe(Effect.provide(Node.layer));

      return defineApp({ ...main, fixtures: { other: other.entry }, outdir: dir });
    });

    const app = await Effect.runPromise(application);
    const cli = Command.runWith(command(app), { version: "1.0.0" });

    for (const [target, engine] of [
      ["app", "bun"],
      ["other", "node"],
    ] as const) {
      const exit = await runEffect(cli(["build", "--target", target]));

      expect(Exit.isSuccess(exit)).toBe(true);
      const config = await readFile(join(dir, target, "effect-gpui.json"), "utf8");

      expect(JSON.parse(config).runtime).toBe(engine);
    }
  }));

for (const engine of ["quickjs", "bun", "node"] as const) {
  test(`${engine} awaits asynchronous services and props and reports startup failures`, (t) =>
    withApp(async (dir) => {
      const { default: main } = await import("./fixtures/custom-app.ts");
      const { layer } = await import("./fixtures/custom-platform.ts");
      const app = await Effect.runPromise(main.pipe(Effect.provide(layer)));
      const entry = { ...app.entry, platform: { ...app.entry.platform, engine } };

      const out = await Effect.runPromise(
        build({ ...app, entry, outdir: dir }).pipe(Effect.provide(NodeServices.layer)),
      );

      const file = join(out, "main.js");
      const bundle = await readFile(file, "utf8");
      const binary = hostBinary();
      const native = existsSync(binary);

      // The JS-only CI job runs before the Rust host is built.
      if (!native) t.diagnostic("Testing the bundle without a local Rust host");

      for (const stage of ["success", "layer", "props"]) {
        await writeFile(file, `globalThis.failStartup = "${stage}";\n${bundle}`);

        const run = native
          ? spawnSync(binary, ["check", out, "--print-tree"], { encoding: "utf8", timeout: 10000 })
          : spawnSync(
              engine === "bun" ? "bun" : "node",
              [
                "--input-type=module",
                "-e",
                `
              globalThis.__runtime = { native: true, session: 0, commit: console.log };
              await import("./app/main.js");
              const app = globalThis.__runtime.app;
              await app.start();
              app.dispose();
            `,
              ],
              { cwd: dir, encoding: "utf8", timeout: 10000 },
            );
        const output = run.stdout + run.stderr;

        if (run.error) throw run.error;

        if (stage === "success") {
          expect(run.status).toBe(0);
          expect(output).toContain("hello/world");
        } else {
          expect(run.status).not.toBe(0);
          expect(output).toContain(stage + " failed");
          expect(output).not.toContain("hello/world");
        }

        expect(output.match(/released greeting/g) ?? []).toHaveLength(stage === "layer" ? 0 : 1);
      }
    }));
}
