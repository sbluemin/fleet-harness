import { fontDrawsText } from "@fleet-console/font-picker/resolve";

/* 폴백 후보가 실제로 그릴 수 있는 문자 계열. 하나의 "CJK" 플래그로 뭉치지 않는 이유는 커버리지가
   계열마다 갈리기 때문이다 — 한글만 있는 서체를 일본어 사용자에게 권하면 아무것도 고치지 못한다. */
export type CjkScript = "hangul" | "kana" | "han";

export const CJK_SCRIPTS: readonly CjkScript[] = ["hangul", "kana", "han"];

const BUNDLED_CJK_BASELINE_FAMILY = "Nanum Gothic Coding";
const KOREAN_PROBE_TEXT = "한글";

const CJK_SCRIPT_PROBES: Readonly<Record<CjkScript, string>> = {
  hangul: "한글",
  kana: "かなカナ",
  han: "漢字",
};

let baselineLoadPromise: Promise<void> | null = null;
let baselineReady = false;

function ensureCjkBaselineFontLoaded(): Promise<void> {
  if (baselineLoadPromise) return baselineLoadPromise;
  baselineLoadPromise = (async () => {
    const fonts = typeof document === "undefined" ? undefined : document.fonts;
    if (!fonts?.load) return;
    try {
      const faces = await fonts.load(`1em "${BUNDLED_CJK_BASELINE_FAMILY}"`, KOREAN_PROBE_TEXT);
      if (faces.length > 0) baselineReady = true;
    } catch {
      // 로드 실패 시 캐시 없이 단발 판정으로 진행한다.
    }
  })();
  return baselineLoadPromise;
}

/* 기준선을 번들 서체로 잡는다 — 기본 기준선(OS 폴백)을 쓰면 후보가 마침 그 계열의 OS 폴백 서체일 때
   (macOS 한글의 Apple SD Gothic Neo) 같은 픽셀이 나와 "글리프 없음"으로 오판한다. 번들 서체가
   실제로 로드되었을 때만 판정을 캐시해, 로드 실패가 이후 호출을 오염시키지 않게 한다. */
export async function fontCjkScripts(familyName: string): Promise<readonly CjkScript[]> {
  await ensureCjkBaselineFontLoaded();
  return CJK_SCRIPTS.filter((script) =>
    fontDrawsText(familyName, CJK_SCRIPT_PROBES[script], {
      baselineFamily: BUNDLED_CJK_BASELINE_FAMILY,
      cache: baselineReady,
    }));
}
