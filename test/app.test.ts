import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { expect } from "expect";
import { readFile, writeFile, chmod, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Effect, Exit } from "effect";
import { Command } from "effect/cli";
import { build, check, defineApp } from "../src/build.ts";
import { command } from "../src/cli.ts";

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
      entry: join(dir, "main.ts"),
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
        entry: join(dir, "main.ts"),
        fixtures: { fixture: join(dir, "fixture.ts") },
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
    const app = defineApp({ name: "Demo", entry: join(dir, "main.ts"), outdir: join(dir, "dist") });
    const exit = await runEffect(build(app, { target: "missing" }));

    expect(Exit.isFailure(exit)).toBe(true);
  }));

test("the CLI builds a fixture into its own folder", () =>
  withApp(async (dir) => {
    const app = defineApp({
      name: "Demo",
      entry: join(dir, "main.ts"),
      outdir: join(dir, "dist"),
      fixtures: { fixture: join(dir, "fixture.ts") },
    });

    const cli = Command.runWith(command(app), { version: "1.0.0" });
    const exit = await runEffect(cli(["build", "--target", "fixture"]));

    expect(Exit.isSuccess(exit)).toBe(true);
    expect(await readFile(join(dir, "dist", "fixture", "main.js"), "utf8")).toContain("fixture");
  }));
