import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const srcPath = fileURLToPath(new URL("./src", import.meta.url));
const serverOnlyStubPath = fileURLToPath(new URL("./test/server-only-stub.ts", import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@": srcPath,
      "server-only": serverOnlyStubPath,
    },
  },
  test: {
    environment: "node",
    globals: true,
    include: ["src/**/*.test.{ts,tsx}"],
    // Vitest leaves one core free for the developer. A CI runner needs none.
    maxWorkers: process.env.CI ? "100%" : undefined,
    setupFiles: [
      "./test/git-environment-isolation.ts",
      "./test/user-event-isolation.ts",
      "./test/property-test-timeout.ts",
    ],
  },
});
