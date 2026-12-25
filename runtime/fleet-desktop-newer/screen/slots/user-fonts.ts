/**
 * Dynamic `@font-face` loader for user-installed device fonts in WKWebView.
 *
 * macOS WKWebView ignores user-installed fonts (`~/Library/Fonts`, `/Library/Fonts`) in
 * detached canvas and restricted font-registry contexts. When settings apply custom families
 * to `--font-ui`, `--font-content`, or `--font-code` on `<html>`, this watcher asks the host's
 * `/__font/family?name=...` CoreText endpoint ONLY for the chosen non-bundled families and
 * injects `@font-face` rules backed by session-opaque `/__font/<id>` URLs.
 */

const FONT_AXIS_VARS = ["--font-ui", "--font-content", "--font-code"] as const;
const STYLE_ATTR_MARKER = "data-fleet-user-fonts";
const MAX_CACHED_FAMILIES = 64;

const OPAQUE_ID_RE = /^[0-9a-f]{24}$/u;
const SAFE_CSS_DESC_RE = /^[0-9a-zA-Z.% -]{1,40}$/u;
const ALLOWED_FORMATS = new Set<string>(["truetype", "opentype", "woff2", "woff"]);

const GENERIC_FAMILIES = new Set<string>([
  "sans-serif",
  "serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
  "ui-rounded",
  "emoji",
  "math",
  "fangsong",
  "-apple-system",
  "blinkmacsystemfont",
]);

/** Bundled families already loaded via Vite CSS `@font-face` (plus their built-in alias names). */
const BUNDLED_FAMILIES = new Set<string>([
  "manrope variable",
  "manrope",
  "pretendard variable",
  "pretendard",
  "jetbrains mono variable",
  "jetbrains mono",
  "cascadia code variable",
  "cascadia code",
  "fira code variable",
  "fira code",
  "source code pro variable",
  "source code pro",
  "nanum gothic coding",
]);

/** Trailing fallback anchors appended by `fontFamilyForAxis()` after any chosen primary/CJK font. */
const FALLBACK_ANCHORS = new Set<string>([
  "pretendard variable",
  "nanum gothic coding",
]);

const TRAILING_OS_FALLBACKS = new Set<string>([
  "segoe ui",
  "sf mono",
  "menlo",
]);

export interface UserFontFaceMeta {
  readonly id: string;
  readonly weight: string;
  readonly style: string;
  readonly stretch: string;
  readonly format: string;
}

export interface InstallUserFontsOptions {
  readonly document?: Document;
  readonly window?: Window;
  readonly fetch?: typeof globalThis.fetch;
  readonly autoDisposeOnPageHide?: boolean;
}

function unescapeCssString(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = raw[i + 1];
    if (next === undefined) break;
    // CSS hex escape: 1-6 hex digits optionally followed by a single whitespace.
    if (/^[0-9a-fA-F]$/u.test(next)) {
      let end = i + 2;
      while (end < raw.length && end < i + 7 && /^[0-9a-fA-F]$/u.test(raw[end]!)) {
        end += 1;
      }
      const codePoint = Number.parseInt(raw.slice(i + 1, end), 16);
      if (Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
        out += String.fromCodePoint(codePoint);
      }
      if (end < raw.length && /[\t\n\r\f ]/u.test(raw[end]!)) {
        end += 1;
      }
      i = end - 1;
    } else {
      out += next;
      i += 1;
    }
  }
  return out;
}

/** Parses a CSS `font-family` comma-separated value into unquoted family names. */
export function parseFontFamilyList(value: string): string[] {
  const result: string[] = [];
  let token = "";
  let quote: '"' | "'" | null = null;
  let wasQuoted = false;

  const flush = (): void => {
    const trimmed = wasQuoted ? token.trim() : token.trim();
    if (trimmed.length > 0) {
      result.push(trimmed);
    }
    token = "";
    wasQuoted = false;
  };

  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!;
    if (quote !== null) {
      if (ch === "\\" && i + 1 < value.length) {
        token += ch + value[i + 1]!;
        i += 1;
      } else if (ch === quote) {
        quote = null;
      } else {
        token += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      wasQuoted = true;
      continue;
    }
    if (ch === ",") {
      flush();
      continue;
    }
    token += ch;
  }
  flush();

  return result
    .map((entry) => unescapeCssString(entry).replace(/[\u0000-\u001f\u007f]/gu, "").trim())
    .filter((entry) => entry.length > 0 && entry.length <= 128 && !entry.startsWith("."));
}

