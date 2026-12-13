/**
 * The lint plugin's rules against code they must accept and code they must
 * refuse. `bun run test:lint` (Node's test runner, as oxlint loads the plugin).
 */
import { join } from "node:path";
import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";
import { ROOT } from "../paths.ts";
import { relativeImports } from "../rules/relative-imports.ts";
import { workspaceImports } from "../rules/workspace-imports.ts";
import { workspaceLayers } from "../rules/workspace-layers.ts";
import { statementPadding } from "../rules/statement-padding.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester();
const at = (file: string) => join(ROOT, file);

tester.run("statement-padding", statementPadding, {
  valid: [
    {
      code: `export const load = Effect.fn("Campaigns.load")(function* (id: string) {
  const db = yield* Database;
  const campaign = yield* db.query.campaigns.findFirst({
    where: eq(campaigns.id, id),
  });
  if (!campaign) return yield* new NotFound({ id });

  const url = new URL(campaign.link!);
  url.searchParams.set("campaign", id);

  return { campaign, url: url.toString() } satisfies Loaded;
});`,
      filename: at("domains/campaigns/load.ts"),
    },
    {
      code: `function route(event: Event<Stripe>): void {
  switch (event.type) {
    case "invoice.paid": {
      settle(event.data as Invoice);
      break;
    }
    case "invoice.failed": {
      retry(event.data as Invoice);
      break;
    }
    default:
      break;
  }
}`,
      filename: at("domains/billing/route.ts"),
    },
    {
      code: `function f(e) {\n  if (e instanceof A) throw new X();\n  if (e instanceof B) throw new Y();\n  throw e;\n}`,
    },
    {
      code: `function f(a) {\n  g();\n\n  if (a) return 1;\n\n  return 2;\n}`,
    },
    {
      code: `function f(r) {\n  const url = new URL(r);\n  url.searchParams.set("a", "1");\n  url.hash = "b";\n\n  return url;\n}`,
    },
    {
      code: `function f() {\n  const { headers } = g();\n  headers.set(\n    "a",\n    "1",\n  );\n}`,
    },
    {
      code: `function f(e) {\n  switch (e) {\n    case 1: {\n      a();\n      break;\n    }\n    case 2: {\n      b();\n      break;\n    }\n  }\n}`,
    },
    {
      code: `function f(c) {\n  if (c) {\n    const b = g(c);\n    return b;\n  }\n\n  return 0;\n}`,
    },
    {
      code: `function f(t) {\n  g();\n\n  if (t.a) return 0;\n  if (t.b) return 1;\n  return 2;\n}`,
    },
    {
      code: `function* f() {\n  const a = yield* option(\n    s("A"),\n  );\n  const b = yield* option(\n    s("B"),\n  );\n  const c = b.map(\n    (x) => x,\n  );\n\n  return [a, c];\n}`,
    },
    {
      code: `async function f(id) {\n  g();\n\n  const campaign = await find({\n    id,\n  });\n  if (!campaign) throw new Error("missing");\n  if (campaign.done === null) return;\n\n  return campaign;\n}`,
    },
    {
      code: `function f(v) {\n  g();\n\n  const [a, b] = v.split(":");\n  if (!a || b === undefined) return null;\n\n  return [a, b];\n}`,
    },
    {
      code: `function f(a, b) {\n  g();\n  h();\n\n  if (a) clauses.push(a);\n  if (b) clauses.push(b);\n}`,
    },
    {
      code: `function f(r) {\n  g();\n\n  log(\n    r.a,\n  );\n  log(\n    r.b,\n  );\n}`,
    },
    {
      code: `function f(state) {\n  g();\n  h();\n  const entries = toEntries(state);\n  write({\n    entries,\n  });\n}`,
    },
  ],
  invalid: [
    {
      code: `function total(rows: ReadonlyArray<Row>): number {
  let sum: number = 0;
  for (const row of rows) sum += row.amount;
  log(sum);
  return sum;
}`,
      output: `function total(rows: ReadonlyArray<Row>): number {
  let sum: number = 0;

  for (const row of rows) sum += row.amount;
  log(sum);

  return sum;
}`,
      filename: at("domains/billing/total.ts"),
      errors: 2,
    },
    {
      code: `async function publish(event: Outbound): Promise<void> {
  await queue.send<Outbound>(event, {
    delay: 0,
  });
  await audit(event.id);
}`,
      output: `async function publish(event: Outbound): Promise<void> {
  await queue.send<Outbound>(event, {
    delay: 0,
  });

  await audit(event.id);
}`,
      filename: at("domains/outbox/publish.ts"),
      errors: 1,
    },
    {
      code: `function* f() {\n  g();\n  h();\n  const access = yield* Access;\n  yield* access.assert();\n}`,
      output: `function* f() {\n  g();\n  h();\n  const access = yield* Access;\n\n  yield* access.assert();\n}`,
      errors: 1,
    },
    {
      code: `function* f() {\n  g();\n  h();\n  const worker = yield* getWorker();\n  yield* run(() => worker.stop());\n}`,
      output: `function* f() {\n  g();\n  h();\n  const worker = yield* getWorker();\n\n  yield* run(() => worker.stop());\n}`,
      errors: 1,
    },
    {
      code: `function f(c) {\n  g();\n\n  const contact = find(c);\n  if (!matches(contact)) return null;\n\n  return contact;\n}`,
      output: `function f(c) {\n  g();\n\n  const contact = find(c);\n\n  if (!matches(contact)) return null;\n\n  return contact;\n}`,
      errors: 1,
    },
    {
      code: `function* f() {\n  const a = yield* option(\n    s("A"),\n  );\n  const rows = yield* query(\n    t,\n  );\n\n  return [a, rows];\n}`,
      output: `function* f() {\n  const a = yield* option(\n    s("A"),\n  );\n\n  const rows = yield* query(\n    t,\n  );\n\n  return [a, rows];\n}`,
      errors: 1,
    },
    {
      code: `function f(c) {\n  const contact = g(c);\n  write(contact);\n  h(contact);\n  i();\n}`,
      output: `function f(c) {\n  const contact = g(c);\n\n  write(contact);\n  h(contact);\n  i();\n}`,
      errors: 1,
    },
    {
      code: `function f(a) {\n  g();\n  h();\n  if (a) return 1;\n  return 2;\n}`,
      output: `function f(a) {\n  g();\n  h();\n\n  if (a) return 1;\n  return 2;\n}`,
      errors: 1,
    },
    {
      code: `function f(e) {\n  if (e instanceof A)\n    throw new X();\n  if (e) return 1;\n}`,
      output: `function f(e) {\n  if (e instanceof A)\n    throw new X();\n\n  if (e) return 1;\n}`,
      errors: 1,
    },
  ],
});

