import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { highlightCodeSnippet, renderMarkdown } from "@fleet-console/markdown/core";
import { installDiagramHydrator, releaseDiagramHydrator } from "@fleet-console/markdown/mermaid";
import "@fleet-console/markdown/styles.css";
import type { ConsoleLocale, Translate } from "@fleet-console/i18n";
import type { ObjectiveResult, PrObservation } from "@fleet-console/protocol/features/objectives/shared/types";
import { SHARED_FOLDER_LIMITS, type SharedFileChunk, type SharedFolderEntry } from "@fleet-console/protocol/features/objectives/shared/shared-folder";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { getActiveServer, requestServer } from "../../../core/client/src/runtime/server-bucket.js";
import { isServerLive } from "../../../core/client/src/runtime/server-watch.js";
import { isConnectionSwitchedError, isNoActiveConnectionError } from "../../../core/client/src/runtime/server-store.js";
import type { ObjectiveMessageKey } from "./i18n/index.js";
import { sharedChunkUrl, sharedFileUrl } from "./file-urls.js";
import { LinkText } from "./link-text.js";

type T = Translate<ObjectiveMessageKey>;
type PrResult = Extract<ObjectiveResult, { kind: "pr" }>;
type PrState = PrObservation["state"];
type PrErrorCode = Extract<PrObservation, { state: "error" }>["error"]["code"];

const STATE_KEYS: Readonly<Record<PrState, ObjectiveMessageKey>> = {
  unchecked: "objectives.results.pr.unchecked",
  open: "objectives.results.pr.open",
  merged: "objectives.results.pr.merged",
  closed: "objectives.results.pr.closed",
  error: "objectives.results.pr.error",
};
const ERROR_KEYS: Readonly<Record<PrErrorCode, ObjectiveMessageKey>> = {
  gh_unavailable: "objectives.results.err.gh_unavailable",
  auth_required: "objectives.results.err.auth_required",
  forbidden: "objectives.results.err.forbidden",
  not_found_or_forbidden: "objectives.results.err.not_found_or_forbidden",
  rate_limited: "objectives.results.err.rate_limited",
  timeout: "objectives.results.err.timeout",
  network: "objectives.results.err.network",
  invalid_response: "objectives.results.err.invalid_response",
  lookup_failed: "objectives.results.err.lookup_failed",
};

