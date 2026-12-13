import { buildApp, watchApp } from "effect-gpui/build";

const fixture = process.argv.includes("--fixture");
const watch = process.argv.includes("--watch");
const outdir = fixture ? "../dist/fixture" : watch ? "../dist/dev" : "../dist/app";
const entry = fixture ? "../test/shell.ts" : "main.ts";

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
        name: "Task board",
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
      `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`,
    );
  }
}

if (watch) await watchApp(entry, outdir, { prepare });
else await buildApp(entry, outdir, { prepare, hot: process.argv.includes("--hot") });
