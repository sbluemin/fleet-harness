import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { FailureNotice } from "../../../../../features/execution/client/components/failure-notice.js";

import { ApiError, listTheaterFolders, type TheaterFolderListResponse } from "../../integration/api.js";
import { describeTheaterFolderFailure, describeTheaterRegistrationError } from "../../integration/failure-notices.js";
import { useT } from "../../i18n/index.js";
import { getFleetLead } from "../../runtime/fleet.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { MachineChip } from "../components/machine-chip.js";
import { MobileIcon } from "./mobile-icons.js";
import { readCommodoreList, refreshCommodoreList, serverOfCommodore } from "../../../../../features/commodore/client/commodore-list.js";
import { addCommodoreTheaterFromPath } from "../../../../../features/commodore/client/theaters-api.js";
import { MobileSheet } from "./mobile-sheet.js";
import { pushMobileSheet, setMobileListTheater } from "./mobile-store.js";
import { showMobileToast } from "./mobile-toast.js";
import "./mobile-home.css";

/** 그 사령관의 머신에서 폴더를 골라 작전 구역으로 더한다. */
export function openAddTheaterSheet(commodoreId: string, t: ReturnType<typeof useT>, onAdded?: () => void): void {
  pushMobileSheet({
    kind: "custom",
    render: (dismiss) => (
      <MobileFolderSheet
        initialCommodoreId={commodoreId}
        onClose={dismiss}
        onConfirm={(path) => {
          dismiss();
          void addCommodoreTheater(commodoreId, path, t).then((added) => { if (added) onAdded?.(); });
        }}
      />
    ),
  });
}

/** 작전 구역을 그 사령관의 머신에 더하고 결과를 알린다. 더했으면 참이다. */
export async function addCommodoreTheater(commodoreId: string, path: string, t: ReturnType<typeof useT>): Promise<boolean> {
  const server = serverOfCommodore(commodoreId);
  try {
    const theaterId = await addCommodoreTheaterFromPath(commodoreId, path, server);
    if (!theaterId) return false;
    await refreshCommodoreList(server);
    setMobileListTheater({ commodoreId, theaterId });
    const label = readCommodoreList(server).find((row) => row.commodoreId === commodoreId)?.theaters.find((row) => row.theaterId === theaterId)?.label;
    if (label) showMobileToast(t("mobile.toast.theaterAdded", { name: label }));
    return true;
  } catch (error) {
    showMobileToast(describeTheaterRegistrationError(error, t));
    return false;
  }
}

export interface FolderTargetCommodore {
  readonly server: ServerStore;
  readonly commodoreId: string;
  readonly label: string;
}

/**
 * Theater 추가 시트(S-15, 전체 높이). 지금 경로(모노), 거르기 입력칸,
 * 위로·절대 경로 이동·브레드크럼·루트 선택, 묶음 행으로 폴더 들어가기.
 * 하위 폴더를 라디오로 고르거나, 고르지 않으면 지금 열려 있는 폴더 자체를 「이 폴더 추가」로 등록한다.
 */