/**
 * Extracts only the user-chosen, non-bundled device font families referenced in
 * `--font-ui`, `--font-content`, and `--font-code`.
 */
export function extractRequestedUserFontFamilies(
  rootStyle: Pick<CSSStyleDeclaration, "getPropertyValue">,
): readonly string[] {
  const seen = new Set<string>();
  const families: string[] = [];

  for (const cssVar of FONT_AXIS_VARS) {
    const raw = rootStyle.getPropertyValue(cssVar);
    if (!raw || raw.trim().length === 0) continue;
    const parsed = parseFontFamilyList(raw);
    for (let idx = 0; idx < parsed.length; idx += 1) {
      const name = parsed[idx]!;
      const lower = name.toLowerCase();
      if (GENERIC_FAMILIES.has(lower) || FALLBACK_ANCHORS.has(lower)) {
        break;
      }
      if (BUNDLED_FAMILIES.has(lower)) {
        continue;
      }
      if (idx > 0 && TRAILING_OS_FALLBACKS.has(lower)) {
        continue;
      }
      if (!seen.has(lower)) {
        seen.add(lower);
        families.push(name);
      }
    }
  }

  return families;
}

function escapeCssDoubleQuoted(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/gu, "")
    .replace(/\\/gu, "\\\\")
    .replace(/"/gu, '\\"');
}

function isValidFaceMeta(raw: unknown): raw is UserFontFaceMeta {
  if (typeof raw !== "object" || raw === null) return false;
  const rec = raw as Record<string, unknown>;
  return (
    typeof rec.id === "string"
    && OPAQUE_ID_RE.test(rec.id)
    && typeof rec.weight === "string"
    && SAFE_CSS_DESC_RE.test(rec.weight)
    && typeof rec.style === "string"
    && SAFE_CSS_DESC_RE.test(rec.style)
    && typeof rec.stretch === "string"
    && SAFE_CSS_DESC_RE.test(rec.stretch)
    && typeof rec.format === "string"
    && ALLOWED_FORMATS.has(rec.format)
  );
}

export function buildUserFontFaceCss(
  family: string,
  faces: readonly UserFontFaceMeta[],
): string {
  const escapedFamily = escapeCssDoubleQuoted(family);
  if (!escapedFamily || faces.length === 0) return "";
  const rules: string[] = [];
  for (const face of faces) {
    if (!isValidFaceMeta(face)) continue;
    rules.push(
      `@font-face{font-family:"${escapedFamily}";src:url("/__font/${face.id}") format("${face.format}");font-weight:${face.weight};font-style:${face.style};font-stretch:${face.stretch};font-display:swap;}`,
    );
  }
  return rules.join("\n");
}

function pickInitialLoadWeight(faces: readonly UserFontFaceMeta[]): string {
  for (const face of faces) {
    if (face.weight === "400") return "400";
    const parts = face.weight.split(/\s+/u);
    if (parts.length === 2) {
      const lo = Number(parts[0]);
      const hi = Number(parts[1]);
      if (Number.isFinite(lo) && Number.isFinite(hi) && lo <= 400 && hi >= 400) {
        return "400";
      }
    }
  }
  const first = faces[0]?.weight.split(/\s+/u)[0];
  return first && /^\d+(?:\.\d+)?$/u.test(first) ? first : "400";
}

/**
 * Watches `document.documentElement` inline font variables (`--font-ui`, `--font-content`,
 * `--font-code`) and injects `@font-face` rules for the chosen non-bundled device fonts.
 */
