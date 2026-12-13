import react from "@vitejs/plugin-react";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { fumadocsMdx } from "fumadocs-mdx/vite";

// Alchemy injects its Cloudflare Worker plugin when it builds or serves this
// project. See alchemy.run.ts at the repository root.
export default defineConfig({
  server: {
    port: 3000,
  },
  plugins: [fumadocsMdx(), tailwindcss(), tanstackStart(), react()],
  resolve: {
    tsconfigPaths: true,
    alias: {
      tslib: "tslib/tslib.es6.js",
    },
  },
});
