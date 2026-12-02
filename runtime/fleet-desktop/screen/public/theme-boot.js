// Synchronous first-paint theme boot for fleet-desktop://app/index.html.
// Loaded as a blocking classic script in <head> (CSP script-src 'self', zero inline scripts).
// Reads theme keys from the bridge bootstrap snapshot (window.fleetDesktop.bootstrap.storage.entries)
// using the exact polarity and retired-key rules of runtime/fleet-web/public/theme-boot.js.
(() => {
  const root = document.documentElement;
  const bridge = window.fleetDesktop;
  const bootstrap = bridge && bridge.bootstrap;
  const entries = (bootstrap && bootstrap.storage && bootstrap.storage.entries) || null;

  const readKey = (key) => {
    if (entries && Object.prototype.hasOwnProperty.call(entries, key)) {
      const value = entries[key];
      return typeof value === "string" ? value : null;
    }
    return null;
  };

  if (bootstrap && typeof bootstrap.locale === "string" && bootstrap.locale.length > 0) {
    root.setAttribute("lang", bootstrap.locale);
  }

  // Desktop is always wide desktop view-mode (matches Electron check in fleet-web/public/theme-boot.js).
  root.setAttribute("data-view-mode", "desktop");

  // Detached browser windows may receive an authoritative scheme pushed from shell.setAppearance.
  const directTheme = bootstrap && bootstrap.theme;
  if (directTheme === "dark" || directTheme === "light") {
    root.setAttribute("data-theme", directTheme);
  } else {
    // Retired glass opacity and legacy last-dark-theme keys are ignored for painting and
    // cleaned up on mount by the storage slot / screen, matching web's retireGlassOpacityKeys().
    const theme = readKey("fleet-console.theme-hint");
    if (theme === "dark" || theme === "instrument" || theme === "maritime" || theme === "carbon") {
      root.setAttribute("data-theme", "dark");
    } else if (theme === "light" || theme === "whites" || theme === "daywatch" || theme === "drydock") {
      root.setAttribute("data-theme", "light");
    } else if (!theme) {
      // Fallback to legacy last-dark-theme if present during migration without a theme-hint.
      const lastDark = readKey("fleet-console.last-dark-theme");
      if (lastDark === "dark" || lastDark === "instrument" || lastDark === "maritime" || lastDark === "carbon") {
        root.setAttribute("data-theme", "dark");
      }
    }
  }

  const isMode = (value) => value === "system" || value === "dark" || value === "light";
  const isScale = (value) => value === "small" || value === "default" || value === "large";
  const storedMode = readKey("fleet-console.mobile-color-mode");
  const storedScale = readKey("fleet-console.mobile-font-scale");
  const colorMode = isMode(storedMode) ? storedMode : "system";
  const fontScale = isScale(storedScale) ? storedScale : "default";
  const matches = (query) => typeof window.matchMedia === "function" && window.matchMedia(query).matches;
  const systemScheme = matches("(prefers-color-scheme: light)") ? "light" : "dark";
  root.setAttribute("data-mobile-scheme", colorMode === "system" ? systemScheme : colorMode);
  root.setAttribute("data-mobile-font-scale", fontScale);
})();