export function installUserFonts(options: InstallUserFontsOptions = {}): () => void {
  const doc = options.document ?? (typeof document !== "undefined" ? document : undefined);
  const win = options.window ?? (typeof window !== "undefined" ? window : undefined);
  if (!doc || !doc.documentElement) {
    return () => {};
  }

  const hasCustomFetch = typeof options.fetch === "function";
  const isDesktopScheme = win?.location?.protocol === "fleet-desktop:";
  if (!hasCustomFetch && !isDesktopScheme) {
    return () => {};
  }

  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const cache = new Map<string, readonly UserFontFaceMeta[]>();
  const inflight = new Map<string, Promise<readonly UserFontFaceMeta[]>>();
  let styleEl: HTMLStyleElement | null = null;
  let lastRequestedKey = "";
  let generation = 0;
  let disposed = false;

  const ensureStyleElement = (): HTMLStyleElement | null => {
    if (disposed) return null;
    if (styleEl && styleEl.isConnected) return styleEl;
    const existing = doc.querySelector<HTMLStyleElement>(`style[${STYLE_ATTR_MARKER}="true"]`);
    if (existing) {
      styleEl = existing;
      return existing;
    }
    const created = doc.createElement("style");
    created.setAttribute(STYLE_ATTR_MARKER, "true");
    (doc.head ?? doc.documentElement).appendChild(created);
    styleEl = created;
    return created;
  };

  const resolveFamily = (family: string): Promise<readonly UserFontFaceMeta[]> => {
    const key = family.toLowerCase();
    const cached = cache.get(key);
    if (cached !== undefined) return Promise.resolve(cached);
    const pending = inflight.get(key);
    if (pending) return pending;

    const task = (async (): Promise<readonly UserFontFaceMeta[]> => {
      try {
        const res = await fetchImpl(`/__font/family?name=${encodeURIComponent(family)}`, {
          method: "GET",
          cache: "no-store",
        });
        if (!res.ok) return [];
        const json = (await res.json()) as { readonly faces?: unknown };
        const faces = Array.isArray(json?.faces) ? json.faces.filter(isValidFaceMeta) : [];
        if (cache.size >= MAX_CACHED_FAMILIES) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        cache.set(key, faces);
        return faces;
      } catch {
        return [];
      } finally {
        inflight.delete(key);
      }
    })();

    inflight.set(key, task);
    return task;
  };

  const sync = (): void => {
    if (disposed) return;
    const requested = extractRequestedUserFontFamilies(doc.documentElement.style);
    const nextKey = requested.map((f) => f.toLowerCase()).join("\0");
    if (nextKey === lastRequestedKey) return;
    lastRequestedKey = nextKey;
    const currentGen = ++generation;

    if (requested.length === 0) {
      if (styleEl) styleEl.textContent = "";
      return;
    }

    void Promise.all(
      requested.map(async (family) => ({
        family,
        faces: await resolveFamily(family),
      })),
    ).then((resolved) => {
      if (disposed || currentGen !== generation) return;
      const chunks: string[] = [];
      for (const item of resolved) {
        const css = buildUserFontFaceCss(item.family, item.faces);
        if (css) chunks.push(css);
      }
      const nextCss = chunks.join("\n");
      if (nextCss.length === 0) {
        if (styleEl) styleEl.textContent = "";
        return;
      }
      const target = ensureStyleElement();
      if (!target) return;
      if (target.textContent !== nextCss) {
        target.textContent = nextCss;
      }
      // Eagerly prime each chosen family's primary face so detached canvas measurements
      // and first-paint text resolve immediately in WKWebView.
      const fontSet = doc.fonts;
      if (fontSet && typeof fontSet.load === "function") {
        for (const item of resolved) {
          if (item.faces.length === 0) continue;
          const weight = pickInitialLoadWeight(item.faces);
          const escaped = escapeCssDoubleQuoted(item.family);
          void fontSet.load(`${weight} 16px "${escaped}"`, "Aa0가").catch(() => {});
        }
      }
    });
  };

  const observer = typeof MutationObserver !== "undefined"
    ? new MutationObserver(() => {
        sync();
      })
    : null;
  observer?.observe(doc.documentElement, {
    attributes: true,
    attributeFilter: ["style"],
  });

  sync();

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    observer?.disconnect();
    if (styleEl) {
      styleEl.remove();
      styleEl = null;
    }
  };

  if (options.autoDisposeOnPageHide !== false && win && typeof win.addEventListener === "function") {
    win.addEventListener("pagehide", dispose, { once: true });
  }

  return dispose;
}
