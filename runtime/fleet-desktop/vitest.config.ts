import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    dedupe: ["react", "react-dom"],
  },
  esbuild: {
    jsx: "automatic",
  },
  test: {
    environment: "node",
    css: { include: [/[?&]raw\b/] },
    include: ["tests/**/*.test.ts", "screen/**/*.test.{ts,tsx}"],
  },
});
