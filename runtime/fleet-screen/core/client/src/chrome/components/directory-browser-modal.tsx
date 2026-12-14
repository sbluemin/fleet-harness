import {
  PopupPortal,
  usePopupDismiss,
  usePopupFocus,
  usePopupLayerId,
  type PopupDismissReason,
} from "@fleet-console/ui/popup-layer";
import { ChevronGlyph } from "@fleet-console/ui/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { FailureNotice } from "../../../../../features/execution/client/components/failure-notice.js";

import { ApiError, listTheaterFolders, type TheaterFolderListResponse } from "../../integration/api.js";
import { describeTheaterFolderFailure } from "../../integration/failure-notices.js";
import { useT } from "../../i18n/index.js";
import { useOptionalActiveServerStore } from "../../runtime/screen-context.js";

interface DirectoryBrowserModalProps {
  readonly open: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: (path: string) => void;
  /** 폴더의 소유 Console이 읽는다. 호출자는 인증된 원격 목록 포트를 주입할 수 있다. */
  readonly listFolders?: typeof listTheaterFolders;
}

// 경로 한 마디 = breadcrumb 항로 위의 한 구역. path는 그 마디까지 누적된 절대 경로다.
interface BreadcrumbSegment {
  readonly label: string;
  readonly path: string;
}

const LIST_ID = "directory-browser-sectors";

