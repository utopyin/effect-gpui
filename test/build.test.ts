import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { expect } from "expect";
import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { mkdir, readFile, writeFile, mkdtemp, rename, rm, stat, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildApp, watchBuild } from "../src/build.ts";
import { hostPackage, stageBundle } from "../src/packaging.ts";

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

test("prebuilt host paths use npm platform names and the native executable extension", () => {
  for (const arch of ["arm64", "x64"]) {
    for (const platform of ["darwin", "linux", "win32"] as const) {
      const file = platform === "win32" ? "effect-gpui-host.exe" : "effect-gpui-host";

      expect(hostPackage(platform, arch)).toEqual({
        file,
        specifier: `@effect-gpui/host-${platform}-${arch}/bin/${file}`,
      });
    }
  }
});

test("bundles stage the executable and assets where each native host looks for them", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "gpui-bundle-"));

  t.after(() => rm(dir, { recursive: true, force: true }));
  const host = join(dir, "host");
  const source = join(dir, "app");
  const out = join(dir, "bundle");

  await mkdir(join(source, "icons"), { recursive: true });
  await writeFile(host, "binary", { mode: 0o644 });
  const runtime = { name: "bun", binary: join(dir, "bun") } as const;

  await writeFile(runtime.binary, "runtime");
  await writeFile(join(source, "main.js"), "entry");
  await writeFile(join(source, "icons", "mark.svg"), "asset");

  for (const [platform, displayName, folder, executable, resources] of [
    ["darwin", "A Demo", "A Demo.app", "Contents/MacOS/A Demo", "Contents/Resources/app"],
    ["linux", "A Demo", "A Demo", "A Demo", "app"],
    ["win32", "A Demo", "A Demo", "A Demo.exe", "app"],
    ["win32", "CON", "_CON", "_CON.exe", "app"],
    ["linux", "effect-gpui-bun", "effect-gpui-bun", "effect-gpui-app", "app"],
    ["linux", "app", "app", "effect-gpui-app", "app"],
    ["linux", "../demo", "..-demo", "..-demo", "app"],
  ] as const) {
    const { app } = await Effect.runPromise(
      stageBundle({ platform, displayName, host, source, out, runtime }).pipe(
        Effect.provide(NodeServices.layer),
      ),
    );

    const engine = platform === "win32" ? "effect-gpui-bun.exe" : "effect-gpui-bun";

    expect(await readFile(join(app, dirname(executable), engine), "utf8")).toBe("runtime");
    expect(await readdir(out)).toEqual([folder]);
    expect(app).toBe(join(out, folder));
    expect(await readFile(join(app, executable), "utf8")).toBe("binary");
    expect(await readFile(join(app, resources, "main.js"), "utf8")).toBe("entry");
    expect(await readFile(join(app, resources, "icons", "mark.svg"), "utf8")).toBe("asset");

    if (platform !== "win32" && process.platform !== "win32") {
      expect((await stat(join(app, executable))).mode & 0o777).toBe(0o755);
    }
  }
});
