import { defineConfig } from "drizzle-kit";

export const paths = {
  schema: "./schema.ts",
  out: "./migrations",
};

export default defineConfig({ dialect: "postgresql", ...paths });
