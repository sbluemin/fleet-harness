export function isLightThemeDocument(): boolean {
  if (typeof document === "undefined") return false;
  const dataset = document.documentElement?.dataset;
  if (!dataset) return false;
  if (dataset.viewMode === "mobile" && (dataset.mobileScheme === "light" || dataset.mobileScheme === "dark")) {
    return dataset.mobileScheme === "light";
  }
  return dataset.theme === "light";
}

export function subscribeLightTheme(listener: (isLight: boolean) => void): () => void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
    return () => {};
  }
  let current = isLightThemeDocument();
  const observer = new MutationObserver(() => {
    const next = isLightThemeDocument();
    if (next === current) return;
    current = next;
    listener(next);
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "data-view-mode", "data-mobile-scheme"],
  });
  return () => observer.disconnect();
}

/** 선의 색은 테마 말고도 모바일 색상 모드와 월드의 하늘 시간대를 따른다. 어느 하나라도 바뀌면 부른다. */
export function subscribeRingTone(listener: () => void): () => void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") return () => {};
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "data-view-mode", "data-mobile-scheme", "data-the-world-open", "data-the-world-sky-phase"],
  });
  return () => observer.disconnect();
}

export function isReducedMotionPreferred(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
