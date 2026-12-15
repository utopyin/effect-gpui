import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { expect } from "expect";
import { mkdir, readFile, writeFile, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp, watchBuild } from "../src/build.ts";

async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await sleep(20);
  }

  throw new Error("Timed out waiting for the watcher");
}

test("watchBuild handles atomic saves, keeps the last good bundle and tracks new imports", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "gpui-watch-"));
  const entry = join(dir, "index.ts");
  const dependency = join(dir, "value.ts");
  const output = join(dir, "app", "main.js");
  const read = () => readFile(output, "utf8");

  await writeFile(entry, 'export default "first"');
  const close = await watchBuild(entry, join(dir, "app"));
  const errors = t.mock.method(console, "error", () => {});

  try {
    expect(await read()).toContain("first");
    // Allow macOS to finish registering the directory with FSEvents.
    await sleep(100);
    await writeFile(entry, "export const =");
    await until(() => errors.mock.calls.length > 0);
    expect(await read()).toContain("first");
    await writeFile(dependency, 'export default "second"');
    await writeFile(entry + ".new", 'export { default } from "./value.ts"');
    await rename(entry + ".new", entry);
    await until(async () => (await read()).includes("second"));
    await writeFile(dependency, 'export default "third"');
    await until(async () => (await read()).includes("third"));
  } finally {
    errors.mock.restore();
    close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("Rolldown inlines dynamic imports and resolves production exports for QuickJS", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "gpui compile "));

  t.after(() => rm(dir, { recursive: true, force: true }));
  const dep = join(dir, "node_modules", "demo");
  const entry = join(dir, "index.ts");
  const out = join(dir, "app");

  await mkdir(dep, { recursive: true });

  await writeFile(
    join(dep, "package.json"),
    JSON.stringify({
      exports: { production: "./prod.ts", default: "./missing.ts" },
    }),
  );
  await writeFile(join(dep, "prod.ts"), 'export default "production export"');
  await writeFile(
    entry,
    'export const hot: boolean = __EFFECT_GPUI_HOT__; export const load = () => import("demo");',
  );

  for (const hot of [false, true]) {
    const result = await buildApp(entry, out, { hot });
    expect(result.output.map((file) => file.fileName)).toEqual(["main.js"]);
    const code = await readFile(join(out, "main.js"), "utf8");
    const app = await import(`data:text/javascript,${encodeURIComponent(code)}`);

    expect(app.hot).toBe(hot);
    expect((await app.load()).default).toBe("production export");
  }
});

test("an unresolved package fails the build before replacing main.js", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "gpui-import-"));

  t.after(() => rm(dir, { recursive: true, force: true }));
  const entry = join(dir, "index.ts");

  await writeFile(join(dir, "main.js"), "previous");
  await writeFile(entry, 'import "missing-gpui-package";');

  await expect(buildApp(entry, dir)).rejects.toMatchObject({ _tag: "BuildError" });
  expect(await readFile(join(dir, "main.js"), "utf8")).toBe("previous");
});
