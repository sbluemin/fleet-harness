import react from "@vitejs/plugin-react";
import path from "node:path";
import { defineConfig } from "vite";

const screenNodeModules = path.resolve(__dirname, "../fleet-screen/node_modules");

// console 자체 HTTP 서버가 /console/ 경로에서 정적 산출물을 서빙하므로 base는 고정 계약이다.
export default defineConfig({
  root: path.resolve(__dirname),
  base: "/console/",
  assetsInclude: ["**/*.glb", "**/*.gltf"],
  plugins: [react()],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      // react-lang의 개발 모드 CDN 자동 로딩은 허용하지 않는다.
      "@openuidev/devtools": path.resolve(__dirname, "openui-devtools-stub.ts"),
      // xterm 패키지는 fleet-screen에서 단일 인스턴스로 dedup
      "@xterm/addon-fit": path.join(screenNodeModules, "@xterm/addon-fit"),
      "@xterm/addon-unicode11": path.join(screenNodeModules, "@xterm/addon-unicode11"),
      "@xterm/addon-webgl": path.join(screenNodeModules, "@xterm/addon-webgl"),
      "@xterm/xterm": path.join(screenNodeModules, "@xterm/xterm"),
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // CSP `connect-src 'self'`는 data: URI fetch를 차단하므로 4KB 미만 소형 .glb/.gltf(예: grass-tuft.glb)도
    // base64 인라인하지 않고 /console/assets/*.glb 정적 파일로 내보낸다.
    assetsInlineLimit: (filePath) => (/\.(?:glb|gltf)$/iu.test(filePath) ? false : undefined),
    rollupOptions: {
      output: {
        // 3D 맵·더 월드·터미널 지연 청크가 공유하는 대형 라이브러리를 진입점(index)으로 끌어올리지 않고
        // 전용 비동기 청크로 분리해 일반 콘솔 초기 로드에서 제외한다.
        manualChunks(id) {
          if (id.includes("/node_modules/three/") || id.includes("\\node_modules\\three\\")) {
            return "three";
          }
          if (id.includes("/node_modules/@xterm/") || id.includes("\\node_modules\\@xterm\\")) {
            return "xterm";
          }
          return undefined;
        },
      },
    },
  },
});
