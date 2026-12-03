import react from "@vitejs/plugin-react";
import path from "node:path";
import { defineConfig } from "vite";

const screenNodeModules = path.resolve(__dirname, "../fleet-screen/node_modules");

// 다중 서버 검증 전용 하네스 빌드 설정.
// 프로덕션 `vite.config.ts`·`index.html`·`src/**`·`dist/`와 물리적으로 분리되어
// `@dotobokuri/fleet-console` 배포본에는 절대 포함되지 않는다.
export default defineConfig({
  root: path.resolve(__dirname, "dev-multi"),
  publicDir: path.resolve(__dirname, "public"),
  base: "/console/",
  assetsInclude: ["**/*.glb", "**/*.gltf"],
  plugins: [react()],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      "@openuidev/devtools": path.resolve(__dirname, "openui-devtools-stub.ts"),
      "@xterm/addon-fit": path.join(screenNodeModules, "@xterm/addon-fit"),
      "@xterm/addon-unicode11": path.join(screenNodeModules, "@xterm/addon-unicode11"),
      "@xterm/addon-webgl": path.join(screenNodeModules, "@xterm/addon-webgl"),
      "@xterm/xterm": path.join(screenNodeModules, "@xterm/xterm"),
    },
  },
  build: {
    outDir: path.resolve(__dirname, "dist-dev-multi"),
    emptyOutDir: true,
    assetsInlineLimit: (filePath) => (/\.(?:glb|gltf)$/iu.test(filePath) ? false : undefined),
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("/node_modules/three/") || id.includes("\\node_modules\\three\\")) {
            return "three";
          }
          return undefined;
        },
      },
    },
  },
});
