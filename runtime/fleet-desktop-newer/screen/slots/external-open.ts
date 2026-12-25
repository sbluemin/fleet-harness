/**
 * Module-scoped external URL opener wired by `screen/main.tsx` to `slots.shell.openExternal`.
 * Used by `screen/no-browser/` replacements so external links always open in the OS default
 * browser without deep-importing `@fleet-console/screen` internals.
 */

let externalOpener: ((url: string) => void) | null = null;

export function setDesktopExternalOpener(opener: ((url: string) => void) | null): void {
  externalOpener = opener;
}

export function isRoutableHttpUrl(raw: string, currentOrigin?: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (currentOrigin && currentOrigin !== "null" && parsed.origin === currentOrigin) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function openDesktopExternalUrl(raw: string): boolean {
  const origin = typeof window !== "undefined" ? window.location.origin : undefined;
  const href = isRoutableHttpUrl(raw, origin);
  if (href === null) return false;
  if (externalOpener) {
    externalOpener(href);
    return true;
  }
  const bridge = typeof window !== "undefined" ? window.fleetDesktop : undefined;
  if (bridge && "shell" in bridge && typeof bridge.shell?.openExternal === "function") {
    void bridge.shell.openExternal({ url: href });
    return true;
  }
  return false;
}
