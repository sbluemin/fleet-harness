import path from "node:path";
import { defineConfig } from "vite";
import webConfig from "./vite.config.js";

// 하네스가 기본 Vite 설정과 public 자산을 가져온다. 운영 빌드는 하네스를 참조하지 않는다.
// 하네스의 진입점은 dev-multi/index.html이며, 결과는 배포용 dist/와 분리한 dist-dev-multi/에 쓴다.
export default defineConfig({
  ...webConfig,
  root: path.resolve(__dirname, "dev-multi"),
  publicDir: path.resolve(__dirname, "public"),
  build: {
    ...webConfig.build,
    outDir: path.resolve(__dirname, "dist-dev-multi"),
  },
});
