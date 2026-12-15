// Build the release effect-gpui-host and place it in this platform's package.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chmod, copyFile, mkdir } from "node:fs/promises";

const root = fileURLToPath(new URL("../", import.meta.url));
const name = `host-${process.platform}-${process.arch}`;
const bin = `${root}packages/${name}/bin`;

if (!existsSync(`${root}packages/${name}/package.json`)) {
  console.error(`There's no ${name} package for this platform yet.`);
  process.exit(1);
}

execFileSync("cargo", ["+1.100.1", "build", "--release", "--locked"], {
  cwd: `${root}crates/host`,
  stdio: "inherit",
});

await mkdir(bin, { recursive: true });
await copyFile(`${root}crates/host/target/release/effect-gpui-host`, `${bin}/effect-gpui-host`);
await chmod(`${bin}/effect-gpui-host`, 0o755);

console.log(`Copied effect-gpui-host into packages/${name}/bin`);