export function DirectoryBrowserModal({ open, onCancel, onConfirm, listFolders = listTheaterFolders }: DirectoryBrowserModalProps) {
  const t = useT();
  const layerId = usePopupLayerId();
  const activeServerKey = useOptionalActiveServerStore()?.id ?? "__standalone__";
  const activeServerKeyRef = useRef(activeServerKey);
  activeServerKeyRef.current = activeServerKey;
  const [trackedKey, setTrackedKey] = useState(activeServerKey);
  const [listing, setListing] = useState<TheaterFolderListResponse | null>(null);
  const [loadingPath, setLoadingPath] = useState<string | null>(null);
  // 서버가 보낸 거절 코드를 그대로 담는다. 화면에 나가기 전에 문장으로 옮겨지므로, 여기에
  // 표시용 문자열을 넣으면 그 번역 자리가 사라진다.
  const [failureCode, setFailureCode] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [editingPath, setEditingPath] = useState(false);
  const [jumpPath, setJumpPath] = useState("");
  const [courseScrolledLeft, setCourseScrolledLeft] = useState(false);
  const [highlight, setHighlight] = useState(0);
  if (trackedKey !== activeServerKey) {
    setTrackedKey(activeServerKey);
    setListing(null);
    setLoadingPath(null);
    setFailureCode(null);
    setQuery("");
    setEditingPath(false);
    setJumpPath("");
    setHighlight(0);
  }
  const cardRef = useRef<HTMLElement | null>(null);
  const filterRef = useRef<HTMLInputElement | null>(null);
  const jumpInputRef = useRef<HTMLInputElement | null>(null);
  const courseRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  // 디렉터리 한 레벨을 정찰해 목록으로 받는다. 진입/상위이동/breadcrumb 점프가 모두 이 경로를 탄다.
  const loadPath = async (path: string | null, signal?: AbortSignal) => {
    const originKey = activeServerKeyRef.current;
    setLoadingPath(path);
    setFailureCode(null);
    setQuery("");
    setHighlight(0);
    try {
      const next = await listFolders(path, signal);
      if (activeServerKeyRef.current !== originKey) return;
      setListing(next);
      setEditingPath(false);
      setJumpPath("");
    } catch (loadError) {
      if (loadError instanceof DOMException && loadError.name === "AbortError") return;
      if (activeServerKeyRef.current !== originKey) return;
      // ApiError.message는 서버가 실어 보낸 거절 코드다. 코드가 아닌 예외는 이 매핑이
      // 아는 어휘가 아니므로 일반 문장으로 떨어뜨린다.
      setFailureCode(loadError instanceof ApiError ? loadError.message : "");
    } finally {
      if (activeServerKeyRef.current === originKey) setLoadingPath(null);
    }
  };

  // 모달이 열리는 순간(또는 서버 전환 시) 홈 디렉터리부터 정찰을 시작한다. 닫히면 abort.
  useEffect(() => {
    if (!open) {
      setEditingPath(false);
      setJumpPath("");
      return;
    }
    const controller = new AbortController();
    void loadPath(null, controller.signal);
    return () => controller.abort();
    // loadPath는 매 렌더 새로 만들어지지만 open/서버 전이에서만 트리거하면 충분하다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, activeServerKey]);

  // 경로 편집 모드가 아니면 필터 입력에 포커스를 둬 곧바로 타이핑 검색이 가능하게 한다.
  useEffect(() => {
    if (open && !editingPath) filterRef.current?.focus();
  }, [open, listing?.path, editingPath]);

  // 경로 직접 입력을 열면 현재 경로를 선택 상태로 채워 붙여넣기·수정 둘 다 바로 하게 한다.
  useEffect(() => {
    if (!open || !editingPath) return;
    const input = jumpInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [open, editingPath]);

  const entries = listing?.entries ?? [];
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle === "") return entries;
    return entries.filter((entry) => entry.name.toLowerCase().includes(needle));
  }, [entries, query]);

  const breadcrumb = useMemo(() => (listing ? buildBreadcrumb(listing) : []), [listing]);
  const activeDrive = listing ? getDrivePrefix(listing.path) : null;
  const roots = listing?.roots ?? [];
  const showRoots = roots.length > 1;
  const windowsPaths = listing ? detectSeparator(listing) === "\\" : false;

  // 깊은 경로에서 지금 폴더(마지막 마디)가 늘 보이도록 브레드크럼 띠를 오른쪽 끝으로 민다.
  useLayoutEffect(() => {
    const strip = courseRef.current;
    if (!strip) {
      setCourseScrolledLeft(false);
      return;
    }
    strip.scrollLeft = strip.scrollWidth;
    setCourseScrolledLeft(strip.scrollLeft > 1);
  }, [breadcrumb, editingPath]);

  // filtered가 줄면 하이라이트가 범위를 벗어날 수 있으니 항상 끝으로 클램프한다.
  const activeIndex = filtered.length === 0 ? -1 : Math.min(highlight, filtered.length - 1);

  // 하이라이트된 구역을 항상 보이도록 스크롤한다.
  useEffect(() => {
    if (activeIndex < 0) return;
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, listing?.path]);

  const handleDismiss = useCallback((reason: PopupDismissReason) => {
    if (reason === "escape") {
      // 경로 편집 중이면 첫 Esc는 브레드크럼으로 복귀, 필터가 차 있으면 필터만 비우고,
      // 둘 다 비어 있거나 바깥 클릭·강제 닫기(dismissAllLayers)면 모달을 닫는다.
      if (editingPath) {
        setEditingPath(false);
        setFailureCode(null);
        return;
      }
      if (query !== "") {
        setQuery("");
        return;
      }
    }
    onCancel();
  }, [editingPath, onCancel, query]);

  usePopupDismiss({
    open,
    layerId,
    surfaceRef: cardRef,
    outsidePolicy: "topmost",
    onDismiss: handleDismiss,
  });

  usePopupFocus({
    open,
    layerId,
    containerRef: cardRef,
    initialFocusRef: filterRef,
    trapTab: true,
    restoreFocus: true,
  });

  if (!open) return null;

  const currentPath = listing?.path ?? null;
  const targetParts = currentPath ? splitTargetPath(currentPath) : null;

  const enterSector = (entry: { readonly path: string; readonly accessible: boolean }) => {
    if (entry.accessible && loadingPath === null) void loadPath(entry.path);
  };

  const goUp = () => {
    if (listing?.parentPath != null && loadingPath === null) void loadPath(listing.parentPath);
  };

  const openPathEditor = () => {
    if (loadingPath !== null) return;
    setJumpPath(currentPath ?? "");
    setEditingPath(true);
  };

  const closePathEditor = () => {
    setEditingPath(false);
    setFailureCode(null);
  };

  const jumpToPath = () => {
    const target = jumpPath.trim();
    if (target !== "" && loadingPath === null) void loadPath(target);
  };

  const activeRowId = activeIndex >= 0 ? `${LIST_ID}-${activeIndex}` : undefined;

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "l") {
      event.preventDefault();
      openPathEditor();
      return;
    }
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setHighlight((value) => Math.min(value + 1, Math.max(filtered.length - 1, 0)));
        return;
      case "ArrowUp":
        event.preventDefault();
        setHighlight((value) => Math.max(value - 1, 0));
        return;
      case "Enter": {
        event.preventDefault();
        const target = filtered[activeIndex];
        if (target) enterSector(target);
        return;
      }
      case "Backspace":
        // 빈 필터에서의 Backspace만 상위 구역으로 — 입력 편집을 방해하지 않는다.
        if (query === "") {
          event.preventDefault();
          goUp();
        }
        return;
      default:
        return;
    }
  };

  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div className="directory-browser-overlay" role="presentation">
        <div className="directory-browser-scrim" role="presentation" aria-hidden="true" />
        <section
          ref={cardRef}
          className="directory-browser-card"
          role="dialog"
          aria-modal="true"
          aria-label={t("chrome.directoryBrowser.dialogAria")}
          onKeyDown={handleKeyDown}
        >
          <div className="directory-browser-top">
            <header className="directory-browser-header">
              <h2>{t("chrome.directoryBrowser.title")}</h2>
              <button type="button" className="directory-browser-close" onClick={onCancel} aria-label={t("common.close")}>×</button>
            </header>

            <div className="directory-browser-toolbar">
              <div className="directory-browser-filter">
                <span className="directory-browser-filter-glyph" aria-hidden="true"><ScanGlyph /></span>
                <input
                  ref={filterRef}
                  type="text"
                  className="directory-browser-filter-input"
                  placeholder={t("chrome.directoryBrowser.filterPlaceholder")}
                  aria-label={t("chrome.directoryBrowser.filterAria")}
                  aria-controls={LIST_ID}
                  value={query}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setHighlight(0);
                  }}
                />
                {query !== "" ? (
                  <button
                    type="button"
                    className="directory-browser-filter-clear"
                    aria-label={t("chrome.directoryBrowser.clearFilter")}
                    onClick={() => {
                      setQuery("");
                      filterRef.current?.focus();
                    }}
                    onKeyDown={(event) => event.stopPropagation()}
                  >
                    ×
                  </button>
                ) : null}
              </div>
              <button
                type="button"
                className="directory-browser-up"
                disabled={listing?.parentPath == null || loadingPath !== null}
                title={t("chrome.directoryBrowser.upTitle")}
                onClick={goUp}
              >
                <UpGlyph />
                <span>{t("chrome.directoryBrowser.up")}</span>
              </button>
            </div>

            <div className="directory-browser-path-bar">
              {editingPath ? (
                <div className="directory-browser-jump">
                  <input
                    ref={jumpInputRef}
                    type="text"
                    className="directory-browser-jump-input"
                    placeholder={t("chrome.directoryBrowser.jumpPlaceholder", { example: windowsPaths ? "D:\\projects" : "/workspace/project" })}
                    aria-label={t("chrome.directoryBrowser.jumpAria")}
                    value={jumpPath}
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(event) => setJumpPath(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") return;
                      event.stopPropagation();
                      if (event.key === "Enter") {
                        event.preventDefault();
                        jumpToPath();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="directory-browser-jump-button"
                    disabled={jumpPath.trim() === "" || loadingPath !== null}
                    onClick={jumpToPath}
                    onKeyDown={(event) => event.stopPropagation()}
                  >
                    {t("chrome.directoryBrowser.go")}
                  </button>
                  <button
                    type="button"
                    className="directory-browser-jump-cancel"
                    aria-label={t("common.cancel")}
                    onClick={closePathEditor}
                    onKeyDown={(event) => event.stopPropagation()}
                  >
                    ×
                  </button>
                </div>
              ) : (
                <>
                  {showRoots ? (
                    <div className="directory-browser-roots" role="group" aria-label={t("chrome.directoryBrowser.drives")}>
                      {roots.map((root) => {
                        const isActive = activeDrive != null && getDrivePrefix(root) === activeDrive;
                        return (
                          <button
                            type="button"
                            key={root}
                            className={`directory-browser-root-tab ${isActive ? "is-active" : ""}`}
                            aria-current={isActive ? "location" : undefined}
                            disabled={loadingPath !== null}
                            title={root}
                            onClick={() => {
                              if (loadingPath === null) void loadPath(root);
                            }}
                            onKeyDown={(event) => event.stopPropagation()}
                          >
                            {formatRootLabel(root)}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                  <nav
                    ref={courseRef}
                    className={`directory-browser-course ${courseScrolledLeft ? "is-scrolled-left" : ""}`}
                    aria-label={t("chrome.directoryBrowser.path")}
                    onScroll={(event) => setCourseScrolledLeft(event.currentTarget.scrollLeft > 1)}
                  >
                    {breadcrumb.map((segment, index) => {
                      const isLast = index === breadcrumb.length - 1;
                      return (
                        <span className="directory-browser-course-seg" key={segment.path}>
                          {index > 0 ? <ChevronGlyph direction="right" className="directory-browser-course-sep" /> : null}
                          <button
                            type="button"
                            className={`directory-browser-crumb ${isLast ? "is-current" : ""}`}
                            aria-current={isLast ? "location" : undefined}
                            disabled={isLast || loadingPath !== null}
                            title={segment.path}
                            onClick={() => void loadPath(segment.path)}
                          >
                            {segment.label}
                          </button>
                        </span>
                      );
                    })}
                  </nav>
                  <button
                    type="button"
                    className="directory-browser-path-edit"
                    disabled={loadingPath !== null}
                    onClick={openPathEditor}
                    onKeyDown={(event) => event.stopPropagation()}
                  >
                    <PathEditGlyph />
                    <span>{t("chrome.directoryBrowser.enterPath")}</span>
                  </button>
                </>
              )}
            </div>

            {failureCode !== null ? (
              <FailureNotice {...describeTheaterFolderFailure(failureCode, t)} className="directory-browser-failure" />
            ) : null}
          </div>

          <div
            className="directory-browser-list"
            id={LIST_ID}
            role="listbox"
            aria-label={t("chrome.directoryBrowser.folders")}
            aria-busy={loadingPath !== null}
            aria-activedescendant={activeRowId}
            ref={listRef}
          >
            {loadingPath !== null ? (
              <p className="directory-browser-state is-live"><span className="directory-browser-scan-dot" aria-hidden="true" />{t("chrome.directoryBrowser.loadingFolders")}</p>
            ) : filtered.length === 0 ? (
              <p className="directory-browser-state">{query !== "" ? t("chrome.directoryBrowser.noMatch") : t("chrome.directoryBrowser.noFolders")}</p>
            ) : (
              filtered.map((entry, index) => (
                <div
                  key={entry.path}
                  id={`${LIST_ID}-${index}`}
                  data-index={index}
                  role="option"
                  aria-selected={index === activeIndex}
                  aria-disabled={!entry.accessible}
                  className={`directory-browser-sector ${index === activeIndex ? "is-active" : ""} ${entry.accessible ? "" : "is-locked"}`}
                  title={entry.path}
                  onClick={() => {
                    setHighlight(index);
                    enterSector(entry);
                  }}
                >
                  <span className="directory-browser-sector-glyph" aria-hidden="true"><FolderGlyph /></span>
                  <span className="directory-browser-sector-name">{entry.name}</span>
                  {entry.accessible ? (
                    <ChevronGlyph direction="right" className="directory-browser-sector-advance" />
                  ) : (
                    <span className="directory-browser-sector-lock"><LockGlyph /> {t("chrome.directoryBrowser.locked")}</span>
                  )}
                </div>
              ))
            )}
            {listing?.truncated ? <p className="directory-browser-truncated">{t("chrome.directoryBrowser.truncated")}</p> : null}
          </div>

          <footer className="directory-browser-actions">
            <div className="directory-browser-target">
              <span className="directory-browser-target-path" title={currentPath ?? ""}>
                {targetParts ? (
                  <>
                    {targetParts.parent !== "" ? <span className="directory-browser-target-parent">{targetParts.parent}</span> : null}
                    <span className="directory-browser-target-leaf">{targetParts.leaf}</span>
                  </>
                ) : t("common.loading")}
              </span>
              <p className="directory-browser-note">{t("chrome.directoryBrowser.trustNotice")}</p>
            </div>
            <div className="directory-browser-buttons">
              <button type="button" className="directory-browser-button" onClick={onCancel}>{t("common.cancel")}</button>
              <button
                type="button"
                className="directory-browser-button is-primary"
                disabled={currentPath === null || loadingPath !== null}
                onClick={() => currentPath && onConfirm(currentPath)}
              >
                {t("chrome.directoryBrowser.addTheater")}
              </button>
            </div>
          </footer>
        </section>
      </div>
    </PopupPortal>
  );
}

// 현재 절대 경로를 breadcrumb 마디 배열로 분해한다. 루트(/ 또는 C:\)가 항상 첫 마디다.
function buildBreadcrumb(listing: TheaterFolderListResponse): BreadcrumbSegment[] {
  const separator = detectSeparator(listing);
  if (separator === "/") {
    const segments: BreadcrumbSegment[] = [{ label: "/", path: "/" }];
    let accumulated = "";
    for (const part of listing.path.split("/").filter(Boolean)) {
      accumulated += `/${part}`;
      segments.push({ label: part, path: accumulated });
    }
    return segments;
  }
  const driveMatch = /^([A-Za-z]:)\\?/.exec(listing.path);
  const drive = driveMatch ? `${driveMatch[1]}\\` : (listing.roots[0] ?? "C:\\");
  const segments: BreadcrumbSegment[] = [{ label: drive, path: drive }];
  let accumulated = drive.replace(/\\$/, "");
  for (const part of listing.path.slice(drive.length).split("\\").filter(Boolean)) {
    accumulated += `\\${part}`;
    segments.push({ label: part, path: accumulated });
  }
  return segments;
}

// win32 드라이브 루트(C:\)나 백슬래시 경로면 \, 그 외에는 POSIX /.
function detectSeparator(listing: TheaterFolderListResponse): "\\" | "/" {
  if (listing.roots.some((root) => /^[A-Za-z]:\\$/.test(root))) return "\\";
  if (/^[A-Za-z]:\\/.test(listing.path)) return "\\";
  return "/";
}

function getDrivePrefix(path: string): string | null {
  const match = /^([A-Za-z]:)\\?/.exec(path);
  return match?.[1]?.toLowerCase() ?? null;
}

function formatRootLabel(root: string): string {
  return root.replace(/[\\/]+$/, "") || root;
}

// 긴 경로에서도 끝 폴더 이름이 잘리지 않도록 상위 접두부와 끝 마디를 나눈다.
function splitTargetPath(fullPath: string): { readonly parent: string; readonly leaf: string } {
  const trimmed = fullPath.length > 1 && !/^[A-Za-z]:\\$/.test(fullPath)
    ? fullPath.replace(/[\\/]+$/, "")
    : fullPath;
  const separatorIndex = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (separatorIndex <= 0 || /^[A-Za-z]:\\$/.test(trimmed)) {
    return { parent: "", leaf: trimmed };
  }
  return {
    parent: trimmed.slice(0, separatorIndex),
    leaf: trimmed.slice(separatorIndex),
  };
}

function FolderGlyph() {
  return (
    <svg viewBox="0 0 18 18" aria-hidden="true">
      <path d="M2.4 5.2c0-.7.6-1.3 1.3-1.3h2.7l1.4 1.5h6.5c.7 0 1.3.6 1.3 1.3v6.4c0 .7-.6 1.3-1.3 1.3H3.7c-.7 0-1.3-.6-1.3-1.3z" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
    </svg>
  );
}

function ScanGlyph() {
  // 정찰/탐색 — 돋보기.
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="7" cy="7" r="4.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M10.2 10.2 13.5 13.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function UpGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 12.5V4M4.5 7.5 8 4l3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PathEditGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 13h10M11.1 3.6a1.2 1.2 0 0 1 1.7 1.7L6.7 11.4 4.2 12l.6-2.5z" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function LockGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <rect x="3.6" y="7" width="8.8" height="6.2" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d="M5.6 7V5.4a2.4 2.4 0 0 1 4.8 0V7" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}
