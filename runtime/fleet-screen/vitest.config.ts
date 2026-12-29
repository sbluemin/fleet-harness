import path from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

import { worldAssets } from "../../scripts/world-assets.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(__dirname, "../..");

export default defineConfig({
  plugins: [worldAssets()],
  esbuild: {
    jsx: "automatic",
  },
  resolve: {
    dedupe: ["react", "react-dom"],
  },
  test: {
    // 외부화한 패키지는 Node가 자체 React를 읽는다. 렌더러도 Vite로 처리해 위 dedupe를 적용한다.
    server: { deps: { inline: ["@openuidev/react-lang"] } },
    environment: "node",
    setupFiles: [path.join(workspaceRoot, "tests/vitest-wait-for.mjs")],
    include: ["tests/**/*.test.{ts,tsx}", "features/*/tests/**/*.test.{ts,tsx}", "features/*/client/**/*.test.{ts,tsx}"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
