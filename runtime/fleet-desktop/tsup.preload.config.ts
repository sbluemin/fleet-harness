import { defineConfig } from "tsup";

/**
 * Desktop 자기 화면 문서(`fleet-desktop://app`) 전용 샌드박스 preload 빌드.
 *
 * Electron의 `sandbox: true` preload는 Node 빌트인 없는 CommonJS(`.cjs`)여야 한다.
 * `electron`만 외부로 두고 `bridge/`와 `preload/api.ts`는 한 파일로 접어 넣는다.
 */
export default defineConfig({
  clean: false,
  dts: false,
  entry: { screen: "preload/screen.ts", "browser-prompt": "preload/browser-prompt.ts" },
  external: ["electron"],
  format: ["cjs"],
  outDir: "dist/preload",
  outExtension: () => ({ js: ".cjs" }),
  platform: "browser",
  sourcemap: false,
  splitting: false,
  target: "es2022",
});
