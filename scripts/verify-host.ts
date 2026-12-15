// The release runner packs binaries from other operating systems. Check their
// file headers without trying to run them on the publishing machine.
import { accessSync, constants, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const targets = new Map([
  ["darwin-arm64", "aarch64-apple-darwin"],
  ["darwin-x64", "x86_64-apple-darwin"],
  ["linux-arm64", "aarch64-unknown-linux-gnu"],
  ["linux-x64", "x86_64-unknown-linux-gnu"],
  ["win32-arm64", "aarch64-pc-windows-msvc"],
  ["win32-x64", "x86_64-pc-windows-msvc"],
]);

export const executable = (target: string) =>
  target.startsWith("win32-") ? "effect-gpui-host.exe" : "effect-gpui-host";

function matches(binary: Buffer, platform: string, cpu: string) {
  if (binary.length < 64) return false;

  switch (platform) {
    case "darwin":
      // Mach-O 64-bit magic, cputype and MH_EXECUTE.
      return (
        binary.readUInt32LE(0) === 0xfeedfacf &&
        binary.readUInt32LE(4) === (cpu === "arm64" ? 0x100000c : 0x1000007) &&
        binary.readUInt32LE(12) === 2
      );
    case "linux":
      // Little-endian ELF64 and e_machine.
      return (
        binary.readUInt32BE(0) === 0x7f454c46 &&
        binary.readUInt16LE(4) === 0x0102 &&
        binary.readUInt16LE(18) === (cpu === "arm64" ? 183 : 62)
      );
    case "win32": {
      // The DOS header points to the PE signature and COFF machine field.
      const offset = binary.readUInt32LE(0x3c);

      return (
        binary.readUInt16LE(0) === 0x5a4d &&
        offset + 6 <= binary.length &&
        binary.readUInt32LE(offset) === 0x4550 &&
        binary.readUInt16LE(offset + 4) === (cpu === "arm64" ? 0xaa64 : 0x8664)
      );
    }
    default:
      return false;
  }
}

export function verifyHost(dir: string) {
  const { name, os, cpu } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const target = `${os[0]}-${cpu[0]}`;

  if (!targets.has(target) || name !== `@effect-gpui/host-${target}`) {
    throw new Error(`Invalid host package metadata in ${dir}`);
  }

  const file = join(dir, "bin", executable(target));

  if (!lstatSync(file).isFile() || !matches(readFileSync(file), os[0], cpu[0])) {
    throw new Error(`Expected a ${target} executable at ${file}`);
  }

  if (os[0] !== "win32") accessSync(file, constants.X_OK);
}

if (import.meta.main) {
  // prepack runs inside one host package; the release preflight checks all six.
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));

  if (pkg.name === "effect-gpui") {
    for (const target of targets.keys()) verifyHost(join("packages", `host-${target}`));
  } else {
    verifyHost(process.cwd());
  }
}
