import type { Plugin } from "vite";

/** 화면 빌드에 월드 파일 목록을 넣는 Vite 플러그인. `bundle: false`면 파일은 절대 넣지 않는다. */
export function worldAssets(options?: { readonly bundle?: boolean }): Plugin;
