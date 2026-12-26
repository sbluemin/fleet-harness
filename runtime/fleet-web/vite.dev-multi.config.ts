import path from "node:path";
import { defineConfig } from "vite";
import webConfig from "./vite.config.js";

// 다중 서버 검증 전용 하네스 빌드 설정.
// 프로덕션 `vite.config.ts`·`index.html`·`src/**`·`dist/`와 물리적으로 분리되어
// `@dotobokuri/fleet-console` 배포본에는 절대 포함되지 않는다.
export default defineConfig({
  ...webConfig,
  root: path.resolve(__dirname, "dev-multi"),
  publicDir: path.resolve(__dirname, "public"),
  build: {
    ...webConfig.build,
    outDir: path.resolve(__dirname, "dist-dev-multi"),
  },
});
