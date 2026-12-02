import path from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(__dirname, "../..");

export default defineConfig({
  esbuild: {
    jsx: "automatic",
  },
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      "@fleet-console/ai-gateway": path.join(workspaceRoot, "runtime/fleet-core/features/ai-gateway/runtime/src"),
      "@fleet-console/infra": path.join(workspaceRoot, "runtime/fleet-core/foundation/infra/src"),
    },
  },
  test: {
    // 외부화한 패키지는 Node가 자체 React를 읽는다. 렌더러도 Vite로 처리해 위 dedupe를 적용한다.
    server: { deps: { inline: ["@openuidev/react-lang"] } },
    environment: "node",
    include: ["tests/**/*.test.{ts,tsx}", "features/*/tests/**/*.test.{ts,tsx}", "features/*/client/**/*.test.{ts,tsx}"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
