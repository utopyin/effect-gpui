import { Effect, FileSystem, Path } from "effect";

export function hostPackage(platform: NodeJS.Platform, arch: string) {
  const file = platform === "win32" ? "effect-gpui-host.exe" : "effect-gpui-host";
  return { file, specifier: `@effect-gpui/host-${platform}-${arch}/bin/${file}` };
}

// Keep the display name in the config, even when it isn't a valid filename.
function fileName(displayName: string, platform: NodeJS.Platform) {
  const invalid = platform === "win32" ? /[\\/:*?"<>|\p{Cc}]/gu : /[/\p{Cc}]/gu;

  const name =
    displayName
      .replace(invalid, "-")
      .trim()
      .replace(/[. ]+$/, "") || "effect-gpui-app";

  if (platform === "win32" && /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\.|$)/i.test(name)) {
    return `_${name}`;
  }

  return name;
}

/** Stage the executable and the directory that the host loads with no arguments. */
export const stageBundle = Effect.fnUntraced(function* (options: {
  readonly platform: NodeJS.Platform;
  readonly displayName: string;
  readonly host: string;
  readonly runtime?: { readonly name: "node" | "bun"; readonly binary: string };
  readonly source: string;
  readonly out: string;
}) {
  const { platform, displayName, host, source, out } = options;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const name = fileName(displayName, platform);
  const mac = platform === "darwin";
  const app = path.join(out, mac ? `${name}.app` : name);
  const contents = mac ? path.join(app, "Contents") : undefined;
  const bin = contents ? path.join(contents, "MacOS") : app;
  const resources = contents ? path.join(contents, "Resources") : app;

  // A Linux executable called "app" would collide with its resource directory.
  let executable = name;

  if (mac) executable = name.replace(/[^A-Za-z0-9 _.-]/g, "").trim() || "effect-gpui-app";
  else if (platform === "win32") executable += ".exe";
  else if (name.toLowerCase() === "app") executable = "effect-gpui-app";

  const suffix = platform === "win32" ? ".exe" : "";
  const runtimeFile = options.runtime && `effect-gpui-${options.runtime.name}${suffix}`;

  if (executable.toLowerCase() === runtimeFile) executable = `effect-gpui-app${suffix}`;

  const destination = path.join(bin, executable);

  yield* fs.remove(out, { recursive: true, force: true });
  yield* fs.makeDirectory(bin, { recursive: true });
  yield* fs.copy(source, path.join(resources, "app"));
  yield* fs.copyFile(host, destination);

  if (platform !== "win32") yield* fs.chmod(destination, 0o755);

  if (options.runtime && runtimeFile) {
    const runtime = path.join(bin, runtimeFile);

    yield* fs.copyFile(options.runtime.binary, runtime);

    if (platform !== "win32") yield* fs.chmod(runtime, 0o755);
  }

  return { app, name, executable, contents };
});
