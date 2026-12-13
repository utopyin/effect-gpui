import { expect, spyOn, test } from "bun:test";
import { mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { watchBuild } from "../src/build.ts";

async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await Bun.sleep(20);
  }

  throw new Error("Timed out waiting for the watcher");
}

test("watchBuild handles atomic saves, keeps the last good bundle and tracks new imports", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gpui-watch-"));
  const entry = join(dir, "index.ts");
  const dependency = join(dir, "value.ts");
  const output = join(dir, "app", "main.js");
  const read = () => Bun.file(output).text();

  await Bun.write(entry, 'export default "first"');
  const close = await watchBuild(entry, join(dir, "app"));
  const errors = spyOn(console, "error").mockImplementation(() => {});

  try {
    expect(await read()).toContain("first");
    // Allow macOS to finish registering the directory with FSEvents.
    await Bun.sleep(100);
    await Bun.write(entry, "export const =");
    await until(() => errors.mock.calls.length > 0);
    expect(await read()).toContain("first");
    await Bun.write(dependency, 'export default "second"');
    await Bun.write(entry + ".new", 'export { default } from "./value.ts"');
    await rename(entry + ".new", entry);
    await until(async () => (await read()).includes("second"));
    await Bun.write(dependency, 'export default "third"');
    await until(async () => (await read()).includes("third"));
  } finally {
    errors.mockRestore();
    close();
    await rm(dir, { recursive: true, force: true });
  }
});
