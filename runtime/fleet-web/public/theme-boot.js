// 첫 페인트 전에 저장된 테마 힌트를 적용하는 파싱 블로킹 부트 스크립트.
// CSP(script-src 'self')가 인라인 스크립트를 금지하므로 public 자산으로 제공한다.
// 유효 id와 퇴역 id 이전 규칙은 store.ts의 readThemeId와 수동 동기화한다(플레인 JS라 import 불가).
(() => {
  retireGlassOpacityKeys();
  // 서버 주입이 권위값 — 힌트는 미주입 서빙 경로 폴백 전용이다.
  if (document.documentElement.getAttribute("data-theme-source") === "server") return;
  try {
    const theme = localStorage.getItem("fleet-console.theme-hint");
    // 퇴역 힌트도 같은 극성으로 옮긴다 — 다크 팔레트(instrument/maritime/carbon)는 dark, 라이트(whites와
    // 그 전의 daywatch/drydock)는 light. store.readStoredThemeHint와 극성이 일치해야 미주입 서빙 경로에서
    // 첫 페인트 플래시가 생기지 않는다.
    if (theme === "dark" || theme === "instrument" || theme === "maritime" || theme === "carbon") {
      document.documentElement.setAttribute("data-theme", "dark");
    } else if (theme === "light" || theme === "whites" || theme === "daywatch" || theme === "drydock") {
      document.documentElement.setAttribute("data-theme", "light");
    }
  } catch {
    // localStorage 접근 불가 환경(사파리 프라이빗 등)에서는 기본 dark 유지.
  }
})();

// 퇴역한 유리 불투명도 취향(묶음별 슬라이더·그 전의 리퀴드 글래스 스위치·더 옛 사이드바/레일 알파)이
// 남긴 기기 저장값을 지운다. 이제 아무것도 읽지 않으므로 화면에는 닿지 않는다 — 정리만 한다.
function retireGlassOpacityKeys() {
  try {
    for (const key of [
      "fleet-console.glass.window-opacity",
      "fleet-console.glass.bar-opacity",
      "fleet-console.glass.side-bar-opacity",
      "fleet-console.glass.rail-opacity",
      "fleet-console.glass.legacy-migrated",
      "fleet-console.glass-hint",
      "fleet-console.objectiveRecords.side-glass-alpha",
      "fleet-console.objectiveRecords.side-glass-blur",
      "fleet-console.rail.overlayAlpha",
    ]) {
      localStorage.removeItem(key);
    }
  } catch {
    // localStorage 접근 불가 환경에서는 지울 기기 저장소도 없다.
  }
}