const client = at("examples/board/client/main.ts");
const server = at("examples/board/server/main.ts");
const database = at("examples/board/database/database.ts");
const stack = at("examples/board/alchemy.run.ts");

tester.run("relative-imports", relativeImports, {
  valid: [
    { filename: client, code: 'import "./view.ts";' },
    { filename: server, code: 'import "../rpc.ts";' },
    { filename: database, code: 'import "../settings.ts";' },
    { filename: at("examples/board/test/headless.ts"), code: 'import "../client/view.ts";' },
  ],
  invalid: [
    { filename: client, code: 'import "../server/main.ts";', errors: 1 },
    { filename: stack, code: 'import "./client/resource.ts";', errors: 1 },
    { filename: at("src/index.ts"), code: 'import "../examples/counter/main.ts";', errors: 1 },
  ],
});

tester.run("workspace-imports", workspaceImports, {
  valid: [
    { filename: client, code: 'import "effect-gpui/shell";' },
    { filename: stack, code: 'import "@board/client/resource";' },
    { filename: server, code: 'import "@board/database/schema";' },
  ],
  invalid: [
    { filename: client, code: 'import "@board/missing";', errors: 1 },
    { filename: client, code: 'import "@board/database";', errors: 1 },
    // The server already depends on the database. A reverse edge is also a cycle.
    { filename: database, code: 'import "@board/server/resource";', errors: 2 },
  ],
});

tester.run("workspace-layers", workspaceLayers, {
  valid: [{ filename: server, code: 'import "@board/database";' }],
  invalid: [
    { filename: database, code: 'import "@board/client/resource";', errors: 1 },
    { filename: at("src/index.ts"), code: 'import "@example/counter";', errors: 1 },
  ],
});
