import { buildApp, watchApp } from "effect-gpui/build";

if (process.argv.includes("--watch")) await watchApp("main.ts", "dist/dev");
else await buildApp("main.ts", "dist/app");
