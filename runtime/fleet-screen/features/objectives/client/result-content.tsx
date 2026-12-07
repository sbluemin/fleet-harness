import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { renderMarkdown } from "@fleet-console/markdown/core";
import { installDiagramHydrator, releaseDiagramHydrator } from "@fleet-console/markdown/mermaid";
import "@fleet-console/markdown/styles.css";
import type { ConsoleLocale, Translate } from "@fleet-console/i18n";
import type { ObjectiveResult, PrObservation } from "@fleet-console/protocol/features/objectives/shared/types";
import type { SharedFileChunk, SharedFolderEntry } from "@fleet-console/protocol/features/objectives/shared/shared-folder";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { getActiveServer, requestServer } from "../../../core/client/src/runtime/server-bucket.js";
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

/** 상대 시각이 낡지 않게 — 30초마다 다시 그린다. */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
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

/** 확장자는 분류만 맡는다. 미리보기는 서버 판정을 따르고, 기타는 내려받기만 허용한다. */
export function sharedFolderPreviewable(entry: SharedFolderEntry): boolean {
  return entry.kind !== "file" && sharedFolderGroupId(entry) !== "other";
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

/**
 * 보기 방식 — Markdown 은 렌더하고, JSON 은 등록된 json 강조의 코드 블록, 그 밖(LOG·TXT)은 평문 그대로.
 * 등록되지 않은 언어는 자동 감지 강조로 떨어지므로 LOG·TXT 는 렌더러를 거치지 않는다.
 */
function textMode(name: string): "markdown" | "json" | "plain" {
  const ext = extension(name);
  return ext === "md" || ext === "markdown" ? "markdown" : ext === "json" ? "json" : "plain";
}

/** JSON 을 코드 블록으로 감싼다 — 울타리는 본문의 가장 긴 backtick 보다 길게. */
function fencedJson(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}json\n${text}\n${fence}`;
}

/** `plain` 은 확장자와 무관하게 글자 그대로만 보인다. 서식 보기는 출처와 무관하게 같은 무력화 규칙을 거친다. */
export function EvidenceTextContent({ t, src, name, plain = false }: { readonly t: T; readonly src: string; readonly name: string; readonly plain?: boolean }) {
  const activeServer = useOptionalActiveServerStore();
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [loaded, setLoaded] = useState<{ readonly text: string } | { readonly error: string } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const originStore = activeServer ?? getActiveServer();
    setLoaded(null);
    requestServer(src, { signal: controller.signal }, originStore)
      .then(async (response) => {
        if (controller.signal.aborted || originStore !== getActiveServer()) return;
        if (!response.ok) {
          const code = ((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? `http_${response.status}`;
          if (controller.signal.aborted || originStore !== getActiveServer()) return;
          setLoaded({ error: code });
          return;
        }
        const text = await response.text();
        if (controller.signal.aborted || originStore !== getActiveServer()) return;
        setLoaded({ text });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted && originStore === getActiveServer() && !isConnectionSwitchedError(error) && !isNoActiveConnectionError(error)) {
          setLoaded({ error: "network" });
        }
      });
    return () => controller.abort();
  }, [src, activeServer]);
  const mode = plain ? "plain" : textMode(name);
  const html = useMemo(() => {
    if (!loaded || !("text" in loaded) || mode === "plain") return "";
    const rendered = renderMarkdown(mode === "json" ? fencedJson(loaded.text) : loaded.text, { copyLabel: t("objectives.results.copy"), copyAriaLabel: (language) => t("objectives.results.copyCode", { language }) }).html;
    const doc = new DOMParser().parseFromString(rendered, "text/html");
    neutralizeUntrustedDom(doc.body);
    return doc.body.innerHTML;
  }, [loaded, mode, t]);
  // React는 이 객체의 참조로 innerHTML 갱신을 판단한다. 본문이 같으면 하이드레이터가 만든 SVG·클릭 대상을 보존한다.
  const markup = useMemo(() => ({ __html: html }), [html]);
  useEffect(() => {
    const root = bodyRef.current;
    if (!root || !html) return;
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
  }, [html, t]);
  const onCopy = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-action="copy-code"]');
    const code = button?.closest("pre")?.getAttribute("data-code");
    if (!button || !code) return;
    void navigator.clipboard?.writeText(code).then(() => {
      const original = button.textContent;
      button.textContent = t("objectives.results.copied");
      window.setTimeout(() => { button.textContent = original; }, 1200);
    }, () => undefined);
  }, [t]);
  return loaded === null ? <div className="objectives-result-textstate" role="status">{t("objectives.results.loading")}</div>
    : "error" in loaded ? <div className="objectives-result-textstate is-error" role="alert">{t("objectives.results.loadFailed", { code: loaded.error })}</div>
    : mode === "plain" ? <div className="markdown-body objectives-result-markdown" tabIndex={0}><pre className="objectives-result-plain"><code>{loaded.text}</code></pre></div>
    : <div ref={bodyRef} className="markdown-body objectives-result-markdown" tabIndex={0} onClick={onCopy} dangerouslySetInnerHTML={markup} />;
}

const SHARED_CHUNK_THRESHOLD_BYTES = 768 * 1024;

function decodeBase64Bytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * 공유 폴더(`shared/`) 텍스트·마크다운 파일 뷰어 — 기존 마크다운 렌더러(`renderMarkdown` + 무력화 + 다이어그램)와
 * 원클릭 전체 복사, 대용량 파일의 `shared/chunk` 이어 읽기를 공용으로 제공한다.
 */
export function SharedFileTextContent({
  t,
  objectiveId,
  entry,
  plain = false,
  copyLabel,
  copiedLabel,
  loadMoreLabel,
}: {
  readonly t: T;
  readonly objectiveId: string;
  readonly entry: SharedFolderEntry;
  readonly plain?: boolean;
  readonly copyLabel?: string;
  readonly copiedLabel?: string;
  readonly loadMoreLabel?: string;
}) {
  const activeServer = useOptionalActiveServerStore();
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const decoderRef = useRef<TextDecoder | null>(null);
  const loadGenRef = useRef(0);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [copied, setCopied] = useState(false);
  const name = entry.path.split("/").at(-1) ?? entry.path;

  useEffect(() => {
    const controller = new AbortController();
    const originStore = activeServer ?? getActiveServer();
    const loadGen = loadGenRef.current + 1;
    loadGenRef.current = loadGen;
    decoderRef.current = null;
    setText(null);
    setError(null);
    setNextOffset(null);
    setVersion(null);
    setLoadingMore(false);
    setCopied(false);

    const loadInitial = async (): Promise<void> => {
      try {
        if (entry.bytes > SHARED_CHUNK_THRESHOLD_BYTES) {
          const response = await requestServer(
            sharedChunkUrl(objectiveId, entry.path, 0),
            { signal: controller.signal },
            originStore,
          );
          if (controller.signal.aborted || loadGen !== loadGenRef.current || originStore !== getActiveServer()) return;
          if (!response.ok) {
            const code = ((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? `http_${response.status}`;
            setError(code);
            return;
          }
          const chunk = (await response.json()) as SharedFileChunk;
          if (controller.signal.aborted || loadGen !== loadGenRef.current || originStore !== getActiveServer()) return;
          const decoder = new TextDecoder("utf-8", { fatal: false });
          decoderRef.current = decoder;
          setText(decoder.decode(decodeBase64Bytes(chunk.data), { stream: chunk.next !== null }));
          setNextOffset(chunk.next);
          setVersion(chunk.version);
          return;
        }
        const response = await requestServer(
          sharedFileUrl(objectiveId, entry.path),
          { signal: controller.signal },
          originStore,
        );
        if (controller.signal.aborted || loadGen !== loadGenRef.current || originStore !== getActiveServer()) return;
        if (response.status === 413) {
          const chunkResp = await requestServer(
            sharedChunkUrl(objectiveId, entry.path, 0),
            { signal: controller.signal },
            originStore,
          );
          if (controller.signal.aborted || loadGen !== loadGenRef.current || originStore !== getActiveServer()) return;
          if (!chunkResp.ok) {
            setError(`http_${chunkResp.status}`);
            return;
          }
          const chunk = (await chunkResp.json()) as SharedFileChunk;
          if (controller.signal.aborted || loadGen !== loadGenRef.current || originStore !== getActiveServer()) return;
          const decoder = new TextDecoder("utf-8", { fatal: false });
          decoderRef.current = decoder;
          setText(decoder.decode(decodeBase64Bytes(chunk.data), { stream: chunk.next !== null }));
          setNextOffset(chunk.next);
          setVersion(chunk.version);
          return;
        }
        if (!response.ok) {
          const code = ((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? `http_${response.status}`;
          setError(code);
          return;
        }
        const body = await response.text();
        if (controller.signal.aborted || loadGen !== loadGenRef.current || originStore !== getActiveServer()) return;
        setText(body);
      } catch (err: unknown) {
        if (!controller.signal.aborted && loadGen === loadGenRef.current && originStore === getActiveServer() && !isConnectionSwitchedError(err) && !isNoActiveConnectionError(err)) {
          setError("network");
        }
      }
    };
    void loadInitial();
    return () => controller.abort();
  }, [objectiveId, entry.path, entry.bytes, entry.modifiedAt, activeServer]);

  const handleLoadMore = useCallback(() => {
    if (loadingMore || nextOffset === null) return;
    const originStore = activeServer ?? getActiveServer();
    const loadGen = loadGenRef.current;
    setLoadingMore(true);
    void requestServer(sharedChunkUrl(objectiveId, entry.path, nextOffset, version), undefined, originStore)
      .then(async (response) => {
        if (loadGen !== loadGenRef.current || originStore !== getActiveServer()) return;
        if (!response.ok) {
          const code = ((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? `http_${response.status}`;
          setError(code);
          return;
        }
        const chunk = (await response.json()) as SharedFileChunk;
        if (loadGen !== loadGenRef.current || originStore !== getActiveServer()) return;
        const decoder = decoderRef.current ?? new TextDecoder("utf-8", { fatal: false });
        decoderRef.current = decoder;
        const decoded = decoder.decode(decodeBase64Bytes(chunk.data), { stream: chunk.next !== null });
        setText((prev) => `${prev ?? ""}${decoded}`);
        setNextOffset(chunk.next);
        setVersion(chunk.version);
      })
      .catch(() => {
        if (loadGen === loadGenRef.current) setError("network");
      })
      .finally(() => {
        if (loadGen === loadGenRef.current) setLoadingMore(false);
      });
  }, [loadingMore, nextOffset, activeServer, objectiveId, entry.path, version]);

  const mode = plain ? "plain" : textMode(name);
  const html = useMemo(() => {
    if (text === null || mode === "plain") return "";
    const rendered = renderMarkdown(mode === "json" ? fencedJson(text) : text, {
      copyLabel: t("objectives.results.copy"),
      copyAriaLabel: (language) => t("objectives.results.copyCode", { language }),
    }).html;
    const doc = new DOMParser().parseFromString(rendered, "text/html");
    neutralizeUntrustedDom(doc.body);
    return doc.body.innerHTML;
  }, [text, mode, t]);
  const markup = useMemo(() => ({ __html: html }), [html]);

  useEffect(() => {
    const root = bodyRef.current;
    if (!root || !html) return;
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
  }, [html, t]);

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

  const onCopyAll = useCallback(() => {
    if (text === null) return;
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    }, () => undefined);
  }, [text]);

  if (text === null && error === null) {
    return <div className="objectives-result-textstate" role="status">{t("objectives.results.loading")}</div>;
  }
  if (error !== null && text === null) {
    return <div className="objectives-result-textstate is-error" role="alert">{t("objectives.results.loadFailed", { code: error })}</div>;
  }
  return (
    <div className="objectives-shared-text-viewer" data-shared-text-mode={mode}>
      <div className="objectives-shared-text-toolbar">
        <button
          type="button"
          className="objectives-btn"
          data-shared-copy-all="true"
          onClick={onCopyAll}
        >
          {copied ? (copiedLabel ?? t("objectives.results.copied")) : (copyLabel ?? t("objectives.results.copy"))}
        </button>
        {nextOffset !== null ? (
          <button
            type="button"
            className="objectives-btn"
            data-shared-load-more="true"
            disabled={loadingMore}
            onClick={handleLoadMore}
          >
            {loadMoreLabel ?? (loadingMore ? t("objectives.results.loading") : "Load more")}
          </button>
        ) : null}
      </div>
      {error ? <div className="objectives-result-textstate is-error" role="alert">{t("objectives.results.loadFailed", { code: error })}</div> : null}
      {mode === "plain" ? (
        <div className="markdown-body objectives-result-markdown" tabIndex={0}>
          <pre className="objectives-result-plain"><code>{text}</code></pre>
        </div>
      ) : (
        <div ref={bodyRef} className="markdown-body objectives-result-markdown" tabIndex={0} onClick={onCopyCode} dangerouslySetInnerHTML={markup} />
      )}
    </div>
  );
}

const PrGlyph = () => <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="4.5" cy="3.8" r="1.6" /><circle cx="4.5" cy="12.2" r="1.6" /><circle cx="11.5" cy="12.2" r="1.6" /><path d="M4.5 5.4v5.2M11.5 10.6V6.5a2 2 0 0 0-2-2H7.5M9 3l-1.5 1.5L9 6" /></svg>;