export function MobileFolderSheet({
  onClose,
  onConfirm,
  commodores,
  initialCommodoreId,
}: {
  readonly onClose: () => void;
  readonly onConfirm: (path: string, commodoreId?: string | null) => void;
  readonly commodores?: readonly FolderTargetCommodore[];
  readonly initialCommodoreId?: string | null;
}) {
  const t = useT(true);
  const [listing, setListing] = useState<TheaterFolderListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [failureCode, setFailureCode] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [jump, setJump] = useState("");
  // 고른 하위 폴더(라디오). 비어 있으면 지금 열려 있는 폴더 자체를 추가 대상으로 삼는다.
  const [picked, setPicked] = useState<string | null>(null);
  const [selectedCommodoreId, setSelectedCommodoreId] = useState<string | null>(() => {
    if (!commodores || commodores.length === 0) return initialCommodoreId ?? null;
    if (initialCommodoreId && commodores.some((item) => item.commodoreId === initialCommodoreId)) return initialCommodoreId;
    return commodores[0]!.commodoreId;
  });

  // 폴더는 고른 사령관이 사는 머신의 것이다. 사령관이 없으면 대표의 폴더를 보인다.
  const server = (selectedCommodoreId ? serverOfCommodore(selectedCommodoreId) : null) ?? getFleetLead();
  const requestRef = useRef(0);
  const load = async (path: string | null, signal?: AbortSignal, clearJump = false) => {
    const request = ++requestRef.current;
    setLoading(true);
    setFailureCode(null);
    setQuery("");
    setPicked(null);
    try {
      const next = await listTheaterFolders(path, signal, server);
      if (request !== requestRef.current) return;
      setListing(next);
      if (clearJump) setJump("");
    }
    catch (error) {
      if (request !== requestRef.current || (error instanceof DOMException && error.name === "AbortError")) return;
      setFailureCode(error instanceof ApiError ? error.message : "");
    } finally { if (request === requestRef.current) setLoading(false); }
  };
  useEffect(() => {
    const controller = new AbortController();
    setListing(null);
    void load(null, controller.signal);
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 머신이 바뀔 때만 처음부터 읽는다.
  }, [server]);

  const entries = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const all = listing?.entries ?? [];
    return needle === "" ? all : all.filter((entry) => entry.name.toLowerCase().includes(needle));
  }, [listing, query]);
  const crumbs = useMemo(() => (listing ? breadcrumbs(listing) : []), [listing]);
  // 경로 칩 띠는 폰 폭보다 길어지기 쉽다 — 지금 폴더(마지막 칩)가 늘 보이게, 경로가 바뀔 때마다(열기·위로·칩·들어가기) 띠를 끝으로 민다.
  const crumbsRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const strip = crumbsRef.current;
    if (strip) strip.scrollLeft = strip.scrollWidth;
  }, [crumbs]);
  const roots = listing?.roots ?? [];
  const path = listing?.path ?? null;
  const targetPath = picked ?? path;
  const windowsPaths = path !== null ? /^[A-Za-z]:\\/.test(path) : roots.some((root) => /^[A-Za-z]:\\$/.test(root));

  return (
    <MobileSheet
      full
      focusInputOnTouch={false}
      title={t("mobile.sheet.folder.title")}
      onClose={onClose}
      footer={<>
        <button type="button" className="mobile-pill-secondary" onClick={onClose}>{t("common.cancel")}</button>
        <button
          type="button"
          className="mobile-pill-secondary is-inverse"
          disabled={targetPath === null || loading}
          onClick={() => targetPath !== null && onConfirm(targetPath, selectedCommodoreId)}
        >
          {picked !== null ? t("chrome.directoryBrowser.addTheater") : t("mobile.sheet.folder.addCurrent")}
        </button>
      </>}
    >
      {commodores && commodores.length > 0 ? (
        <div className="mobile-folder-target" role="group" aria-label={t("mobile.sheet.folder.targetCommodore")}>
          <span className="mobile-folder-target-label">{t("mobile.sheet.folder.targetCommodore")}</span>
          <div className="mobile-folder-target-chips">
            {commodores.map((commodore) => (
              <button
                key={commodore.commodoreId}
                type="button"
                data-press="r1"
                className={`mobile-conv-chip${selectedCommodoreId === commodore.commodoreId ? " is-on" : ""}`}
                aria-pressed={selectedCommodoreId === commodore.commodoreId}
                onClick={() => setSelectedCommodoreId(commodore.commodoreId)}
              >
                {commodore.label}<MachineChip server={commodore.server} />
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <p className={`mobile-folder-path${picked !== null ? " is-picked" : ""}`}>{targetPath ?? t("common.loading")}</p>
      {roots.length > 1 ? (
        <div className="mobile-folder-crumbs" role="group" aria-label={t("chrome.directoryBrowser.drives")}>
          {roots.map((root) => <button type="button" key={root} className="mobile-pill-secondary" disabled={loading} onClick={() => void load(root)}>{root.replace(/[\\/]+$/, "") || root}</button>)}
        </div>
      ) : null}
      <nav ref={crumbsRef} className="mobile-folder-crumbs is-path" aria-label={t("chrome.directoryBrowser.path")}>
        {crumbs.map((crumb, index) => (
          <button type="button" key={crumb.path} className={`mobile-folder-crumb${index === crumbs.length - 1 ? " is-current" : ""}`} disabled={index === crumbs.length - 1 || loading} onClick={() => void load(crumb.path)}>{crumb.label}</button>
        ))}
      </nav>
      <div className="mobile-folder-tools">
        <div className="mobile-folder-filter-wrap">
          <input className="mobile-field" value={query} placeholder={t("mobile.sheet.folder.filter")} aria-label={t("chrome.directoryBrowser.filterAria")} spellCheck={false} autoComplete="off" onChange={(event) => setQuery(event.target.value)} />
          {query !== "" ? (
            <button type="button" className="mobile-folder-filter-clear" aria-label={t("mobile.sheet.clear")} onClick={() => setQuery("")}>
              <MobileIcon name="x" size={16} />
            </button>
          ) : null}
        </div>
        <button type="button" className="mobile-pill-secondary" disabled={listing?.parentPath == null || loading} onClick={() => listing?.parentPath != null && void load(listing.parentPath)}>{t("chrome.directoryBrowser.up")}</button>
      </div>
      <div className="mobile-folder-tools">
        <input className="mobile-field" value={jump} placeholder={t("mobile.sheet.folder.jumpPlaceholder", { example: windowsPaths ? "D:\\projects" : "~/workspace" })} aria-label={t("chrome.directoryBrowser.jumpAria")} spellCheck={false} autoComplete="off" onChange={(event) => setJump(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && jump.trim() !== "") void load(jump.trim(), undefined, true); }} />
        <button type="button" className="mobile-pill-secondary" disabled={jump.trim() === "" || loading} onClick={() => void load(jump.trim(), undefined, true)}>{t("chrome.directoryBrowser.go")}</button>
      </div>
      {failureCode !== null ? <FailureNotice {...describeTheaterFolderFailure(failureCode, t)} /> : null}
      <div className="mobile-group is-flush" aria-busy={loading}>
        {loading ? <p className="mobile-folder-state">{t("chrome.directoryBrowser.loadingFolders")}</p> : entries.length === 0 ? (
          <p className="mobile-folder-state">{query !== "" ? t("chrome.directoryBrowser.noMatch") : t("chrome.directoryBrowser.noFolders")}</p>
        ) : entries.map((entry) => (
          <div className={`mobile-group-row mobile-folder-row${picked === entry.path ? " is-picked" : ""}`} key={entry.path}>
            {/* 고르기(라디오)와 들어가기(›)를 나눈다 — 왼쪽 행은 고르고(다시 누르면 해제), 오른쪽 ›는 그 폴더 안으로 간다. */}
            <button type="button" role="radio" aria-checked={picked === entry.path} className="mobile-folder-pick" disabled={!entry.accessible || loading} onClick={() => setPicked((current) => (current === entry.path ? null : entry.path))}>
              <span className={`mobile-radio${picked === entry.path ? " is-on" : ""}`} aria-hidden="true" />
              <span className="mobile-group-row-icon"><MobileIcon name="folder" /></span>
              <span className="mobile-group-row-copy">{entry.name}</span>
            </button>
            {entry.accessible ? (
              <button type="button" className="mobile-folder-enter" aria-label={t("mobile.sheet.folder.enter", { name: entry.name })} disabled={loading} onClick={() => void load(entry.path)}><MobileIcon name="right" size={18} /></button>
            ) : <span className="mobile-folder-locked">{t("chrome.directoryBrowser.locked")}</span>}
          </div>
        ))}
      </div>
      {listing?.truncated ? <p className="mobile-secnote">{t("chrome.directoryBrowser.truncated")}</p> : null}
      <p className="mobile-secnote">{t("chrome.directoryBrowser.trustNotice")}</p>
    </MobileSheet>
  );
}

function breadcrumbs(listing: TheaterFolderListResponse): { label: string; path: string }[] {
  const windows = listing.roots.some((root) => /^[A-Za-z]:\\$/.test(root)) || /^[A-Za-z]:\\/.test(listing.path);
  if (!windows) {
    const segments = [{ label: "/", path: "/" }];
    let accumulated = "";
    for (const part of listing.path.split("/").filter(Boolean)) { accumulated += `/${part}`; segments.push({ label: part, path: accumulated }); }
    return segments;
  }
  const match = /^([A-Za-z]:)\\?/.exec(listing.path);
  const drive = match ? `${match[1]}\\` : (listing.roots[0] ?? "C:\\");
  const segments = [{ label: drive, path: drive }];
  let accumulated = drive.replace(/\\$/, "");
  for (const part of listing.path.slice(drive.length).split("\\").filter(Boolean)) { accumulated += `\\${part}`; segments.push({ label: part, path: accumulated }); }
  return segments;
}
