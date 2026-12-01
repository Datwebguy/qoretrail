import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["tests/unit/**/*.test.ts", "tests/contract/**/*.test.ts", "tests/fixture/**/*.test.ts"],
    testTimeout: 10000,
  },
});
