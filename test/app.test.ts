import { expect, test } from "bun:test";
import { chmod, mkdtemp, rm, stat } from "node:fs/promises";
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
    await Bun.write(join(dir, "main.ts"), 'export default "app"');
    await Bun.write(join(dir, "fixture.ts"), 'export default "fixture"');
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const runEffect = <A, E>(effect: Effect.Effect<A, E, NodeServices.NodeServices>) =>
  Effect.runPromiseExit(effect.pipe(Effect.provide(NodeServices.layer)));

test("build writes the bundle, the manifest and assets, and skips unchanged files", () =>
  withApp(async (dir) => {
    let calls = 0;

    const app = defineApp({
      name: "Demo",
      entry: join(dir, "main.ts"),
      outdir: join(dir, "dist"),
      manifest: { id: "local.demo", version: "1.0.0", capabilities: { clipboard: true } },
      assets: () => {
        calls++;
        return { "icons/dot.svg": "<svg/>" };
      },
    });

    expect(Exit.isSuccess(await runEffect(build(app)))).toBe(true);

    const outdir = join(dir, "dist", "app");
    const manifest = await Bun.file(join(outdir, "gpui-shell.json")).json();

    expect(Object.keys(manifest)).toEqual([
      "id",
      "name",
      "version",
      "shell-version",
      "entry",
      "capabilities",
    ]);

    expect(manifest).toMatchObject({ name: "Demo", "shell-version": "0.13.0", entry: "main.js" });
    expect(await Bun.file(join(outdir, "main.js")).text()).toContain("app");
    expect(await Bun.file(join(outdir, "icons/dot.svg")).text()).toBe("<svg/>");

    const before = (await stat(join(outdir, "icons/dot.svg"))).mtimeMs;

    await Bun.sleep(20);
    await runEffect(build(app));

    expect(calls).toBe(2);
    expect((await stat(join(outdir, "icons/dot.svg"))).mtimeMs).toBe(before);
  }));

test.skipIf(process.platform === "win32")(
  "check runs the app's chosen shell for every target",
  () =>
    withApp(async (dir) => {
      const shell = join(dir, "test shell");

      await Bun.write(shell, '#!/bin/sh\nprintf "%s %s\\n" "$1" "$2" >> "$0.log"\n');
      await chmod(shell, 0o755);

      const outdir = join(dir, "dist");

      const app = defineApp({
        name: "Demo",
        entry: join(dir, "main.ts"),
        fixtures: { fixture: join(dir, "fixture.ts") },
        outdir,
        shell,
      });

      expect(Exit.isSuccess(await runEffect(check(app)))).toBe(true);

      expect(await Bun.file(shell + ".log").text()).toBe(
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
    expect(await Bun.file(join(dir, "dist", "fixture", "main.js")).text()).toContain("fixture");
  }));