/** 상대 시각을 표시하지 않는 동안에는 갱신을 멈추고, 다시 표시할 때 현재 시각부터 시작한다. */
export function useNow(intervalMs: number | null = 30_000): number {
  const [now, setNow] = useState(() => intervalMs === null ? null : Date.now());
  const current = intervalMs === null ? null : now ?? Date.now();
  if (current !== now) setNow(current);
  useEffect(() => {
    if (intervalMs === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return current ?? 0;
}

export function relative(at: number, now: number, language: ConsoleLocale): string {
  const format = new Intl.RelativeTimeFormat(language, { numeric: "always", style: "short" });
  const seconds = Math.round((at - now) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 60) return format.format(Math.min(seconds, -1), "second");
  if (abs < 3600) return format.format(Math.round(seconds / 60), "minute");
  if (abs < 86_400) return format.format(Math.round(seconds / 3600), "hour");
  return format.format(Math.round(seconds / 86_400), "day");
}

export const absolute = (at: number, language: ConsoleLocale) => new Date(at).toLocaleString(language, { hour12: false });

export function bytesLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const extension = (name: string) => name.slice(name.lastIndexOf(".") + 1).toLowerCase();

/** 썸네일이 없는 파일의 이름표. */
export function fileExtBadge(name: string): string {
  const ext = name.includes(".") ? name.split(".").at(-1) ?? "" : "";
  return ext ? ext.toUpperCase().slice(0, 5) : "FILE";
}

const SHARED_FOLDER_GROUPS = [
  { id: "image", extensions: ["png", "jpg", "jpeg", "webp", "gif"] },
  { id: "doc", extensions: ["md", "txt"] },
  { id: "data", extensions: ["json", "csv"] },
  { id: "log", extensions: ["log"] },
  { id: "code", extensions: ["js", "ts", "mjs", "cjs", "jsx", "tsx", "sh", "bash", "py"] },
  { id: "other", extensions: [] },
] as const;

function sharedFolderGroupId(entry: SharedFolderEntry): typeof SHARED_FOLDER_GROUPS[number]["id"] {
  const name = entry.path.split("/").at(-1) ?? "";
  const ext = name.includes(".") ? extension(name) : "";
  return SHARED_FOLDER_GROUPS.find((group) => (group.extensions as readonly string[]).includes(ext))?.id ?? "other";
}

/** 증거 뷰어의 띠·이전/다음이 같은 형식 순서와 묶음 안 최신순을 쓴다. */
export function groupSharedFolderEntries(entries: readonly SharedFolderEntry[]) {
  const sorted = [...entries].sort((a, b) => b.modifiedAt - a.modifiedAt);
  return SHARED_FOLDER_GROUPS.map((group) => ({ id: group.id, entries: sorted.filter((entry) => sharedFolderGroupId(entry) === group.id) })).filter((group) => group.entries.length > 0);
}

/** 확장자는 분류만 맡는다. 볼 수 있는지는 서버가 바이트로 정한 kind 를 따른다. */
export function sharedFolderPreviewable(entry: SharedFolderEntry): boolean {
  return entry.kind !== "file";
}

/**
 * 서버가 내려 준 외부 결과 링크(PR·Artifact `result.url`)를 열기 전에 검증한다.
 * 절대 `http:`/`https:`만 허용하고, 상대 경로·자격 포함 URL·현재 앱 출처(`window.location.origin`)와
 * 같은 주소는 거부해 손상된 원격 서버가 `/s/<id>/…`·`/_multi/…`를 앱 권한으로 열지 못하게 한다.
 */
export function safeExternalResultUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) {
    return null;
  }
  const appOrigin = typeof window !== "undefined" && typeof window.location?.origin === "string" && window.location.origin !== "null"
    ? window.location.origin
    : null;
  if (appOrigin !== null && parsed.origin === appOrigin) {
    return null;
  }
  return parsed.href;
}

export function PrRow({ result, t, language, now, missionTag, onView }: { readonly result: PrResult; readonly t: T; readonly language: ConsoleLocale; readonly now: number; readonly missionTag: string; readonly onView?: (opener: HTMLButtonElement) => void }) {
  const observation = result.observation;
  const ago = (time: number) => relative(time, now, language);
  const repository = `${result.owner}/${result.repo}`;
  // 제목 — 지휘관이 붙인 label, 없으면 GitHub 에서 확인한 PR 제목(조회 실패 때도 이전 제목이 남는다), 둘 다 없으면 저장소.
  const title = result.label ?? observation.title;
  const safeUrl = safeExternalResultUrl(result.url);
  const word = (state: PrState) => t(STATE_KEYS[state]);
  // 조회 실패가 주 상태다 — 오래됨 표시는 성공한 관측에만 붙는다. 시각에 올리면 절대 시각이 뜬다.
  const stale = observation.stale && observation.state !== "error" && observation.state !== "unchecked";
  const previous = observation.lastSuccess;
  let lines;
  if (observation.state === "unchecked") {
    lines = <>
      <span className="objectives-result-sub">{t("objectives.results.pr.never")}</span>
      {previous ? <span className="objectives-result-sub" title={absolute(previous.checkedAt, language)}>{t("objectives.results.pr.previous", { state: word(previous.state), ago: ago(previous.checkedAt) })}</span> : null}
    </>;
  } else if (observation.state === "error") {
    lines = <>
      <span className="objectives-result-sub is-error" title={absolute(observation.checkedAt, language)}>{t(ERROR_KEYS[observation.error.code])} · {t("objectives.results.pr.tried", { ago: ago(observation.checkedAt) })}</span>
      {previous
        ? <span className="objectives-result-sub" title={absolute(previous.checkedAt, language)}>{t("objectives.results.pr.last", { state: word(previous.state), ago: ago(previous.checkedAt) })}</span>
        : <span className="objectives-result-sub">{t("objectives.results.pr.noSuccess")}</span>}
    </>;
  } else {
    lines = <span className="objectives-result-sub" title={absolute(observation.checkedAt, language)}>{t("objectives.results.pr.checked", { ago: ago(observation.checkedAt) })}{stale ? <span className="objectives-result-stale"> · {t("objectives.results.pr.stale")}</span> : null}</span>;
  }
  const interactive = Boolean(onView || safeUrl);
  return (
    // 장부 행은 결과물 창으로, 창 안의 카드는 PR로 간다. 링크·텍스트 선택은 가로채지 않는다.
    <div className={interactive ? "objectives-result-row is-button" : "objectives-result-row"} onClick={(event) => {
      if (event.target instanceof Element && event.target.closest("a") || window.getSelection()?.toString()) return;
      if (onView) event.currentTarget.querySelector<HTMLButtonElement>("button.objectives-result-open")?.click();
      else if (safeUrl) event.currentTarget.querySelector<HTMLAnchorElement>("a.objectives-result-title")?.click();
    }}>
      <span className="objectives-row-ic"><PrGlyph /></span>
      <span className="objectives-result-body">
        {safeUrl
          ? <a className="objectives-result-title" href={safeUrl} target="_blank" rel="noreferrer noopener"><span className="objectives-result-num">#{result.number}</span>{title ?? repository}</a>
          : <span className="objectives-result-title"><span className="objectives-result-num">#{result.number}</span>{title ?? repository}</span>}
        {/* 제목 자리에 저장소가 섰으면 보조 줄에서 다시 말하지 않는다. */}
        {title ? <span className="objectives-result-sub"><span className="is-mono">{repository}</span>{missionTag}</span>
          : missionTag ? <span className="objectives-result-sub">{missionTag.replace(/^ · /, "")}</span> : null}
        {result.note ? <span className="objectives-result-sub"><LinkText text={result.note} /></span> : null}
        {lines}
      </span>
      <span className={`objectives-result-state is-${observation.state}${stale ? " is-stale" : ""}`}><i aria-hidden="true" />{word(observation.state)}</span>
      {onView ? <button type="button" className="objectives-result-open" aria-label={t("objectives.results.openAria", { name: title ?? repository })} onClick={(event) => { event.stopPropagation(); onView(event.currentTarget); }}>{t("objectives.results.open")}</button> : null}
    </div>
  );
}

/** 링크는 http(s)·mailto·# 만 살리고, 이미지는 불러오지 않는다 — 증거 문서가 브라우저에 다른 곳의 자원을 부르게 두지 않는다. */
function neutralizeUntrustedDom(root: ParentNode): void {
  for (const anchor of root.querySelectorAll("a[href]")) {
    const href = anchor.getAttribute("href") ?? "";
    if (href && !/^(https?:|mailto:|#)/i.test(href)) {
      anchor.removeAttribute("href");
      anchor.setAttribute("role", "link");
      anchor.setAttribute("aria-disabled", "true");
    }
  }
  for (const element of root.querySelectorAll("img[src], img[srcset], source[src], source[srcset]")) {
    element.removeAttribute("src");
    element.removeAttribute("srcset");
    if (element.tagName === "IMG") element.setAttribute("aria-hidden", "true");
  }
}

/** 색을 입힐 언어 — 여기 없는 형식(LOG·TXT 등)은 자동 감지로 칠하지 않고 글자 그대로 둔다. */
const SOURCE_LANGUAGES: Readonly<Record<string, string>> = {
  json: "json", jsonl: "json",
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  ts: "typescript", mts: "typescript", cts: "typescript", tsx: "typescript",
  py: "python", sh: "bash", bash: "bash", zsh: "bash",
  css: "css", html: "html", htm: "html", xml: "xml", svg: "xml",
};

/** 이보다 긴 원문은 색 없이 둔다. 1 MB JSON 은 조각이 20만 개라 여는 데만 2초가 넘게 걸렸다. */
const HIGHLIGHT_LIMIT = 256 * 1024;

/** 보기 방식 — Markdown 은 렌더하고, 그 밖은 원문이다. 아는 언어의 원문에는 색만 입힌다. */
const isMarkdown = (name: string) => ["md", "markdown"].includes(extension(name));

/** 증거와 공유 파일이 함께 쓰는 본문. 스크롤은 담는 쪽이 하나만 갖는다. */
function TextBody({ text, name, plain = false, t }: { readonly text: string; readonly name: string; readonly plain?: boolean; readonly t: T }) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const markdown = !plain && isMarkdown(name);
  const language = plain || markdown || text.length > HIGHLIGHT_LIMIT ? null : SOURCE_LANGUAGES[extension(name)] ?? null;
  const html = useMemo(() => {
    if (!markdown) return language ? highlightCodeSnippet(text, language) : "";
    const rendered = renderMarkdown(text, {
      copyLabel: t("objectives.results.copy"),
      copyAriaLabel: (codeLanguage) => t("objectives.results.copyCode", { language: codeLanguage }),
    }).html;
    const doc = new DOMParser().parseFromString(rendered, "text/html");
    neutralizeUntrustedDom(doc.body);
    return doc.body.innerHTML;
  }, [text, markdown, language, t]);
  // React는 이 객체의 참조로 innerHTML 갱신을 판단한다. 본문이 같으면 하이드레이터가 만든 SVG·클릭 대상을 보존한다.
  const markup = useMemo(() => ({ __html: html }), [html]);

  useEffect(() => {
    const root = bodyRef.current;
    if (!root || !markdown) return;
    neutralizeUntrustedDom(root);
    const observer = new MutationObserver(() => neutralizeUntrustedDom(root));
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["href", "src", "srcset"] });
    installDiagramHydrator(root, {
      renderFailed: (message) => t("objectives.results.diagram.failed", { message }),
      openExpandedAria: t("objectives.results.diagram.open"),
      lightboxTitle: t("objectives.results.diagram.title"),
      close: t("objectives.detail.close"),
      closeExpandedAria: t("objectives.results.diagram.close"),
      zoomControlsAria: t("objectives.results.diagram.zoomControls"),
      zoomOutAria: t("objectives.results.diagram.zoomOut"),
      zoomInAria: t("objectives.results.diagram.zoomIn"),
      fit: t("objectives.results.diagram.fit"),
      fitAria: t("objectives.results.diagram.fitAria"),
      reset: t("objectives.results.diagram.reset"),
      resetAria: t("objectives.results.diagram.resetAria"),
    });
    return () => {
      observer.disconnect();
      releaseDiagramHydrator(root);
    };
  }, [html, markdown, t]);

  const onCopyCode = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-action="copy-code"]');
    const code = button?.closest("pre")?.getAttribute("data-code");
    if (!button || !code) return;
    void navigator.clipboard?.writeText(code).then(() => {
      const original = button.textContent;
      button.textContent = t("objectives.results.copied");
      window.setTimeout(() => { button.textContent = original; }, 1200);
    }, () => undefined);
  }, [t]);

  if (markdown) return <div ref={bodyRef} className="markdown-body objectives-result-markdown" onClick={onCopyCode} dangerouslySetInnerHTML={markup} />;
  return (
    <div className="markdown-body objectives-result-markdown is-source">
      <pre className="objectives-result-plain">{language ? <code dangerouslySetInnerHTML={markup} /> : <code>{text}</code>}</pre>
    </div>
  );
}

