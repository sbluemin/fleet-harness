// 계약 6.5절: 묶음 서체는 각 진입점이 싣고 `FontSlot.bundled`로 알린다.
// 공용 화면(`mountScreen`)은 이 파일을 직접 import하지 않으며, 7종 묶음 서체를 쓰는 진입점(예: `fleet-web`)이 선택적으로 싣는다.
import "@fontsource-variable/manrope";
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import "@fontsource/nanum-gothic-coding/korean-400.css";
import "@fontsource/nanum-gothic-coding/korean-700.css";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/cascadia-code";
import "@fontsource-variable/fira-code";
import "@fontsource-variable/source-code-pro";

export interface BundledFontEntry {
  readonly package: string;
  readonly family: string;
}

/** 이 모듈이 싣는 7종 묶음 서체의 패키지 → `FontSlot.bundled` 가족 이름 표(단일 출처). */
export const SCREEN_BUNDLED_FONT_ENTRIES = [
  { package: "@fontsource-variable/manrope", family: "Manrope" },
  { package: "pretendard", family: "Pretendard Variable" },
  { package: "@fontsource/nanum-gothic-coding", family: "Nanum Gothic Coding" },
  { package: "@fontsource-variable/jetbrains-mono", family: "JetBrains Mono" },
  { package: "@fontsource-variable/cascadia-code", family: "Cascadia Code" },
  { package: "@fontsource-variable/fira-code", family: "Fira Code" },
  { package: "@fontsource-variable/source-code-pro", family: "Source Code Pro" },
] as const satisfies readonly BundledFontEntry[];

/** `FontSlot.bundled`에 그대로 넘길 수 있는 가족 이름 목록. */
export const SCREEN_BUNDLED_FONTS = [
  "Manrope",
  "Pretendard Variable",
  "Nanum Gothic Coding",
  "JetBrains Mono",
  "Cascadia Code",
  "Fira Code",
  "Source Code Pro",
] as const;
