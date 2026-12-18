import { Effect, FileSystem, Option, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { homedir } from "node:os";

const folders = [
  homedir() + "/Applications",
  "/Applications",
  "/Applications/Utilities",
  "/System/Applications",
  "/System/Applications/Utilities",
];

export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1, -4);

export const makeScanApplications = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;

  const scan = Effect.gen(function* () {
    const groups = yield* Effect.forEach(
      folders,
      (folder) =>
        fs.readDirectoryEntries(folder).pipe(
          Effect.map((entries) =>
            entries
              .filter(
                ({ name, type }) =>
                  !name.startsWith(".") &&
                  name.endsWith(".app") &&
                  (type === "Directory" || type === "SymbolicLink"),
              )
              .map(({ name }) => folder + "/" + name),
          ),
          Effect.orElseSucceed(() => []),
        ),
      { concurrency: "unbounded" },
    );
    const apps = groups.flat();

    if (
      yield* fs
        .exists("/System/Library/CoreServices/Finder.app")
        .pipe(Effect.orElseSucceed(() => false))
    ) {
      apps.push("/System/Library/CoreServices/Finder.app");
    }

    return apps.sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  });

  return scan;
});

// Reconcile periodically too, since ~/Applications may not exist when we start.
export const changes = Stream.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const scan = yield* makeScanApplications;
    const watches = folders.map((path) => fs.watch(path).pipe(Stream.catch(() => Stream.empty)));

    return Stream.mergeAll(watches, { concurrency: "unbounded" }).pipe(
      Stream.debounce("250 millis"),
      Stream.merge(Stream.tick("30 seconds")),
      Stream.mapEffect(() => scan),
      Stream.changesWith((a, b) => a.length === b.length && a.every((path, i) => path === b[i])),
    );
  }),
);

export function results(paths: readonly string[], query: string, recent: readonly string[]) {
  const needle = query.trim().toLowerCase().replace(/\s/g, "");

  const rank = (path: string) => {
    const name = nameOf(path).toLowerCase().replace(/\s/g, "");
    const index = recent.indexOf(path);
    const bonus = index < 0 ? 0 : (index - recent.length) / (recent.length + 1);

    if (name === needle) return -2;
    if (name.startsWith(needle)) return bonus;
    if (name.includes(needle)) return 2 + bonus;

    let offset = 0;

    for (const char of needle) {
      const match = name.indexOf(char, offset);
      if (match < 0) return Infinity;
      offset = match + 1;
    }

    return 4 + offset / (name.length + 1) + bonus;
  };

  return paths
    .map((path) => ({ path, score: rank(path) }))
    .filter((item) => Number.isFinite(item.score))
    .sort((a, b) => a.score - b.score)
    .map((item) => item.path);
}

// AppKit resolves icons even for bundles that use asset catalogs. Send paths as
// arguments, never interpolate them into the script.
const icons = `
ObjC.import("AppKit")
function run(paths) {
  return JSON.stringify(paths.map(path => {
    try {
      const image = $.NSWorkspace.sharedWorkspace.iconForFile(path)
      const canvas = $.NSImage.alloc.initWithSize($.NSMakeSize(32,32))
      canvas.lockFocus
      image.drawInRectFromRectOperationFraction($.NSMakeRect(0,0,32,32), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1)
      canvas.unlockFocus
      const bitmap = $.NSBitmapImageRep.imageRepWithData(canvas.TIFFRepresentation)
      const png = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary)
      return ObjC.unwrap(png.base64EncodedStringWithOptions(0))
    } catch { return "" }
  }))
}`;

const makeLoadIcons = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const decode = Schema.decodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

  return (paths: readonly string[]) =>
    Effect.gen(function* () {
      const output = yield* spawner.string(
        ChildProcess.make("/usr/bin/osascript", ["-l", "JavaScript", "-e", icons, ...paths]),
      );

      const data = yield* decode(output);

      return Object.fromEntries(
        paths.map((path, i) => [path, data[i] ? "data:image/png;base64," + data[i] : ""]),
      );
    }).pipe(Effect.orElseSucceed(() => Object.fromEntries(paths.map((path) => [path, ""]))));
});

const CachedIcon = Schema.Struct({ modified: Schema.Finite, icon: Schema.String });
const IconCache = Schema.fromJsonString(Schema.Record(Schema.String, CachedIcon));

// Key the subscription by the installed apps so typing never cancels a batch.
export const applicationIcons = (
  paths: readonly string[],
  directory = homedir() + "/Library/Caches/local.effect-gpui.launcher",
) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const load = yield* makeLoadIcons;
      const file = directory + "/icons-v1.json";

      const saved = yield* fs.readFileString(file).pipe(
        Effect.flatMap(Schema.decodeEffect(IconCache)),
        Effect.orElseSucceed((): typeof IconCache.Type => ({})),
      );

      const items = yield* Effect.forEach(
        paths,
        (path) =>
          fs.stat(path).pipe(
            Effect.map(({ mtime }) => Option.getOrUndefined(mtime)?.getTime()),
            Effect.orElseSucceed(() => undefined),
            Effect.map((modified) => ({ path, modified })),
          ),
        { concurrency: 16 },
      );

      const cache: Record<string, typeof CachedIcon.Type> = {};
      const hits: Record<string, string> = {};

      const missing = [];

      for (const item of items) {
        const entry = saved[item.path];

        if (
          entry &&
          entry.modified === item.modified &&
          entry.icon.startsWith("data:image/png;base64,")
        ) {
          cache[item.path] = entry;
          hits[item.path] = entry.icon;
        } else {
          missing.push(item);
        }
      }

      // AppKit runs in a separate process. Return the first page before warming the rest.
      const batches = Stream.fromArray(missing).pipe(
        Stream.grouped(16),
        Stream.mapEffect((batch) =>
          Effect.gen(function* () {
            const loaded = yield* load(batch.map(({ path }) => path));

            for (const { path, modified } of batch) {
              const icon = loaded[path];
              if (modified !== undefined && icon) cache[path] = { modified, icon };
            }

            return loaded;
          }),
        ),
      );

      const save = Effect.gen(function* () {
        if (!missing.length && paths.length === Object.keys(saved).length) return;
        if (!Object.keys(cache).length) return yield* fs.remove(file, { force: true });

        yield* fs.makeDirectory(directory, { recursive: true });
        const temp = yield* fs.makeTempFileScoped({ directory });
        const json = yield* Schema.encodeEffect(IconCache)(cache);
        yield* fs.writeFileString(temp, json);
        yield* fs.rename(temp, file);
      }).pipe(Effect.scoped, Effect.ignore);

      return Stream.make(hits).pipe(Stream.concat(batches), Stream.onEnd(save));
    }),
  );
