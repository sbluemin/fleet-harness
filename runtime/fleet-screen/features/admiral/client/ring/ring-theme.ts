export function isLightThemeDocument(): boolean {
  return typeof document !== "undefined" && document.documentElement?.dataset?.theme === "light";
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
    attributeFilter: ["data-theme"],
  });
  return () => observer.disconnect();
}

export function isReducedMotionPreferred(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
