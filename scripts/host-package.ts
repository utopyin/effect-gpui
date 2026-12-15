// Build natively by default. Pass --target <Rust triple> for a cross build.
import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { executable, targets, verifyHost } from "./verify-host.ts";

const {
  values: { target },
} = parseArgs({ options: { target: { type: "string" } } });
const platform =
  target === undefined
    ? `${process.platform}-${process.arch}`
    : Array.from(targets).find(([, triple]) => triple === target)?.[0];

if (!platform || !targets.has(platform)) {
  throw new Error(`No host package for ${target ?? platform}`);
}

const root = resolve(import.meta.dirname, "..");
const host = join(root, "crates", "host");
const dir = join(root, "packages", `host-${platform}`);
const binary = executable(platform);
const args = ["+1.100.1", "build", "--release", "--locked"];

if (target) args.push("--target", target);

execFileSync("cargo", args, { cwd: host, stdio: "inherit" });

const out = resolve(host, process.env.CARGO_TARGET_DIR ?? "target", target ?? "", "release");
const dest = join(dir, "bin", binary);

await mkdir(join(dir, "bin"), { recursive: true });
await copyFile(join(out, binary), dest);
await chmod(dest, 0o755);
verifyHost(dir);
console.log(`Copied ${binary} into packages/host-${platform}/bin`);