/** `plain` 은 확장자와 무관하게 글자 그대로만 보인다. 서식 보기는 출처와 무관하게 같은 무력화 규칙을 거친다. */
export function EvidenceTextContent({ t, src, name, plain = false, onText }: { readonly t: T; readonly src: string; readonly name: string; readonly plain?: boolean; readonly onText?: (text: string) => void }) {
  const activeServer = useOptionalActiveServerStore();
  const [loaded, setLoaded] = useState<{ readonly text: string } | { readonly error: string } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const originStore = activeServer ?? getActiveServer();
    setLoaded(null);
    requestServer(src, { signal: controller.signal }, originStore)
      .then(async (response) => {
        if (controller.signal.aborted || !isServerLive(originStore)) return;
        if (!response.ok) {
          const code = ((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? `http_${response.status}`;
          if (controller.signal.aborted || !isServerLive(originStore)) return;
          setLoaded({ error: code });
          return;
        }
        const text = await response.text();
        if (controller.signal.aborted || !isServerLive(originStore)) return;
        setLoaded({ text });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted && isServerLive(originStore) && !isConnectionSwitchedError(error) && !isNoActiveConnectionError(error)) {
          setLoaded({ error: "network" });
        }
      });
    return () => controller.abort();
  }, [src, activeServer]);
  useEffect(() => { if (loaded && "text" in loaded) onText?.(loaded.text); }, [loaded, onText]);
  return loaded === null ? <div className="objectives-result-textstate" role="status">{t("objectives.results.loading")}</div>
    : "error" in loaded ? <div className="objectives-result-textstate is-error" role="alert">{t("objectives.results.loadFailed", { code: loaded.error })}</div>
    : <TextBody text={loaded.text} name={name} plain={plain} t={t} />;
}

