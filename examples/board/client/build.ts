import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildApp, watchApp } from "effect-gpui/build";

const fixture = process.argv.includes("--fixture");
const watch = process.argv.includes("--watch");
const outdir = fixture ? "../dist/fixture" : watch ? "../dist/dev" : "../dist/app";
const entry = fixture ? "../test/shell.ts" : "main.ts";
const name = "Orbit";

const bundle =
  !fixture && !watch && !process.argv.includes("--hot") && !process.argv.includes("--no-bundle");

async function write(path: string, contents: string) {
  const file = Bun.file(path);
  if ((await file.exists()) && (await file.text()) === contents) return;
  await Bun.write(file, contents);
}

async function prepare() {
  // Refresh only changed asset modules in the long-running Bun process.
  const version = (path: string) => Bun.file(path).lastModified;

  const { icons } = (await import(
    `./icons.ts?v=${version("icons.ts")}`
  )) as typeof import("./icons.ts");

  const { host, port, rpcPath } = (await import(
    `../settings.ts?v=${version("../settings.ts")}`
  )) as typeof import("../settings.ts");

  await write(
    `${outdir}/gpui-shell.json`,
    JSON.stringify(
      {
        id: "local.effect-gpui.board",
        name,
        version: "0.1.0",
        "shell-version": "0.13.0",
        entry: "main.js",
        capabilities: {
          network: { http: [{ scheme: "http", host, port, methods: ["POST"], paths: [rpcPath] }] },
        },
      },
      null,
      2,
    ),
  );

  for (const [name, body] of Object.entries(icons)) {
    await write(
      `${outdir}/icons/${name}.svg`,
      `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18" fill="black">${body}</svg>`,
    );
  }
}

async function run(...cmd: string[]) {
  const proc = Bun.spawn(cmd, { stdout: "inherit", stderr: "inherit" });
  if ((await proc.exited) !== 0) throw new Error(`${cmd.join(" ")} failed`);
}

// Wrap the built app in an unsigned macOS .app, then a drag-to-install .dmg.
async function release() {
  const shell = Bun.which("gpui-shell", { PATH: resolve("node_modules/.bin") }) ?? "gpui-shell";
  const out = resolve("../dist/bundle");

  await rm(out, { recursive: true, force: true });
  await run(shell, "bundle", "--dir", resolve(outdir), "--icon", resolve("icon.png"), "--out", out);

  if (process.platform !== "darwin") return;

  const app = join(out, `${name}.app`);
  const dmg = resolve(`../dist/${name}.dmg`);
  const staging = await mkdtemp(join(tmpdir(), "orbit-dmg-"));

  try {
    await run("cp", "-R", app, staging);
    await symlink("/Applications", join(staging, "Applications"));

    const flags = ["-quiet", "-volname", name, "-srcfolder", staging, "-ov", "-format", "UDZO"];
    await run("hdiutil", "create", ...flags, dmg);

    console.log(`Packaged ${dmg}`);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

if (watch) await watchApp(entry, outdir, { prepare });
else {
  await buildApp(entry, outdir, { prepare, hot: process.argv.includes("--hot") });
  console.log(`Built ${entry} in ${resolve(outdir)}`);
  if (bundle) await release();
}
