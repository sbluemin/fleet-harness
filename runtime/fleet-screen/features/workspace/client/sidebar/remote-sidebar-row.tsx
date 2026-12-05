import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PopupPortal } from "@fleet-console/ui/popup-layer";
import { CommodoreDeleteFlow, type CommodoreDeleteAdapter } from "../../../commodore/client/commodore-delete-body.js";
import { CommodoreDeleteDialog } from "../../../commodore/client/commodore-delete-modal.js";
import { DirectoryBrowserModal } from "../../../../core/client/src/chrome/components/directory-browser-modal.js";
import type { TheaterFolderListResponse } from "../../../../core/client/src/integration/api.js";
import { ConfirmDialog } from "@fleet-console/ui/react";
import { useT, useConsoleLocale } from "../../../../core/client/src/i18n/index.js";
import { TaskforceCreateDialog } from "../../../commodore/client/taskforce/taskforce.js";
import { taskforceT } from "../../../commodore/client/taskforce/i18n.js";
import { ObjectiveScheduleMenu } from "./group-context-menu.js";
import type { SidebarRemoteCommodore, SidebarRemoteObjective, SidebarRemotePage } from "@fleet-console/protocol/features/workspace/shared/sidebar-remote";
import type { UnifiedSidebarRow } from "@fleet-console/protocol/desktop/console-section";
import { sidebarJson } from "../../../remote-access/client/sidebar-transport.js";
import { objectiveSidebarRow } from "../../../objectives/client/clusters.js";
import { indexClusters } from "../objective-clusters.js";
import { sortCommanderRows } from "../commander-tab/commander-sort.js";
import { isActiveSidebarRow } from "../commander-tab/commander-rows.js";
import { CommanderSidebarRows } from "../commander-tab/commander-list.js";
import { MongleAvatar } from "../components/mongle-avatar.js";
import { fallbackMongleBase, objectiveRecordAvatarKey, commodoreAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { SideBarClusterRow, type SideBarRowItem } from "./side-bar-cluster-row.js";
import { TheaterSectionHeader } from "./theater-section-header.js";
import type { UnifiedStandingFrame } from "./unified-sidebar-sections.js";
import { SectionMenu, MenuItem } from "./commodore-sidebar-sections.js";
import { requestSideBarObjectiveAction } from "./interaction.js";
import { useRemoteSidebar, refreshRemoteSidebar } from "./remote-sidebar-store.js";

type Menu = { readonly kind: "owner"; readonly anchor: DOMRect; readonly opener: HTMLElement | null; readonly focus: boolean }
  | { readonly kind: "objective"; readonly item: SideBarRowItem; readonly source: SidebarRemoteObjective; readonly anchor: DOMRect; readonly opener: HTMLElement | null; readonly focus: boolean };

/** 다른 Console을 지역 상점에 넣지 않는다. 표시·입력 문법만 공유하고 명령은 대상 id와 함께 반환한다. */
export function RemoteSidebarRow({ row, console, summary, directory, compact, frame, onOpen, placement }: {
  readonly row: UnifiedSidebarRow; readonly console: string; readonly summary: SidebarRemoteCommodore; readonly directory: SidebarRemotePage;
  readonly compact: boolean; readonly frame: UnifiedStandingFrame; readonly onOpen: (commander: string | null, element: HTMLElement) => void;
  readonly placement: (onClose: () => void) => ReactNode;
}) {
  const t = useT();
  const language = useConsoleLocale();
  const tf = taskforceT(language);
  const [editing, setEditing] = useState(false);
  const [menuSnapshot, setMenu] = useState<Menu | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"delete" | "taskforce" | "deleteTaskforce" | "folder" | null>(null);
  const [archive, setArchive] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pendingOpen = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelOpen = () => { if (pendingOpen.current !== null) clearTimeout(pendingOpen.current); pendingOpen.current = null; };
  useEffect(() => cancelOpen, []);
  // 다른 문서로 전환하기 전에 제목의 두 번째 클릭을 기다린다. 더블클릭 이름 편집이 전환에 먹히지 않게 한다.
  const openFromClick = (id: string | null, element: HTMLElement) => {
    cancelOpen();
    pendingOpen.current = setTimeout(() => { pendingOpen.current = null; if (element.isConnected) onOpen(id, element); }, 500);
  };
  const { page, error: readError } = useRemoteSidebar(!compact && !summary.taskforce ? console : null, row.commodoreId);
  const menu = menuSnapshot?.kind === "objective" ? { ...menuSnapshot, source: page?.objectives.find((entry) => entry.objective.id === menuSnapshot.source.objective.id) ?? menuSnapshot.source } : menuSnapshot;
  const writable = directory.writable && (page?.writable ?? true);
  const close = () => { setMenu(null); if (document.hasFocus()) menu?.opener?.focus({ preventScroll: true }); };
  const mutate = async (operation: Parameters<typeof sidebarJson>[1], body: unknown, query?: Readonly<Record<string, string>>) => {
    if (!writable || busy) throw new Error(!writable ? "sidebar_read_only" : "sidebar_busy");
    setBusy(true); setError(null);
    try { const result = await sidebarJson<unknown>(console, operation, body, query); refreshRemoteSidebar(console); refreshRemoteSidebar(console, row.commodoreId); return result; }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); throw error; }
    finally { setBusy(false); }
  };
  const patch = (id: string, value: unknown) => { void mutate("patch", { objectiveId: id, patch: value }).catch(() => undefined); };
  const items = useMemo(() => {
    if (!page) return [];
    const sources = new Map(page.objectives.map((source) => [source.objective.id, source]));
    const clusters = page.objectives.flatMap((source, index) => {
      const objective = source.objective;
      const row = objectiveSidebarRow(objective, index, [], objective.hasSession === true, false, objective.origin?.title,
        { active: page.autonomous, enabled: true, stalled: [] }, false, page.at, summary.name);
      if (!row) return [];
      // rowOf의 지역 동작은 절대로 실행하지 않는다. 모든 쓰기·review·열기를 대상 Console로 바꾼다.
      const adapted = { ...row, ...(writable ? { rename: (title: string) => { cancelOpen(); patch(objective.id, { title }); } } : { rename: undefined }),
        archive: writable ? () => setArchive(objective.id) : undefined, review: undefined };
      return [{ id: `${console}:${objective.id}`, theaterId: objective.theaterId, commodoreId: objective.commodoreId,
        title: objective.title, root: objective.id, members: objective.members.map((member) => ({ objectiveId: member.id, label: member.role, name: member.role, after: [], progress: "open" as const })), row: adapted }];
    });
    return sortCommanderRows(indexClusters(clusters).rows.map((layout): SideBarRowItem => ({ layout, row: layout.cluster.row!, anchor: null, fold: [] })))
      .flatMap((item) => { const source = sources.get(item.layout.cluster.root!); return source ? [{ item, source }] : []; });
  // patch의 대상은 props의 Console로 고정되고, 갱신 스냅샷마다 다시 만든다.
  }, [page, summary.name, console, writable]); // eslint-disable-line react-hooks/exhaustive-deps
  const face = (source: SidebarRemoteObjective, state: SidebarRemoteCommodore["state"]) => {
    const root = source.faces[source.objective.id];
    const working = source.objective.members.filter((member) => ["running", "awaiting", "unseen"].includes(source.faces[member.id]?.state ?? "")).slice(0, 3);
    const full = working.length > 0 ? 26 : 30;
    const avatar = <MongleAvatar role="commander" base={root?.look?.base ?? fallbackMongleBase(objectiveRecordAvatarKey(source.objective.id))}
      tone={root?.look?.tone} state={state} activity={root?.activity} size={full} label={source.objective.title} decorative />;
    return working.length ? <span className="side-bar-cluster-avatars" style={{ width: 30, height: 30 }}>{avatar}<span className="side-bar-cluster-avatars-minis" aria-hidden="true">
      {working.map((member) => { const shown = source.faces[member.id]!; return <span key={member.id} className="side-bar-cluster-avatars-mini">
        <MongleAvatar role="member" base={shown.look?.base ?? fallbackMongleBase(objectiveRecordAvatarKey(member.id))} tone={shown.look?.tone} state={shown.state} activity={shown.activity} size={14} label="" decorative />
      </span>; })}</span></span> : avatar;
  };
  const render = ({ item, source }: (typeof items)[number]) => {
    const id = source.objective.id;
    const glyph = item.row.glyph;
    const state = glyph === "fresh" || glyph === "review" ? glyph : source.faces[id]?.state ?? (glyph === "done" ? "done" : "idle");
    const shownState = state === "decision" ? "awaiting" : state === "error" ? "idle" : state;
    const activities = [id, ...source.objective.members.map((member) => member.id)].map((entryId) => source.faces[entryId]?.activity ?? null);
    const rowActivity = activities.find((activity) => activity !== null && activity !== "background") ?? activities.find((activity) => activity !== null) ?? null;
    return <SideBarClusterRow key={id} item={item} selected={false}
      presentation={{ state: shownState, avatar: face(source, state), activity: rowActivity, toolUse: source.tool }}
      onRenameBegin={cancelOpen} onFocus={(_id, element) => { if (element) openFromClick(id, element); }}
      onContextMenu={(item, anchor, opener, focus = false) => { cancelOpen(); setMenu({ kind: "objective", source, item, anchor, opener, focus }); }} />;
  };
  const active = items.filter(({ item }) => isActiveSidebarRow(item.row));
  const entryByItem = new Map(active.map((entry) => [entry.item, entry]));
  const rows = active.map(({ item }) => item);
  const header = useRef<HTMLDivElement | null>(null);
  const taskforceAvatar = summary.taskforce ? <span className="side-bar-theater-anchor is-avatar" aria-hidden="true"><span className="taskforce-stack" data-count={Math.min(4, summary.taskforce.members.length)}>
    {summary.taskforce.members.slice(0, 4).map((id) => { const member = directory.commodores.find((row) => row.id === id); return <MongleAvatar key={id} role="commodore" base={member?.look?.base ?? fallbackMongleBase(commodoreAvatarKey(id))} tone={member?.look?.tone} state="idle" size={18} label="" decorative hideBadge />; })}
  </span></span> : undefined;
  const activate = () => {
    if (header.current) openFromClick(null, header.current);
  };
  return <>
    <div ref={header} onKeyDownCapture={cancelOpen}>
      <TheaterSectionHeader theater={{ id: `${console}:${row.commodoreId}`, label: summary.name, createdAt: "", lastOpenedAt: "", activeAdmiralCount: 0, commodore: { id: row.commodoreId, alias: summary.name } }}
        accessory={frame.accessory} avatarOverride={taskforceAvatar} active={false} selectedOverride={false} lastResponse={summary.preview || undefined}
        presentation={{ live: summary.live, browsing: summary.browsing,
          mark: summary.taskforce ? null : <button type="button" className={`objectives-commodore-mark${summary.state === "error" ? " is-warn" : ""}`} onClick={activate} title={summary.name} aria-label={summary.name}>
            <MongleAvatar base={summary.look?.base ?? fallbackMongleBase(commodoreAvatarKey(row.commodoreId))} tone={summary.look?.tone} role="commodore" state={summary.state}
              activity={summary.activity} className="objectives-commodore-mark-glyph" size={18} label={summary.name} decorative figure />
            {summary.decisions ? <span className="objectives-commodore-mark-badge">{summary.decisions}</span> : null}
          </button> }}
        clampAlias={(value) => [...value].slice(0, 40).join("")} editingAlias={editing}
        onStartAliasEdit={() => { cancelOpen(); if (writable && !summary.taskforce) setEditing(true); }} onFinishAliasEdit={(_id, alias) => { setEditing(false); if (alias !== undefined) void mutate("alias", { commodoreId: row.commodoreId, alias }).catch(() => undefined); }}
        showStatusLiveTick={summary.state === "awaiting" || summary.state === "decision"}
        dragging={frame.dragging} dropTarget={frame.dropTarget} dragOffsetY={frame.dragOffsetY} onOpenInbox={activate}
        onContextMenu={(anchor, opener, atCursor, focus = false) => { cancelOpen(); frame.onMenu(anchor, opener, atCursor, focus); setMenu({ kind: "owner", anchor, opener, focus }); }}
        menuTarget={menu?.kind === "owner"} onPointerDragStart={frame.onPointerDragStart} />
    </div>
    {!compact && !summary.taskforce ? <div className="side-bar-commander-list" data-keep-objective-active="" onKeyDownCapture={cancelOpen}><div className="commander-tab">
      {readError ? <p role="alert">{readError}</p> : null}
      <CommanderSidebarRows rows={rows} renderItems={(list) => list.map((item) => render(entryByItem.get(item)!))} />
    </div></div> : null}
    {error ? <p role="alert">{error}</p> : null}
    {menu ? <SectionMenu anchor={menu.anchor} focusFirst={menu.focus} opener={menu.opener} label={summary.name} onClose={close}>
      {menu.kind === "owner" ? <>
        {placement(close)}
        {writable ? summary.taskforce ? <MenuItem icon={null} danger onClick={() => { close(); setDialog("deleteTaskforce"); }}>{tf("taskforce.delete")}</MenuItem> : <>
          <MenuItem icon={null} onClick={() => { close(); setEditing(true); }}>{t("sidebar.commodore.rename")}</MenuItem>
          {directory.taskforceEnabled ? <MenuItem icon={null} onClick={() => { close(); setDialog("taskforce"); }}>{tf("taskforce.fromCommodore")}</MenuItem> : null}
          <MenuItem icon={null} onClick={() => { close(); setDialog("folder"); }}>{t("sidebar.commodore.addTheater")}</MenuItem>
          <MenuItem icon={null} danger onClick={() => { close(); setDialog("delete"); }}>{t("sidebar.commodore.delete")}</MenuItem>
        </> : null}
      </> : <>
        <MenuItem icon={null} onClick={() => { const id = menu.source.objective.id; const element = menu.opener; close(); if (element) onOpen(id, element); }}>{t("sidebar.groupMenu.open")}</MenuItem>
        {writable ? <>
          <MenuItem icon={null} onClick={() => { const id = menu.item.layout.cluster.id; close(); requestSideBarObjectiveAction(id, "rename"); }}>{t("sidebar.groupMenu.rename")}</MenuItem>
          {!menu.source.objective.done ? <ObjectiveScheduleMenu objective={menu.source.objective} language={language === "ko" ? "ko" : "en"}
            locked={busy || menu.source.ownWorking}
            patch={(value) => patch(menu.source.objective.id, value)} onClose={close} /> : null}
          <MenuItem icon={null} danger onClick={() => { setArchive(menu.source.objective.id); close(); }}>{t("sidebar.groupMenu.archive")}</MenuItem>
        </> : null}
      </>}
    </SectionMenu> : null}
    {dialog === "deleteTaskforce" && summary.taskforce ? <ConfirmDialog question={tf("taskforce.deleteQuestion", { name: summary.name })} cancelLabel={tf("taskforce.cancel")} confirmLabel={tf("taskforce.deleteConfirm")} danger busy={busy} error={error}
      onCancel={() => setDialog(null)} onConfirm={() => { void mutate("taskforceDelete", { taskforceId: summary.taskforce!.id }).then(() => setDialog(null)).catch(() => undefined); }} /> : null}
    {dialog === "delete" ? <RemoteDeleteCommodore console={console} summary={summary} language={language === "ko" ? "ko" : "en"} onClose={() => setDialog(null)} /> : null}
    <DirectoryBrowserModal open={dialog === "folder"} onCancel={() => setDialog(null)}
      listFolders={(path, signal) => sidebarJson<TheaterFolderListResponse>(console, "folders", { path }, undefined, signal)}
      onConfirm={(path) => { setDialog(null); void sidebarJson<{ folderGrantId: string }>(console, "folderGrant", { path })
        .then(({ folderGrantId }) => mutate("addTheater", { commodoreId: row.commodoreId, folderGrantId, claudeTrustConsent: true })).catch((error: unknown) => setError(String(error))); }} />
    {dialog === "taskforce" ? <TaskforceCreateDialog preselected={row.commodoreId} onClose={() => setDialog(null)} adapter={{
      candidates: directory.commodores.filter((member) => !member.taskforce).map((member) => ({ id: member.id, name: member.name,
        avatar: <MongleAvatar role="commodore" base={member.look?.base ?? fallbackMongleBase(commodoreAvatarKey(member.id))} tone={member.look?.tone} state="idle" size={28} label="" decorative /> })),
      create: (input) => mutate("taskforceCreate", input),
    }} /> : null}
    {archive ? <ConfirmDialog question={t("sidebar.groupMenu.archive")} cancelLabel={t("common.cancel")} confirmLabel={t("sidebar.groupMenu.archive")} danger busy={busy} error={error}
      onCancel={() => setArchive(null)} onConfirm={() => { void mutate("archive", { objectiveId: archive, restorable: true }).then(() => setArchive(null)).catch(() => undefined); }} /> : null}
  </>;
}

function RemoteDeleteCommodore({ console, summary, language, onClose }: {
  readonly console: string; readonly summary: SidebarRemoteCommodore; readonly language: "en" | "ko"; readonly onClose: () => void;
}) {
  const adapter = useMemo<CommodoreDeleteAdapter>(() => ({
    preview: (input, signal) => sidebarJson(console, "deletePreview", input, undefined, signal),
    remove: (input) => sidebarJson(console, "deleteCommodore", input),
    avatar: <MongleAvatar role="commodore" base={summary.look?.base ?? fallbackMongleBase(commodoreAvatarKey(summary.id))} tone={summary.look?.tone} state="idle" size={40} label={summary.name} decorative />,
  }), [console, summary.id, summary.name, summary.look?.base, summary.look?.tone]);
  return (
    <PopupPortal open mode="modal" blocking>
      <CommodoreDeleteFlow commodoreId={summary.id} language={language} adapter={adapter} onClose={onClose}
        onComplete={() => { refreshRemoteSidebar(console); onClose(); }} renderFrame={(frame) => <CommodoreDeleteDialog frame={frame} />} />
    </PopupPortal>
  );
}