/** 읽는 사이에 파일이 바뀌면 서버가 이 코드로 거절한다. 흐르는 로그는 다시 읽으면 대개 이어진다. */
const SHARED_CHANGED = ["shared_file_changed", "unknown_shared_file"];
const SHARED_READ_ATTEMPTS = 5;

const decodeBase64Bytes = (base64: string) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

/** 공유 폴더 텍스트 — 한도 안의 글은 한 번에 받고, 목록을 읽은 뒤 한도를 넘게 자란 글은 조각으로 이어 읽는다. 파일이 바뀌어 다시 읽는 동안에도 보던 글과 스크롤을 그대로 둔다. */
export function SharedFileTextContent({ t, objectiveId, entry, onText }: {
  readonly t: T;
  readonly objectiveId: string;
  readonly entry: SharedFolderEntry;
  readonly onText?: (text: string) => void;
}) {
  const activeServer = useOptionalActiveServerStore();
  const [limit, setLimit] = useState<number>(SHARED_FOLDER_LIMITS.textBytes);
  const [loaded, setLoaded] = useState<{ readonly text: string; readonly more: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const { path, bytes, modifiedAt } = entry;

  useEffect(() => {
    const controller = new AbortController();
    const originStore = activeServer ?? getActiveServer();
    const request = async (url: string) => {
      const response = await requestServer(url, { signal: controller.signal }, originStore);
      if (response.ok) return response;
      throw new SharedReadError(((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? `http_${response.status}`);
    };
    const read = async (last: boolean) => {
      if (limit === SHARED_FOLDER_LIMITS.textBytes) {
        const response = await request(sharedFileUrl(objectiveId, path));
        if (response.headers.get("content-type")?.startsWith("text/plain")) return { text: await response.text(), more: false };
        void response.body?.cancel();
      }
      const decoder = new TextDecoder();
      let text = "";
      let version: string | null = null;
      let offset: number | null = 0;
      while (offset !== null && offset < limit) {
        try {
          const chunk = (await (await request(sharedChunkUrl(objectiveId, path, offset, version))).json()) as SharedFileChunk;
          text += decoder.decode(decodeBase64Bytes(chunk.data), { stream: chunk.next !== null });
          version = chunk.version;
          offset = chunk.next;
        } catch (failure) {
          // 쉬지 않고 바뀌는 파일은 읽은 데까지 보여 주고 이어 읽기를 남긴다.
          if (last && text && failure instanceof SharedReadError && SHARED_CHANGED.includes(failure.code)) break;
          throw failure;
        }
      }
      return { text, more: offset !== null };
    };
    const current = () => !controller.signal.aborted && isServerLive(originStore);
    const load = async (attempt: number): Promise<void> => {
      try {
        const next = await read(attempt >= SHARED_READ_ATTEMPTS);
        if (!current()) return;
        setLoaded(next);
        setError(null);
      } catch (failure) {
        if (!current() || isConnectionSwitchedError(failure) || isNoActiveConnectionError(failure)) return;
        const code = failure instanceof SharedReadError ? failure.code : "network";
        if (attempt < SHARED_READ_ATTEMPTS && SHARED_CHANGED.includes(code)) {
          await new Promise((resolve) => window.setTimeout(resolve, attempt * 60));
          return current() ? load(attempt + 1) : undefined;
        }
        setError(code);
      }
      setLoading(false);
    };
    setLoading(true);
    void load(1);
    return () => controller.abort();
  }, [objectiveId, path, bytes, modifiedAt, limit, activeServer]);

  useEffect(() => { if (loaded) onText?.(loaded.text); }, [loaded, onText]);

  // 보던 글이 있으면 바뀌는 중이라 못 읽은 것은 알리지 않는다. 다음 갱신이 다시 읽는다.
  const failed = error === null || (loaded && SHARED_CHANGED.includes(error)) ? null
    : <div className="objectives-result-textstate is-error" role="alert">{t("objectives.results.loadFailed", { code: error })}</div>;
  if (loaded === null) return failed ?? <div className="objectives-result-textstate" role="status">{t("objectives.results.loading")}</div>;
  return (
    <>
      {failed}
      <TextBody text={loaded.text} name={path} t={t} />
      {loaded.more ? (
        <button type="button" className="objectives-btn objectives-result-more" disabled={loading} onClick={() => setLimit((value) => value + SHARED_FOLDER_LIMITS.textBytes)}>
          {t(loading ? "objectives.results.loading" : "objectives.shared.loadMore")}
        </button>
      ) : null}
    </>
  );
}

class SharedReadError extends Error {
  constructor(readonly code: string) { super(code); }
}

const PrGlyph = () => <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="4.5" cy="3.8" r="1.6" /><circle cx="4.5" cy="12.2" r="1.6" /><circle cx="11.5" cy="12.2" r="1.6" /><path d="M4.5 5.4v5.2M11.5 10.6V6.5a2 2 0 0 0-2-2H7.5M9 3l-1.5 1.5L9 6" /></svg>;
