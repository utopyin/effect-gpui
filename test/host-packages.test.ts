import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { executable, targets } from "../scripts/verify-host.ts";
import { hostPackage } from "../src/packaging.ts";

const read = (file: string) =>
  JSON.parse(readFileSync(new URL("../" + file, import.meta.url), "utf8"));

test("the release group pins a matching optional package for every native host", () => {
  const root = read("package.json");
  const hosts = Array.from(targets.keys(), (target) => "@effect-gpui/host-" + target);

  const group = read(".changeset/config.json").fixed.find((names: string[]) =>
    names.includes(root.name),
  );

  assert.deepEqual(new Set(group), new Set([root.name, ...hosts]));

  for (const target of targets.keys()) {
    const pkg = read("packages/host-" + target + "/package.json");
    const [platform, arch] = target.split("-");
    const file = "bin/" + executable(target);

    assert.equal(pkg.name, "@effect-gpui/host-" + target);
    assert.equal(pkg.version, root.version);
    assert.equal(root.optionalDependencies[pkg.name], root.version);
    assert.deepEqual(pkg.os, [platform]);
    assert.deepEqual(pkg.cpu, [arch]);
    assert.deepEqual(pkg.libc, platform === "linux" ? ["glibc"] : undefined);
    assert.deepEqual(pkg.files, [file]);
    assert.equal(hostPackage(pkg.os[0], pkg.cpu[0]).specifier, pkg.name + "/" + file);
  }
});
