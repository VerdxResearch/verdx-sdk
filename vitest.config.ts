import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["node_modules/**", "dist/**"],
    environment: "node",
    // The suite injects its own fetch and its own Clock, so nothing here waits on the wall
    // clock, opens a socket or reads a wallet. Globals stay off: every helper is imported by
    // name, which keeps a test file readable on its own.
    globals: false,
  },
})
