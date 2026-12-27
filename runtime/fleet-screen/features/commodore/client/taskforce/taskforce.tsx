import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { PopupPortal, usePopupDismiss, usePopupFocus, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import { ChevronGlyph, ConfirmDialog, PlusGlyph, useChromeHeightProperty } from "@fleet-console/ui/react";
import type { ContextRailExtraItem } from "../../../workspace/shared/context-rail.js";
import type { ConversationSurfaceDescriptor } from "../../../workspace/shared/conversation-surfaces.js";
import type { ConversationParticipant, ConversationReportObjectiveState, ConversationSpeaker } from "../../../execution/shared/conversation/types.js";
import type { AgentConversationEntry, AgentConversationProps } from "../../../execution/shared/chat-renderer.js";
import { MAX_TASKFORCE_MEMBERS, MAX_TASKFORCE_NAME, MAX_TASKFORCE_TOPIC, MAX_TASKFORCE_TEXT, MAX_TASKFORCE_IMAGES, MAX_TASKFORCE_IMAGE_BYTES, TASKFORCE_ROUTE_NAMES, type TaskforceAction, type TaskforceCreateInput, type TaskforceLedgerEntry, type TaskforcePluginReference } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { removeReportObjective, reportObjectiveStateForAction, upsertReportObjective } from "@fleet-console/protocol/features/commodore/shared/report-objectives";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { mongleBase } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { useAvatarBook, resolveMongleLook } from "../../../workspace/client/avatar-events.js";
import { useConversationSurface } from "../../../workspace/client/conversation/conversation-surface-store.js";
import { CaptionTipHost } from "../../../workspace/client/components/caption-actions.js";
import { GroupContextMenu } from "../../../workspace/client/sidebar/group-context-menu.js";
import { CommodoreSectionMoveMenu, useCommodoreSidebarSections } from "../../../workspace/client/sidebar/commodore-sidebar-sections.js";
import { TrashIcon } from "../../../workspace/client/sidebar/sidebar-menu-icons.js";
import { useContextMenuKeyboard } from "../../../workspace/client/sidebar/context-menu-keyboard.js";
import { useConsoleLocale, useT } from "../../../../core/client/src/i18n/index.js";
import { CommodoreAvatar } from "../commodore-avatar.js";
import { actionWord, archivedTargetState, objectiveTarget, type CommodoreObjectiveIndex } from "../commodore-chat.js";
import { finishedObjectives, finishedObjectivesLoaded, loadFinishedObjectives, openCommanderOnPhone, openOwnedObjectiveOnPhone, readTheater, subscribeFinishedObjectivesStore, subscribeObjective, useArchivedObjectiveTitles } from "../board.js";
import { getT as getCommodoreT } from "../i18n/index.js";
import { commodoreSectionLabel, readCommodoreList, subscribeCommodoreList, useCommodoreList } from "../commodore-list.js";
import { openCommodoreConversation } from "../commodore-conversation-nav.js";
import { CommodoreChatWidthButton, useCommodoreChatWidth } from "../commodore-chat-width.js";
import { attachToCommodoreComposer, CommodoreComposer, disposeCommodoreDraft, subscribeCommodoreDraftsDisposed } from "../commodore-inbox-section.js";
import { commodoreFileTarget, commodoreConversationRenderer, openCommodoreMobile, type CommodoreOutgoingReference } from "../commodore-state.js";
import { getConversationSurface, setTaskforceOrigin } from "../../../workspace/client/conversation/conversation-surface-store.js";
import { getSideBarState } from "../../../workspace/client/sidebar/objective-records-side-bar-store.js";
import { openObjectiveDetail } from "../../../objectives/client/unified-detail-nav.js";
import { openReferencedObjective } from "../commodore-reference-input.js";
import { MAX_COMMODORE_MESSAGE_IMAGE_BYTES } from "@fleet-console/protocol/features/commodore/shared/contracts/attachment-budget";
import type { CommodoreChatWidth } from "@fleet-console/protocol/features/commodore/shared/chat-width";
import { CONVERSATION_REFERENCE_MARK, MAX_COMPOSER_CONTEXT_REFERENCES } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { ComposerPluginIcon, InlineRefToken, pluginRefTone } from "../../../execution/client/composer-primitives/inline-ref-icons.js";
import { MentionChip } from "../../../execution/client/composer-primitives/mention-chip.js";
import { useComposerPluginIconUrl } from "../installed-composer-plugins.js";
import { MobileIcon } from "../../../../core/client/src/chrome/mobile/mobile-icons.js";
import { openMobileDrawer } from "../../../../core/client/src/chrome/mobile/mobile-shortcut-sheet.js";
import { getMobileDestination, setMobileDestination, setMobileReturnDestination, useMobileDestination, useMobileSplitWidth } from "../../../../core/client/src/chrome/mobile/mobile-store.js";
import { MobileSheet } from "../../../../core/client/src/chrome/mobile/mobile-sheet.js";
import { isMobileReducedMotion, MOBILE_MOTION_MS } from "../../../../core/client/src/chrome/mobile/mobile-motion.js";
import { pushBackLayer } from "../../../../core/client/src/chrome/mobile/mobile-back.js";
import { pushOverlayHistory, releaseOverlayHistory } from "../../../../core/client/src/chrome/mobile/mobile-overlay-history.js";
import { useViewMode } from "../../../../core/client/src/integration/view-mode-store.js";
import { MobileContextRail } from "../../../workspace/client/conversation/context-rail/mobile.js";
import { getConsoleRouteBase } from "../../../../core/client/src/integration/console-location.js";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import { getServerScrollMemory } from "../../../../core/client/src/runtime/scroll-memory.js";
import { createServerBucket, getActiveServer } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { registerConnectionSwitchReset } from "../../../../core/client/src/runtime/store-classification.js";
import {
  analyzeTaskforceSupersedes,
  computeReadCommodoreCountAtSeq,
  computeTaskforceMemberStatuses,
  computeTaskforceUnreadCount,
  extractTaskforceExcerpt,
  isCountableTaskforceReply,
  replySourceSeq,
  type TaskforceMemberStatus,
  type TaskforceMemberStatusKind,
} from "./display-model.js";
import { memberCaption } from "./pasted-member.js";
import { taskforceT } from "./i18n.js";
import { MemberPicker, type MemberPickerCandidate, type MemberPickerGroup } from "./member-picker.js";
import { TaskforceChainLimitRow, TaskforcePause } from "./chain-limit.js";
import { SupersedeGlyph, TaskforceComposerTray, type TaskforceTrayContent } from "./composer-tray.js";
import { loadTaskforce, markTaskforceRead, mutateTaskforce, resumeTaskforce, TASKFORCE_ALREADY_RESUMED, readTaskforce, readTaskforceCursor, readTaskforces, subscribeTaskforceRemoved, subscribeTaskforces, useTaskforce, useTaskforceCursor, useTaskforces, wasTaskforceRemoved } from "./state.js";
import { closeTaskforceSurface, connectTaskforceConversation, openTaskforce, openTaskforceRequest, TASKFORCE_SURFACE_ID } from "./nav.js";
import { taskforceAccent } from "./taskforce-accent.js";
import { TaskforceStack } from "./taskforce-stack.js";
import { TaskforceActivityPanel } from "./taskforce-activity-panel.js";
import { isTaskforceActivityPanelDockedOpen, subscribeTaskforceActivityPanel } from "./taskforce-activity-panel-store.js";
import { useCommodoreSpeakerSection } from "../sidebar-sections.js";
import "./taskforce.css";

const SURFACE = TASKFORCE_SURFACE_ID;
export { connectTaskforceConversation, openTaskforce, openTaskforceRequest, TASKFORCE_SURFACE_ID, TaskforceStack };
export interface TaskforceRoundtablePort {
  readonly isEnabled: () => boolean;
  readonly subscribeEnabled: (listener: () => void) => () => void;
  readonly openTaskforce: (taskforceId: string) => void;
}
let worldRoundtable: TaskforceRoundtablePort | undefined;
export type TaskforceCreateAppearance = "default" | "world-light";

export interface TaskforceCreateRequestOptions {
  readonly preselected?: string | undefined;
  readonly preselectedMembers?: readonly string[] | undefined;
  readonly initialName?: string | undefined;
  readonly initialTopic?: string | undefined;
  readonly memberGroups?: readonly MemberPickerGroup[] | undefined;
  readonly memberGroupsLabel?: string | undefined;
  readonly onCreated?: ((id: string) => void) | undefined;
  readonly appearance?: TaskforceCreateAppearance | undefined;
}

let createRequest: TaskforceCreateRequestOptions | null = null;
/** 삭제 확인 — 우클릭 메뉴는 항목을 누르면 먼저 닫히므로 확인 대화상자는 메뉴 밖 호스트가 띄운다. */
let deleteRequest: string | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function connectTaskforceRoundtable(port: TaskforceRoundtablePort | undefined): () => void {
  worldRoundtable = port;
  emit();
  return () => {
    if (worldRoundtable === port) {
      worldRoundtable = undefined;
      emit();
    }
  };
}
export function requestTaskforceCreate(
  preselectedOrOptions?: string | TaskforceCreateRequestOptions,
): void {
  if (typeof preselectedOrOptions === "string") {
    createRequest = { preselected: preselectedOrOptions };
  } else if (preselectedOrOptions) {
    createRequest = {
      ...(preselectedOrOptions.preselected ? { preselected: preselectedOrOptions.preselected } : {}),
      ...(preselectedOrOptions.preselectedMembers?.length
        ? { preselectedMembers: preselectedOrOptions.preselectedMembers }
        : {}),
      ...(preselectedOrOptions.initialName ? { initialName: preselectedOrOptions.initialName } : {}),
      ...(preselectedOrOptions.initialTopic ? { initialTopic: preselectedOrOptions.initialTopic } : {}),
      ...(preselectedOrOptions.memberGroups?.length ? { memberGroups: preselectedOrOptions.memberGroups } : {}),
      ...(preselectedOrOptions.memberGroupsLabel ? { memberGroupsLabel: preselectedOrOptions.memberGroupsLabel } : {}),
      ...(preselectedOrOptions.onCreated ? { onCreated: preselectedOrOptions.onCreated } : {}),
      ...(preselectedOrOptions.appearance ? { appearance: preselectedOrOptions.appearance } : {}),
    };
  } else {
    createRequest = {};
  }
  emit();
}
export function requestTaskforceDelete(id: string): void { deleteRequest = id; emit(); }

/**
 * 공용 컴포저(사령관 입력창)의 TF 첨부 포트 — 사령관 채팅과 같은 붙여넣기·드롭·첨부 버튼 길로 들어와 post 때 base64로 실린다.
 * 저장 위치·크기 제한은 사령관 채팅의 기존 규칙을 재사용한다: 한 번에 15장, 장당 8 MiB, png/jpeg/gif/webp.
 */
const TF_ALLOWED_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
interface TaskforceImagePayload {
  readonly taskforceId: string;
  readonly name: string;
  readonly mime: string;
  readonly dataBase64: string;
}
const TASKFORCE_IMAGE_PAYLOADS_RETAIN_KEY = "commodore:taskforce-image-payloads";
const taskforceImageBuckets = createServerBucket<Map<string, TaskforceImagePayload>>({
  key: TASKFORCE_IMAGE_PAYLOADS_RETAIN_KEY,
  create: () => new Map(),
  dispose: (map) => { map.clear(); },
});
function clearTaskforceImagePayloads(taskforceId: string, server?: ServerStore | null): void {
  const map = server !== undefined ? taskforceImageBuckets.peek(server) : taskforceImageBuckets.peek(getActiveServer());
  if (!map) return;
  for (const [imageId, payload] of [...map]) {
    if (payload.taskforceId === taskforceId) map.delete(imageId);
  }
}
subscribeTaskforceRemoved((taskforceId, server) => {
  clearTaskforceImagePayloads(taskforceId, server);
  disposeCommodoreDraft(taskforceId, server);
});
subscribeCommodoreDraftsDisposed((disposedIds, server) => {
  for (const id of disposedIds) clearTaskforceImagePayloads(id, server);
});
registerConnectionSwitchReset("commodore:taskforce-image-payloads-unbound", () => {
  taskforceImageBuckets.unbound.clear();
});
const fileToBase64 = (file: Blob): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => {
    const url = typeof reader.result === "string" ? reader.result : "";
    const comma = url.indexOf(",");
    if (!comma) { reject(new Error("attachment_failed")); return; }
    resolve(url.slice(comma + 1));
  };
  reader.onerror = () => reject(new Error("attachment_failed"));
  reader.readAsDataURL(file);
});
const taskforceAttachmentPort = (taskforceId: string, server: ServerStore | null) => ({
  upload: async (file: Blob) => {
    const mime = file.type;
    if (!TF_ALLOWED_MIMES.has(mime)) throw new Error("attachment_unsupported");
    if (file.size > MAX_TASKFORCE_IMAGE_BYTES) throw new Error("attachment_too_large");
    const dataBase64 = await fileToBase64(file);
    if (dataBase64.length > 16 * 1024 * 1024) throw new Error("attachment_too_large");
    const id = crypto.randomUUID();
    const name = file instanceof File && file.name.trim() ? file.name : "pasted image";
    taskforceImageBuckets.current(server ?? getActiveServer()).set(id, { taskforceId, name, mime, dataBase64 });
    return { id };
  },
  discard: async (id: string) => {
    taskforceImageBuckets.peek(server ?? getActiveServer())?.delete(id);
  },
});
const memberName = (id: string, language: string) => {
  const row = readCommodoreList().find((row) => row.commodoreId === id);
  return row ? commodoreSectionLabel(row, language === "ko" ? "사령관" : "Commodore") : language === "ko" ? "사령관" : "Commodore";
};

/**
 * TF 행의 우클릭 메뉴 — 사령관 행과 같은 자리에 서고, 삭제에 더해 사용자 섹션
 * 소속(섹션 사이 이동·새 섹션)도 같은 섹션 메뉴로 바꾼다. 행 자체는 사이드바가 그린다.
 */
export function TaskforceRowMenu({ id, anchor, focusFirst, returnFocus, onClose }: {
  readonly id: string;
  readonly anchor: DOMRect;
  readonly focusFirst?: boolean;
  readonly returnFocus?: HTMLElement | null;
  readonly onClose: () => void;
}) {
  const language = useConsoleLocale();
  const t = taskforceT(language);
  const snapshot = useTaskforce(id);
  // 원장을 아직 읽지 않은 행도 메뉴가 서도록 목록 요약의 이름을 쓴다(삭제·섹션 이동에 원장은 필요 없다).
  const summary = useTaskforces().find((row) => row.id === id);
  const name = snapshot.state?.name ?? summary?.name;
  const sections = useCommodoreSidebarSections();
  const returnFocusRef = useRef(returnFocus ?? null);
  returnFocusRef.current = returnFocus ?? null;
  useContextMenuKeyboard({ open: true, menuSelector: '.group-context-menu-card[role="menu"]', returnFocusRef, focusFirst, onEscape: onClose });
  if (!name) return null;
  return <GroupContextMenu kind="actions" anchor={anchor} label={name} items={[]} footer={<><CommodoreSectionMoveMenu rowId={id} controller={sections} onClose={onClose} /><div className="group-context-menu-divider" role="separator" /><button type="button" role="menuitem" className="group-context-menu-item group-context-menu-item--danger" onClick={() => { onClose(); requestTaskforceDelete(id); }}><span className="group-context-menu-item__glyph" aria-hidden="true"><TrashIcon /></span><span className="group-context-menu-item__name">{t("taskforce.delete")}</span></button></>} onClose={onClose} />;
}

function DeleteDialog({ id, language, onClose }: { readonly id: string; readonly language: "ko" | "en"; readonly onClose: () => void }) {
  const t = taskforceT(language);
  const snapshot = useTaskforce(id);
  const rows = useTaskforces();
  const name = snapshot.state?.name ?? rows.find((row) => row.id === id)?.name ?? "";
  const [busy, setBusy] = useState(false); const [failed, setFailed] = useState(false);
  const remove = async () => {
    if (busy) return; setBusy(true); setFailed(false);
    try { await mutateTaskforce("delete", { taskforceId: id }); onClose(); }
    catch { setFailed(true); } finally { setBusy(false); }
  };
  return <ConfirmDialog question={t("taskforce.deleteQuestion", { name })} cancelLabel={t("taskforce.cancel")} confirmLabel={t("taskforce.deleteConfirm")} danger busy={busy} error={failed ? t("taskforce.failed") : null} onCancel={() => { if (!busy) onClose(); }} onConfirm={() => void remove()} />;
}

function Dialog({ title, appearance, onClose, children }: {
  readonly title: string;
  readonly appearance?: TaskforceCreateAppearance | undefined;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose); close.current = onClose;
  const language = useConsoleLocale();
  const layerId = usePopupLayerId();
  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: ref,
    outsidePolicy: "topmost",
    onDismiss: () => close.current(),
  });
  usePopupFocus({
    open: true,
    layerId,
    containerRef: ref,
    trapTab: true,
    restoreFocus: true,
  });
  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div
        className="taskforce-scrim"
        data-appearance={appearance === "world-light" ? "world-light" : undefined}
        role="presentation"
      >
        <div ref={ref} className="taskforce-dialog" role="dialog" aria-modal="true" aria-label={title}>
          <header><h2>{title}</h2><button type="button" className="taskforce-close" onClick={onClose} aria-label={taskforceT(language)("taskforce.closeDialog")}>×</button></header>{children}
        </div>
      </div>
    </PopupPortal>
  );
}

export function TaskforceCreateDialog({ preselected, preselectedMembers, initialName, initialTopic, memberGroups, memberGroupsLabel, onCreated, appearance, onClose, adapter }: TaskforceCreateRequestOptions & {
  readonly onClose: () => void;
  readonly adapter?: {
    readonly candidates: readonly MemberPickerCandidate[];
    readonly create: (input: TaskforceCreateInput) => Promise<unknown>;
  };
}) {
  const language = useConsoleLocale(); const t = taskforceT(language);
  const localCommodores = useCommodoreList();
  const commodores: readonly MemberPickerCandidate[] = adapter?.candidates ?? localCommodores.map((row) => ({ id: row.commodoreId, name: memberName(row.commodoreId, language) }));
  const person = (id: string) => commodores.find((row) => row.id === id);
  const avatar = (id: string) => person(id)?.avatar ?? <CommodoreAvatar commodoreId={id} state="idle" size={28} label="" decorative />;
  const resolvedInitialTopic = (initialTopic ?? "").slice(0, MAX_TASKFORCE_TOPIC);
  const resolvedInitialName = (
    initialName ?? (resolvedInitialTopic ? resolvedInitialTopic.trim().split("\n")[0] ?? "" : "")
  ).slice(0, MAX_TASKFORCE_NAME);
  const [topic, setTopic] = useState(resolvedInitialTopic); const [name, setName] = useState(resolvedInitialName); const [editedName, setEditedName] = useState(Boolean(initialName));
  const [members, setMembers] = useState<readonly string[]>(() => {
    const seeded = preselectedMembers?.length
      ? preselectedMembers
      : preselected
        ? [preselected]
        : [];
    return [...new Set(seeded)].slice(0, MAX_TASKFORCE_MEMBERS);
  });
  const [askNow, setAskNow] = useState(false);
  const [question, setQuestion] = useState("");
  // null만 전원이다. 마지막 지목 대상이 빠져도 전원에게 보내지 않는다.
  const [recipients, setRecipients] = useState<readonly string[] | null>(null);
  const [picking, setPicking] = useState(false);
  const addRef = useRef<HTMLButtonElement | null>(null);
  const [busy, setBusy] = useState(false); const [failed, setFailed] = useState(false);
  const currentMembers = members.filter((id) => commodores.some((row) => row.id === id));
  const candidates = commodores.filter((row) => !currentMembers.includes(row.id));
  const selected = currentMembers.filter((id) => recipients?.includes(id));
  const count = recipients === null ? currentMembers.length : selected.length;
  const removeMember = (id: string) => {
    setMembers(currentMembers.filter((member) => member !== id));
    if (recipients !== null) setRecipients(selected.filter((member) => member !== id));
  };
  const reason = !topic.trim() ? t("taskforce.topicRequired")
    : !name.trim() ? t("taskforce.nameRequired")
    : currentMembers.length < 2 ? t("taskforce.minimum")
    : askNow && !question.trim() ? t("taskforce.questionRequired")
    : askNow && !count ? t("taskforce.recipientRequired")
    : null;
  const action = !askNow ? t("taskforce.create")
    : !count ? t("taskforce.askNow")
    : count === 1 ? t("taskforce.askOne") : t("taskforce.askMany", { n: count });
  const submit = async () => {
    if (busy || reason !== null) return;
    setBusy(true); setFailed(false);
    try {
      const input: TaskforceCreateInput = { topic: topic.trim(), name: name.trim(), members: currentMembers };
      if (askNow) input.initialQuestion = { text: question.trim(), mentions: selected };
      if (adapter) { await adapter.create(input); onClose(); }
      else {
        const state = await mutateTaskforce("create", input, undefined, askNow ? crypto.randomUUID() : undefined);
        if (state) { onClose(); if (onCreated) onCreated(state.id); else openTaskforce(state.id); }
      }
    } catch { setFailed(true); } finally { setBusy(false); }
  };
  return <Dialog title={t("taskforce.createTitle")} appearance={appearance} onClose={() => { if (!busy) onClose(); }}><form onSubmit={(event) => { event.preventDefault(); void submit(); }}>
    <div className="taskforce-dialog-body">
      <label>{t("taskforce.topic")}<textarea required maxLength={MAX_TASKFORCE_TOPIC} rows={3} value={topic} placeholder={t("taskforce.topicPlaceholder")} onChange={(event) => { const value = event.target.value; setTopic(value); if (!editedName) setName(value.trim().split("\n")[0]!.slice(0, MAX_TASKFORCE_NAME)); }} /></label>
      <fieldset><legend>{t("taskforce.members")}</legend>
        {currentMembers.length ? <div className="taskforce-picked">{currentMembers.map((id) => <div className="taskforce-member" key={id}><span className="taskforce-member-picked">{avatar(id)}<strong>{person(id)?.name}</strong></span><button type="button" className="taskforce-text-button taskforce-member-remove" disabled={busy} onClick={() => removeMember(id)}>{t("taskforce.remove")}</button></div>)}</div> : null}
        <button ref={addRef} type="button" className="commodore-theaters-add" disabled={busy || currentMembers.length >= MAX_TASKFORCE_MEMBERS} aria-expanded={picking} onClick={() => setPicking(!picking)}><span className="objectives-row-ic objectives-plus" aria-hidden="true"><PlusGlyph /></span><span>{t("taskforce.add")}</span></button>
        {picking ? (
          <MemberPicker
            anchor={addRef.current}
            candidates={candidates}
            searchPlaceholder={t("taskforce.searchCommodores")}
            emptyText={t("taskforce.noMatchingCommodores")}
            listLabel={t("taskforce.members")}
            appearance={appearance}
            groups={memberGroups}
            groupsLabel={memberGroupsLabel}
            onPick={(id) => { if (currentMembers.length < MAX_TASKFORCE_MEMBERS) setMembers([...currentMembers, id]); }}
            onPickGroup={memberGroups?.length ? (ids) => {
              const existing = new Set(currentMembers);
              const next = [...currentMembers];
              for (const id of ids) {
                if (next.length >= MAX_TASKFORCE_MEMBERS) break;
                if (!existing.has(id) && commodores.some((row) => row.id === id)) {
                  existing.add(id);
                  next.push(id);
                }
              }
              if (next.length !== currentMembers.length) setMembers(next);
            } : undefined}
            onClose={() => setPicking(false)}
          />
        ) : null}
      </fieldset>
      <label>{t("taskforce.name")}<input required maxLength={MAX_TASKFORCE_NAME} value={name} placeholder={t("taskforce.namePlaceholder")} onChange={(event) => { setEditedName(true); setName(event.target.value); }} /></label>
      <div className="taskforce-create-mode" role="group" aria-label={t("taskforce.createMode")}>
        <button type="button" disabled={busy} aria-pressed={!askNow} onClick={() => setAskNow(false)}>{t("taskforce.create")}</button>
        <button type="button" disabled={busy} aria-pressed={askNow} onClick={() => setAskNow(true)}>{t("taskforce.askNow")}</button>
      </div>
      {askNow ? <>
        <label>{t("taskforce.firstQuestion")}<textarea required maxLength={MAX_TASKFORCE_TEXT} rows={3} value={question} onChange={(event) => setQuestion(event.target.value)} /></label>
        <fieldset disabled={busy}>
          <legend>{t("taskforce.respondents")}</legend>
          <div className="taskforce-create-recipients">
            <button type="button" aria-pressed={recipients === null} onClick={() => setRecipients(null)}>{t("taskforce.everyone")}</button>
            {currentMembers.map((id) => {
              const active = selected.includes(id);
              return <button key={id} type="button" aria-pressed={active} onClick={() => setRecipients(active ? selected.filter((member) => member !== id) : [...selected, id])}>
                {person(id)?.name}
              </button>;
            })}
          </div>
        </fieldset>
      </> : <small className="taskforce-create-hint">{t("taskforce.createHint")}</small>}
      {failed ? <p className="taskforce-error" role="alert">{t("taskforce.failed")}</p> : null}
    </div><footer className="taskforce-create-foot"><span className="taskforce-create-half"><button type="button" className="fc-confirm__button fc-confirm__button--cancel" onClick={onClose} disabled={busy}>{t("taskforce.cancel")}</button></span><span className="taskforce-create-tip" tabIndex={reason ? 0 : undefined} aria-describedby={reason ? "taskforce-create-reason" : undefined}><button type="submit" className="fc-confirm__button fc-confirm__button--action" disabled={busy || reason !== null}>{action}</button>{reason ? <span id="taskforce-create-reason" role="tooltip">{reason}</span> : null}</span></footer>
  </form></Dialog>;
}

export function TaskforceHost() {
  const request = useSyncExternalStore(subscribe, () => createRequest);
  const deleting = useSyncExternalStore(subscribe, () => deleteRequest);
  const destination = useMobileDestination();
  const mobile = destination.kind === "taskforce" ? destination.id : null;
  const viewMode = useViewMode().effective;
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const rows = useTaskforces();
  const selection = useConversationSurface();
  const releaseMobileTaskforce = useCallback(() => {
    if (getMobileDestination().kind === "taskforce") setMobileDestination({ kind: "home" });
  }, []);
  useEffect(() => {
    if (!mobile || viewMode !== "desktop") return;
    openTaskforce(mobile);
    releaseMobileTaskforce();
  }, [mobile, viewMode, releaseMobileTaskforce]);
  useEffect(() => {
    if (selection?.surfaceId === SURFACE && wasTaskforceRemoved(idOf(selection.params))) closeTaskforceSurface();
    if (mobile && wasTaskforceRemoved(mobile)) releaseMobileTaskforce();
  }, [rows, selection, mobile, releaseMobileTaskforce]);
  return <>{request ? <TaskforceCreateDialog {...request} onClose={() => { createRequest = null; emit(); }} /> : null}{deleting ? <DeleteDialog key={deleting} id={deleting} language={language} onClose={() => { deleteRequest = null; emit(); }} /> : null}{mobile && viewMode === "mobile" ? <TaskforceMobileScreen key={mobile} showMembers={destination.kind === "taskforce" && !!destination.showMembers} id={mobile} language={language} onClose={releaseMobileTaskforce} /> : null}</>;
}

function TaskforceMobileScreen({ id, language, onClose, showMembers }: { readonly showMembers: boolean; readonly id: string; readonly language: "ko" | "en"; readonly onClose: () => void }) {
  const t = taskforceT(language);
  const coreT = useT();
  const splitWidth = useMobileSplitWidth();
  const isSplit = splitWidth !== null;
  const [details, setDetails] = useState(showMembers);
  const [card, setCard] = useState<TaskforceCard>(showMembers ? "members" : "settings");
  const [leaving, setLeaving] = useState(false);
  const leaveTimerRef = useRef<number | null>(null);
  const screenRef = useRef<HTMLDivElement | null>(null);
  const headRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const { state, judging } = useTaskforce(id);
  const summary = useTaskforces().find((row) => row.id === id);
  const members = state?.members ?? summary?.members ?? [];
  const roomName = state?.name ?? summary?.name ?? t("taskforce.title");
  const memberCount = members.length;
  const countText = memberCount > 0
    ? coreT(memberCount === 1 ? "conversation.pill.rosterCount_one" : "conversation.pill.rosterCount_other", { count: memberCount })
    : null;
  const portraitAria = countText
    ? `${roomName} · ${countText}, ${t("taskforce.members")}`
    : `${roomName}, ${t("taskforce.members")}`;
  useChromeHeightProperty(headRef, screenRef, "--m-chrome-top");
  useEffect(() => () => {
    if (leaveTimerRef.current !== null) window.clearTimeout(leaveTimerRef.current);
  }, []);
  const requestClose = useCallback(() => {
    if (leaveTimerRef.current !== null) return;
    setLeaving(true);
    const delay = isMobileReducedMotion() ? MOBILE_MOTION_MS.reducedFade : MOBILE_MOTION_MS.pop;
    leaveTimerRef.current = window.setTimeout(() => {
      leaveTimerRef.current = null;
      onCloseRef.current();
    }, delay);
  }, []);
  useEffect(() => {
    if (!details) return;
    let historyId: number | null = pushOverlayHistory(() => { historyId = null; setDetails(false); });
    const releaseLayer = pushBackLayer(() => setDetails(false));
    return () => {
      releaseLayer();
      if (historyId !== null) releaseOverlayHistory(historyId);
    };
  }, [details]);
  return <div
    ref={screenRef}
    className={`taskforce-mobile-screen${leaving ? " is-leaving" : ""}`}
    data-fold-split={isSplit ? "" : undefined}
    style={isSplit ? { "--m-fold-list-width": `${splitWidth}px` } as CSSProperties : undefined}
  >
    <header ref={headRef}>
      {isSplit ? (
        <button type="button" className="mobile-bar-button" aria-label={coreT("mobile.list.shortcutsAria")} onClick={openMobileDrawer}><MobileIcon name="menu" /></button>
      ) : (
        <button type="button" className="mobile-bar-button" aria-label={t("taskforce.closeDialog")} onClick={requestClose}><MobileIcon name="back" /></button>
      )}
      <div className="mobile-portrait-slot">
        <button
          type="button"
          className="mobile-portrait-trigger"
          aria-haspopup="dialog"
          aria-label={portraitAria}
          onClick={() => { setCard("members"); setDetails(true); }}
        >
          <span className="mobile-portrait-av">
            <TaskforceStack members={members} judging={judging} size={72} />
          </span>
          <span className="mobile-portrait-name">
            <span className="mobile-portrait-name-text">{roomName}</span>
            {countText ? <span className="taskforce-portrait-count" aria-hidden="true">· {countText}</span> : null}
          </span>
        </button>
      </div>
      <div className="taskforce-mobile-head-actions">
        <button type="button" className="mobile-bar-button" aria-label={t("taskforce.overview")} aria-haspopup="dialog" onClick={() => { setCard("settings"); setDetails(true); }}><MobileIcon name="info" /></button>
        <MobileContextRail scope={{ kind: "surface", surfaceId: SURFACE, params: { taskforceId: id } }} />
      </div>
    </header>
    <TaskforceBody key={id} id={id} language={language}
      onOpenReportDetail={(owner, objectiveId) => {
        setMobileReturnDestination({ kind: "taskforce", id });
        openOwnedObjectiveOnPhone(owner, objectiveId);
      }}
      onOpenBoardAction={(owner, objectiveId) => {
        setMobileReturnDestination({ kind: "taskforce", id });
        openCommanderOnPhone(owner, objectiveId);
      }}
    />
    {details ? <MobileSheet title={t("taskforce.overview")} onClose={() => setDetails(false)}>
      <div className="taskforce-sheet-cards" role="group" aria-label={t("taskforce.overview")}>
        {TASKFORCE_CARDS.map(({ key, label, icon }) => <button key={key} type="button" className="context-rail-chip is-extra" aria-pressed={card === key} onClick={() => setCard(key)}>
          <span className="context-rail-extra-icon" aria-hidden="true">{icon}</span><span className="context-rail-extra-val">{t(label)}</span>
        </button>)}
      </div>
      <TaskforceDetails id={id} tab={card} language={language} onOpenCommodore={(member) => {
        setMobileDestination({ kind: "plugin", entryId: "commodore", params: { commodoreId: member }, fromTaskforce: id });
        openCommodoreMobile("log", member);
      }} />
    </MobileSheet> : null}
  </div>;
}

/**
 * 보드 행위 줄의 목표 이름 — 사령관 1:1 채팅과 같이 지금 보드의 제목을 쓴다. 원장의 제목은 목표 추가·이름 바꾸기에만 실려
 * 구상 요청 같은 행위는 빈 제목이다(이미 쌓인 원장도 그렇다). 행위를 쓴 사령관의 보드·완료 목록·보관함에서 찾는다.
 */
function useActionTargets(commodoreIds: readonly string[], language: string): (commodoreId: string | undefined, action: TaskforceAction) => ReturnType<typeof objectiveTarget> {
  const archive = useArchivedObjectiveTitles();
  const key = [...new Set(commodoreIds)].sort().join(",");
  useEffect(() => { for (const commodoreId of key ? key.split(",") : []) loadFinishedObjectives(commodoreId); }, [key]);
  const version = useSyncExternalStore(subscribeVersion, readVersion, readVersion);
  return useMemo(() => {
    const t = getCommodoreT(language === "ko" ? "ko" : "en");
    const indexes = new Map<string, CommodoreObjectiveIndex>();
    const indexOf = (commodoreId: string): CommodoreObjectiveIndex => {
      let index = indexes.get(commodoreId);
      if (!index) {
        const board = readTheater(commodoreId);
        index = {
          live: board.objectives,
          finished: finishedObjectivesLoaded(commodoreId) ? finishedObjectives(commodoreId) : null,
          archived: board.loaded ? archive(commodoreId) : null,
        };
        indexes.set(commodoreId, index);
      }
      return index;
    };
    return (commodoreId, action) => commodoreId ? objectiveTarget(t, indexOf(commodoreId), action.objectiveId, action.title || undefined) : { id: action.objectiveId, ...(action.title ? { label: action.title } : {}) };
  }, [version, language, archive]);
}
let boardVersion = 0;
const readVersion = () => boardVersion;
const subscribeVersion = (listener: () => void) => {
  const bump = () => { boardVersion += 1; listener(); };
  const off = subscribeObjective(bump); const offFinished = subscribeFinishedObjectivesStore(bump);
  return () => { off(); offFinished(); };
};

/**
 * 사령관 발언의 수신자 줄 표시 여부 — 방의 다른 성원 전원에게 보낸 전체 발언(브로드캐스트)에서는
 * 헤더·사이드바·멤버 레일·입력창과 중복되므로 숨기고, 일부 성원을 지목한 경우에만 보인다.
 * `none`(빈 mentions)은 그리지 않는다.
 */
function shouldShowTaskforceRecipients(
  speakerId: string,
  mentions: readonly string[],
  members: readonly string[] | undefined,
): boolean {
  if (!mentions.length) return false;
  if (!members?.length) return true;
  const others = new Set(members.filter((memberId) => memberId !== speakerId));
  if (!others.size) return true;
  const mentionSet = new Set(mentions);
  if (mentionSet.size !== others.size) return true;
  for (const memberId of others) {
    if (!mentionSet.has(memberId)) return true;
  }
  return false;
}

/** 사령관 발언의 수신자 — 목표 구분과 같은 하단 hairline이되 별도 영역이다. 전체 브로드캐스트와 `none`은 그리지 않는다. */
function TaskforceRecipients({ mentions, language }: { readonly mentions: readonly string[]; readonly language: string }) {
  const t = taskforceT(language === "ko" ? "ko" : "en");
  return <div className="taskforce-recipient-list" role="group" aria-label={t("taskforce.recipients")}>{mentions.map((id) => <span key={id} className="taskforce-recipient"><CommodoreAvatar commodoreId={id} state="idle" size={16} label="" decorative /><span className="taskforce-recipient-name">{memberName(id, language)}</span></span>)}</div>;
}

function TaskforcePluginIcon({ pluginId }: { readonly pluginId: string }) {
  const iconUrl = useComposerPluginIconUrl(pluginId);
  return <ComposerPluginIcon iconUrl={iconUrl} />;
}

/**
 * 본문 속 지목·플러그인 참조 — 사령관 1:1 말풍선의 참조 토큰과 같은 표시다. 중립 면이라
 * 사람 말풍선(분홍)에서도 본문색을 이어받고, 문장 흐름 안에 인라인으로 선다. 짝 없는
 * 지목(원문에 `@이름`이 없는 것)은 1:1과 같이 그리지 않는다.
 */
function MentionText({ entry, language, speaker }: { readonly entry: TaskforceLedgerEntry; readonly language: string; readonly speaker: (id: string) => ConversationSpeaker }) {
  type PatternItem =
    | { readonly kind: "member"; readonly id: string; readonly token: string }
    | { readonly kind: "plugin"; readonly id: string; readonly label: string; readonly token: string };
  const pattern: PatternItem[] = [
    ...entry.mentions.map((id): PatternItem => ({ kind: "member", id, token: `@${memberName(id, language)}` })),
    ...(entry.contextReferences ?? []).filter((ref) => ref.label.trim().length > 0).map((ref): PatternItem => ({
      kind: "plugin",
      id: ref.id,
      label: ref.label,
      token: ref.label,
    })),
  ].sort((a, b) => b.token.length - a.token.length);
  const parts: ReactNode[] = [];
  let text = entry.text;
  while (text) {
    let match: (PatternItem & { readonly at: number }) | undefined;
    for (const candidate of pattern) {
      const at = text.indexOf(candidate.token);
      if (at >= 0 && (!match || at < match.at)) match = { ...candidate, at };
    }
    if (!match) { parts.push(text); break; }
    parts.push(text.slice(0, match.at));
    if (match.kind === "member") {
      const person = speaker(match.id);
      parts.push(<MentionChip key={parts.length} label={memberName(match.id, language)} mark={<CommodoreAvatar commodoreId={match.id} state="idle" size={16} label="" decorative />} tone={person.mark?.tone ?? null} />);
    } else {
      parts.push(<InlineRefToken key={parts.length} label={match.label} tone={pluginRefTone(match.id)} icon={<TaskforcePluginIcon pluginId={match.id} />} title={match.label} ariaLabel={match.label} />);
    }
    text = text.slice(match.at + match.token.length);
  }
  return <span className="taskforce-message-text">{parts}</span>;
}

const TASKFORCE_UNREAD_BOUNDARY_ID = "taskforce-unread-boundary";

const TOPIC_SHORT_TIME_FORMAT = {
  en: new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit" }),
  ko: new Intl.DateTimeFormat("ko", { hour: "2-digit", minute: "2-digit" }),
};
const TOPIC_FULL_TIME_FORMAT = {
  en: new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }),
  ko: new Intl.DateTimeFormat("ko", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }),
};

function TaskforceTopicHistoryLine({
  entry,
  language,
}: {
  readonly entry: TaskforceLedgerEntry;
  readonly language: "ko" | "en";
}) {
  const t = taskforceT(language);
  const summaryExcerpt = extractTaskforceExcerpt(entry.text, 52);
  const shortTime = TOPIC_SHORT_TIME_FORMAT[language].format(new Date(entry.at));
  const fullTime = TOPIC_FULL_TIME_FORMAT[language].format(new Date(entry.at));
  const previous = entry.previousTopic?.trim();
  const hasPrevious = Boolean(previous && previous !== entry.text.trim());
  return (
    <details className="group-chat-line taskforce-topic-history">
      <summary className="group-chat-line-summary">
        <span className="group-chat-line-act">{t("taskforce.topicChanged")}</span>
        {summaryExcerpt ? (
          <>
            <span className="group-chat-line-sep" aria-hidden="true">·</span>
            <span className="group-chat-line-excerpt" title={summaryExcerpt}>{summaryExcerpt}</span>
          </>
        ) : null}
        <span className="group-chat-line-time">{shortTime}</span>
        <ChevronGlyph direction="down" className="group-chat-line-chev" />
      </summary>
      <div className="group-chat-line-detail taskforce-topic-history-detail">
        <div className="taskforce-topic-history-meta">
          <span className="taskforce-topic-history-label">{t("taskforce.topicCurrent")}</span>
          <time className="taskforce-topic-history-time" dateTime={new Date(entry.at).toISOString()}>{fullTime}</time>
        </div>
        <p className="taskforce-topic-history-text">{entry.text}</p>
        {hasPrevious ? (
          <div className="taskforce-topic-history-prev">
            <span className="taskforce-topic-history-label">{t("taskforce.topicPrevious")}</span>
            <p className="taskforce-topic-history-text">{previous}</p>
          </div>
        ) : null}
      </div>
    </details>
  );
}

const STATUS_KIND_ORDER: readonly TaskforceMemberStatusKind[] = ["reviewing", "waiting", "failed", "silent"];

function taskforceMentions(references: readonly CommodoreOutgoingReference[], members: readonly string[]) {
  const mentioned = new Set(references.flatMap((ref) =>
    typeof ref !== "string" && ref.kind === "commodore" ? [ref.id] : [],
  ));
  return members.filter((id) => mentioned.has(id));
}

// 전원 발송은 원장에 빈 mentions로 남는다. 이후의 입·퇴장을 거꾸로 적용해 당시 명단을 복원한다.
// 판단 상태는 성원별로 하나뿐이므로 각 성원을 마지막으로 부른 발언에만 붙인다.
function personDeliveries(
  entries: readonly TaskforceLedgerEntry[],
  members: readonly string[],
  statuses: readonly TaskforceMemberStatus[],
) {
  const roster = new Set(members);
  const current = new Map(statuses.map(({ commodoreId, kind }) => [commodoreId, kind] as const));
  const deliveries = new Map<number, Map<TaskforceMemberStatusKind | undefined, string[]>>();
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    const { speaker, mentions } = entry;
    if (speaker.kind === "system") {
      for (const id of mentions) {
        if (speaker.code === "member-added") roster.delete(id);
        if (speaker.code === "member-removed") roster.add(id);
        if (speaker.code === "member-added" || speaker.code === "chain-resumed") current.delete(id);
      }
      continue;
    }
    const targets = mentions.length > 0 || speaker.kind === "commodore" ? mentions : roster;
    const groups = new Map<TaskforceMemberStatusKind | undefined, string[]>();
    for (const id of targets) {
      if (speaker.kind === "person") {
        const status = current.get(id);
        const group = groups.get(status) ?? [];
        group.push(id);
        groups.set(status, group);
      }
      current.delete(id);
    }
    if (groups.size) deliveries.set(entry.seq, groups);
  }
  return deliveries;
}

export interface TaskforceBodyProps {
  readonly request?: { readonly seq: number } | undefined;
  readonly id: string;
  readonly language: "ko" | "en";
  readonly chatWidth?: CommodoreChatWidth | undefined;
  readonly onOpenReportDetail?: (commodoreId: string, objectiveId: string) => void;
  readonly onOpenBoardAction?: (commodoreId: string, objectiveId: string) => void;
}

export function TaskforceBody({ id, language, chatWidth, request, onOpenReportDetail, onOpenBoardAction = openReferencedObjective }: TaskforceBodyProps) {
  const t = taskforceT(language);
  const snapshot = useTaskforce(id); const { state, entries, judging, reviewing, outcomes } = snapshot;
  const cursor = useTaskforceCursor(id);
  const commodores = useCommodoreList();
  const book = useAvatarBook();
  const activeServer = useOptionalActiveServerStore();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [failure, setFailure] = useState<boolean | "resumed">(false); const [busy, setBusy] = useState(false); const [older, setOlder] = useState(false);
  const [supersedesSeq, setSupersedesSeq] = useState<number | null>(null);
  const [expandedSuperseded, setExpandedSuperseded] = useState<ReadonlySet<number>>(() => new Set());
  const revealNonceRef = useRef(0);
  const [reveal, setReveal] = useState<AgentConversationProps["reveal"]>(null);
  const [pendingJumpSeq, setPendingJumpSeq] = useState<number | null>(null);
  const [entryBoundarySeq, setEntryBoundarySeq] = useState<number | null>(() => {
    if (!snapshot.loaded) return null;
    const initialCursor = readTaskforceCursor(id, activeServer);
    if (!initialCursor) return null;
    return entries.some((entry) => entry.seq > initialCursor.seq && isCountableTaskforceReply(entry)) ? initialCursor.seq : null;
  });
  const boundaryInitRef = useRef(false);
  const awaitingBoundaryRevealRef = useRef(false);
  const requestReveal = useCallback((entryId: string, align: "center" | "top" = "center", applied?: () => void) => {
    revealNonceRef.current += 1;
    setReveal({ entryId, nonce: revealNonceRef.current, align, ...(applied ? { applied } : {}) });
  }, []);
  // 새로고침으로 방에 바로 들어오면 첫 읽기가 연결 준비보다 앞설 수 있다.
  const listed = useTaskforces().some((room) => room.id === id);
  useEffect(() => { void loadTaskforce(id, false, activeServer); }, [id, activeServer, listed]);
  const bySeq = useMemo(() => new Map(entries.map((entry) => [entry.seq, entry])), [entries]);
  const supersedes = useMemo(() => analyzeTaskforceSupersedes(entries), [entries]);
  const unreadCount = useMemo(
    () => (state ? computeTaskforceUnreadCount({ lastSeq: state.lastSeq ?? 0, counts: state.counts ?? { person: 0, commodore: 0 } }, cursor) : 0),
    [state, cursor],
  );
  const latestPersonEntry = useMemo(
    () => entries.findLast((entry) => entry.speaker.kind === "person" && entry.text.trim().length > 0) ?? null,
    [entries],
  );
  const firstUnreadEntry = useMemo(
    () => (cursor ? entries.find((entry) => entry.seq > cursor.seq && isCountableTaskforceReply(entry)) ?? null : null),
    [entries, cursor],
  );
  const boundaryEntry = useMemo(
    () => (entryBoundarySeq !== null ? entries.find((entry) => entry.seq > entryBoundarySeq && isCountableTaskforceReply(entry)) ?? null : null),
    [entries, entryBoundarySeq],
  );
  // 방을 다시 열 때 이미 버킷에 있던 줄은 원장 과거 페이지와 마찬가지로 정착 상태로 그린다.
  const [lastSeenSeq] = useState(() => entries.at(-1)?.seq ?? -1);
  const actionsByReply = useMemo(() => {
    const grouped = new Map<number, (typeof entries)[number][]>();
    for (const entry of entries) {
      if (entry.replyTo === undefined || !entry.actions?.length || entry.text.trim()) continue;
      const parent = bySeq.get(entry.replyTo);
      if (parent?.speaker.kind !== "commodore" || !parent.text.trim() || entry.speaker.kind !== "commodore" || parent.speaker.commodoreId !== entry.speaker.commodoreId) continue;
      grouped.set(entry.replyTo, [...(grouped.get(entry.replyTo) ?? []), entry]);
    }
    return grouped;
  }, [entries, bySeq]);
  const openReport = useCallback((objectiveId: string, owner?: string, entryId?: string) => {
    if (owner && onOpenReportDetail) onOpenReportDetail(owner, objectiveId);
    else openObjectiveDetail({ objectiveId, ...(owner ? { commodoreId: owner } : {}) });
    const surface = getConversationSurface();
    if (entryId && owner && surface?.surfaceId === "commodore" && surface.params.commodoreId === owner && !getSideBarState().viewportCompact) {
      setTaskforceOrigin({ taskforceId: id, seq: Number(entryId), objectiveId });
    }
  }, [id, onOpenReportDetail]);
  const actionTarget = useActionTargets(entries.flatMap((entry) => entry.actions?.length && entry.speaker.kind === "commodore" ? [entry.speaker.commodoreId] : []), language);
  const speaker = useCallback((commodoreId: string): ConversationSpeaker => {
    const look = resolveMongleLook(book, commodoreAvatarKey(commodoreId));
    return { kind: "commodore", commodoreId, name: memberName(commodoreId, language), mark: { number: 0, tone: look.tone ?? mongleBase(look.base).tone } };
  }, [book, language]);

  const expandReply = useCallback((seq: number) => {
    const target = supersedes.foldedEntryToTarget.get(seq);
    if (target === undefined) return;
    setExpandedSuperseded((current) => current.has(target) ? current : new Set(current).add(target));
  }, [supersedes.foldedEntryToTarget]);

  const jumpToSeq = useCallback((targetSeq: number) => {
    expandReply(targetSeq);
    if (bySeq.has(targetSeq)) {
      setPendingJumpSeq(null);
      requestReveal(String(targetSeq), "top");
      return;
    }
    if (snapshot.hasMore) {
      setPendingJumpSeq(targetSeq);
      void loadTaskforce(id, true);
    }
  }, [bySeq, id, requestReveal, snapshot.hasMore, expandReply]);

  useEffect(() => {
    if (pendingJumpSeq === null) return;
    if (bySeq.has(pendingJumpSeq)) {
      const targetSeq = pendingJumpSeq;
      setPendingJumpSeq(null);
      expandReply(targetSeq);
      requestReveal(String(targetSeq), "top");
      return;
    }
    const earliestSeq = entries[0]?.seq ?? Infinity;
    if (snapshot.hasMore && earliestSeq > pendingJumpSeq) {
      void loadTaskforce(id, true);
    } else {
      setPendingJumpSeq(null);
    }
  }, [pendingJumpSeq, bySeq, entries, snapshot.hasMore, id, requestReveal, expandReply]);

  const handledRequest = useRef<TaskforceBodyProps["request"]>(undefined);
  useEffect(() => {
    if (!request || handledRequest.current === request) return;
    handledRequest.current = request;
    jumpToSeq(request.seq);
  }, [request, jumpToSeq]);

  const measureVisibleReadRef = useRef<() => void>(() => undefined);
  measureVisibleReadRef.current = () => {
    if (awaitingBoundaryRevealRef.current) return;
    if (!snapshot.loaded || !state || !cursor) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    const log = rootRef.current?.querySelector<HTMLElement>(".group-chat-log");
    if (!log || log.closest("[inert]") || log.clientHeight === 0) return;
    if (unreadCount === 0) return;
    // 기록은 헤더와 입력창 뒤까지 흐른다. 고정 영역을 빼고 실제로 보이는 본문만 읽음으로 잡는다.
    const logRect = log.getBoundingClientRect();
    const style = getComputedStyle(log);
    const top = logRect.top + (parseFloat(style.paddingTop) || 0);
    const bottom = logRect.bottom - (parseFloat(style.paddingBottom) || 0);
    if (bottom <= top) return;

    let maxViewedSeq = cursor.seq;
    for (const row of log.querySelectorAll<HTMLElement>("[data-entry-id]")) {
      const seq = Number(row.dataset.entryId);
      if (!(seq > maxViewedSeq)) continue;
      const entry = bySeq.get(seq);
      if (!entry || !isCountableTaskforceReply(entry)) continue;
      const rect = (row.querySelector(".group-chat-md") ?? row).getBoundingClientRect();
      const overlap = Math.min(rect.bottom, bottom) - Math.max(rect.top, top);
      if (rect.height > 0 && overlap >= Math.min(24, rect.height * 0.5)) maxViewedSeq = seq;
    }
    if (maxViewedSeq > cursor.seq) {
      const nextCount = computeReadCommodoreCountAtSeq(entries, state.counts?.commodore ?? 0, maxViewedSeq);
      markTaskforceRead(id, maxViewedSeq, nextCount, activeServer);
    }
  };

  const scheduleMeasureRead = useCallback(() => {
    window.requestAnimationFrame(() => measureVisibleReadRef.current());
  }, []);

  // 방 첫 진입 시(또는 로드 완료 직후) 미열람 경계를 확정한다. 이전 읽기 위치가 없거나 바닥을 따르던 경우 첫 새 답변 경계로 자리 잡는다.
  useEffect(() => {
    if (!snapshot.loaded) return;
    if (!boundaryInitRef.current) {
      boundaryInitRef.current = true;
      const initialCursor = readTaskforceCursor(id, activeServer);
      if (initialCursor && entries.some((entry) => entry.seq > initialCursor.seq && isCountableTaskforceReply(entry))) {
        setEntryBoundarySeq(initialCursor.seq);
        const resolvedServer = activeServer ?? getActiveServer();
        const saved = resolvedServer ? getServerScrollMemory(resolvedServer).read(`surface-chat:${SURFACE}:${id}`) : null;
        if (!request && (!saved || saved.following)) {
          awaitingBoundaryRevealRef.current = true;
          requestReveal(TASKFORCE_UNREAD_BOUNDARY_ID, "top", () => {
            awaitingBoundaryRevealRef.current = false;
            scheduleMeasureRead();
          });
          return;
        }
      }
      scheduleMeasureRead();
      return;
    }
    // 이미 방에 있는 상태에서 위로 읽는 도중 새 답변이 들어오면 그 자리에 경계를 세운다.
    if (entryBoundarySeq === null && unreadCount > 0 && cursor) {
      const log = rootRef.current?.querySelector<HTMLElement>(".group-chat-log");
      if (log && log.clientHeight > 0 && log.scrollHeight - log.scrollTop - log.clientHeight > 60) {
        setEntryBoundarySeq(cursor.seq);
      }
    }
  }, [snapshot.loaded, request, id, activeServer, entries, entryBoundarySeq, unreadCount, cursor, requestReveal, scheduleMeasureRead]);

  // 스크롤·크기 변화·탭 복귀 시 실제로 화면에 들어온 답변까지만 읽음 커서를 전진시킨다.
  useEffect(() => {
    const root = rootRef.current;
    const log = root?.querySelector<HTMLElement>(".group-chat-log");
    if (!log) return;
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        measureVisibleReadRef.current();
      });
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") schedule();
    };
    log.addEventListener("scroll", schedule, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    resizeObserver?.observe(log);
    schedule();
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      log.removeEventListener("scroll", schedule);
      document.removeEventListener("visibilitychange", onVisibility);
      resizeObserver?.disconnect();
    };
  }, [id, snapshot.loaded, entries.length]);

  const jumpToFirstUnread = useCallback(() => {
    if (!firstUnreadEntry) return;
    if (boundaryEntry && firstUnreadEntry.seq === boundaryEntry.seq) {
      requestReveal(TASKFORCE_UNREAD_BOUNDARY_ID, "top", scheduleMeasureRead);
      return;
    }
    expandReply(firstUnreadEntry.seq);
    requestReveal(String(firstUnreadEntry.seq), "top", scheduleMeasureRead);
  }, [boundaryEntry, firstUnreadEntry, requestReveal, scheduleMeasureRead, expandReply]);

  const buildLedgerItems = useCallback((entry: (typeof entries)[number]): AgentConversationEntry[] => {
    if (entry.actions?.length && !entry.text.trim() && entry.speaker.kind === "commodore") {
      if (entry.replyTo !== undefined && actionsByReply.get(entry.replyTo)?.includes(entry)) return [];
      const { commodoreId } = entry.speaker;
      const owner = speaker(commodoreId);
      return entry.actions.map((action, index) => {
        const target = actionTarget(commodoreId, action);
        return {
          kind: "board-action", id: `${entry.seq}:${index}`, at: entry.at, speaker: owner, objectiveId: action.objectiveId,
          action: actionWord(getCommodoreT(language), action.kind), text: "",
          ...(target.archived ? { targetState: archivedTargetState(language) } : {}),
          target: { id: action.objectiveId, ...target },
        };
      });
    }
    if (entry.speaker.kind === "system") {
      if (entry.speaker.code === "topic-changed") {
        return [{
          kind: "note",
          id: String(entry.seq),
          at: entry.at,
          text: t("taskforce.system.topic-changed", { text: extractTaskforceExcerpt(entry.text, 52) }),
          render: <TaskforceTopicHistoryLine entry={entry} language={language} />,
        }];
      }
      // 참여·나감 항목은 본문을 비우고 대상 UUID를 mentions에 둔다 — 지금 별칭으로 옮겨 적는다.
      const subject = entry.text.trim()
        ? entry.text.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, (memberId) => memberName(memberId, language))
        : entry.mentions.map((memberId) => memberName(memberId, language)).join(", ");
      const text = entry.speaker.code === "chain-resumed" && !entry.mentions.length ? t("taskforce.limitReset") : t(`taskforce.system.${entry.speaker.code}`, { text: subject });
      return [{ kind: "note", id: String(entry.seq), at: entry.at, text, ...(entry.speaker.code === "chain-paused" ? { tone: "warn" as const } : {}) }];
    }
    // 본문과 뒤따른 보드 행위는 원장 순으로 합쳐 사령관 1:1과 같은 대표 동작 1건으로 정리한다.
    const objectives: { readonly id: string; readonly title: string; readonly state?: ConversationReportObjectiveState; readonly receivedAt?: number }[] = [];
    if (entry.speaker.kind === "commodore") {
      for (const source of [entry, ...(actionsByReply.get(entry.seq) ?? [])]) {
        const receivedAt = source.receivedAt !== undefined && source.seq > lastSeenSeq ? source.receivedAt : undefined;
        for (const action of source.actions ?? []) {
          if (action.kind === "remove") {
            removeReportObjective(objectives, action.objectiveId);
            continue;
          }
          const target = actionTarget(entry.speaker.commodoreId, action);
          const objectiveState = target.archived ? "archive" : reportObjectiveStateForAction(action.kind);
          const hasPrev = objectives.some((item) => item.id === action.objectiveId);
          upsertReportObjective(
            objectives,
            { id: action.objectiveId, title: target.label ?? (hasPrev ? undefined : action.objectiveId), ...(objectiveState ? { state: objectiveState } : {}) },
            {
              create: (base) => ({ ...base, ...(receivedAt !== undefined ? { receivedAt } : {}) }),
              merge: (prev, base) => ({
                ...base,
                ...((prev.receivedAt ?? receivedAt) !== undefined ? { receivedAt: prev.receivedAt ?? receivedAt } : {}),
              }),
            },
          );
        }
      }
    }
    const entrySpeaker: ConversationSpeaker = entry.speaker.kind === "person"
      ? { kind: "human", name: "" }
      : entry.speaker.kind === "admiral"
        ? { kind: "commodore", commodoreId: "admiral", name: language === "ko" ? "제독" : "Admiral", mark: { number: 0, tone: "amber" } }
        : speaker(entry.speaker.commodoreId);
    return [{ kind: "message", id: String(entry.seq), at: entry.at, objectiveId: id, speaker: entrySpeaker, text: entry.text, streaming: false,
      // 뒤늦은 목표 추가 전후로 같은 가상 행 키를 유지한다.
      ...(entry.speaker.kind === "commodore" ? { report: { blockId: `${id}:${entry.seq}`, objectives } } : {}),
      ...(entry.images?.length ? {
        attachments: entry.images.map((image) => {
          const imagePath = `/api/v1/${TASKFORCE_ROUTE_NAMES.image}?${new URLSearchParams({ taskforceId: id, seq: String(entry.seq), imageId: image.id })}`;
          const resolvedUrl = (activeServer ?? getActiveServer())?.mediaUrl(imagePath) ?? `${getConsoleRouteBase()}${imagePath}`;
          return {
            preview: {
              id: image.id,
              url: resolvedUrl,
            },
          };
        }),
      } : {}) }];
  }, [actionsByReply, actionTarget, activeServer, id, language, lastSeenSeq, speaker, t]);

  const items = useMemo<readonly AgentConversationEntry[]>(() => {
    const out: AgentConversationEntry[] = [];
    const boundarySeq = boundaryEntry?.seq ?? null;
    let boundaryInserted = false;
    const maybeInsertBoundary = () => {
      if (boundaryInserted) return;
      boundaryInserted = true;
      out.push({
        kind: "note",
        id: TASKFORCE_UNREAD_BOUNDARY_ID,
        at: null,
        text: t("taskforce.unreadBoundary"),
        render: (
          <div className="taskforce-unread-boundary" role="separator" aria-label={t("taskforce.unreadBoundary")}>
            <span className="taskforce-unread-boundary-line" aria-hidden="true" />
            <span className="taskforce-unread-boundary-label">{t("taskforce.unreadBoundary")}</span>
            <span className="taskforce-unread-boundary-line" aria-hidden="true" />
          </div>
        ),
      });
    };

    for (const entry of entries) {
      // 대체된 이전 요청의 답변 묶음(늦게 도착한 답 포함)을 대체 요청 바로 앞에 모아 배치한다.
      const anchoredTargets = supersedes.anchorBeforeSeq.get(entry.seq);
      if (anchoredTargets) {
        for (const targetSeq of anchoredTargets) {
          const group = supersedes.groupsByTargetSeq.get(targetSeq);
          if (!group || group.replies.length === 0) continue;
          const expanded = expandedSuperseded.has(targetSeq);
          if (!expanded && boundarySeq !== null && group.replies.some((reply) => reply.seq === boundarySeq)) {
            maybeInsertBoundary();
          }
          const authors = [...new Set(group.replies.flatMap((reply) => reply.speaker.kind === "commodore" ? [memberName(reply.speaker.commodoreId, language)] : []))];
          const label = expanded
            ? t("taskforce.supersededCollapse", { count: group.replies.length })
            : t("taskforce.supersededCollapsed", { count: group.replies.length });
          out.push({
            kind: "note",
            id: `superseded:${targetSeq}`,
            at: null,
            text: label,
            entryIds: expanded ? undefined : group.replies.map((reply) => String(reply.seq)),
            render: (
              <button
                type="button"
                className="group-chat-line taskforce-superseded-toggle"
                aria-expanded={expanded}
                onClick={() => {
                  setExpandedSuperseded((current) => {
                    const next = new Set(current);
                    if (next.has(targetSeq)) next.delete(targetSeq);
                    else next.add(targetSeq);
                    return next;
                  });
                }}
              >
                <span className="taskforce-superseded-label">{label}</span>
                {!expanded && authors.length > 0 ? (
                  <>
                    <span className="group-chat-line-sep" aria-hidden="true">·</span>
                    <span className="taskforce-superseded-authors">{authors.join(", ")}</span>
                  </>
                ) : null}
                <ChevronGlyph direction="down" className={`group-chat-line-chev${expanded ? " is-open" : ""}`} />
              </button>
            ),
          });
          if (expanded) {
            for (const reply of group.replies) {
              if (boundarySeq !== null && reply.seq === boundarySeq) maybeInsertBoundary();
              out.push(...buildLedgerItems(reply));
            }
          }
        }
      }

      if (supersedes.foldedEntryToTarget.has(entry.seq)) continue;
      if (boundarySeq !== null && entry.seq === boundarySeq) maybeInsertBoundary();
      out.push(...buildLedgerItems(entry));
    }
    return out;
  }, [entries, boundaryEntry, supersedes, expandedSuperseded, language, t, buildLedgerItems, commodores]);

  const memberStatuses = useMemo(
    () => computeTaskforceMemberStatuses({
      members: state?.members ?? [],
      entries,
      judging,
      reviewing,
      outcomes,
      chainPaused: state?.chain?.paused === true,
    }),
    [state?.members, state?.chain?.paused, entries, judging, reviewing, outcomes],
  );
  const deliveries = useMemo(
    () => personDeliveries(entries, state?.members ?? [], memberStatuses),
    [entries, state?.members, memberStatuses],
  );
  const hasAdmiralEntry = entries.some((entry) => entry.speaker.kind === "admiral");
  const participants: readonly ConversationParticipant[] = [
    ...(hasAdmiralEntry ? [{ speaker: { kind: "commodore" as const, commodoreId: "admiral", name: language === "ko" ? "제독" : "Admiral", mark: { number: 0, tone: "amber" } }, activity: "idle" as const }] : []),
    ...[...new Set([...(state?.members ?? []), ...entries.flatMap((entry) => entry.speaker.kind === "commodore" ? [entry.speaker.commodoreId] : [])])].map((memberId) => ({ speaker: speaker(memberId), activity: reviewing.includes(memberId) ? "running" as const : "idle" as const })),
  ];
  const resume = async () => {
    if (busy || !state?.chain.paused) return;
    setBusy(true);
    setFailure(false);
    try { await resumeTaskforce(state); }
    catch (error) { setFailure(error instanceof Error && error.message === TASKFORCE_ALREADY_RESUMED ? "resumed" : true); }
    finally { setBusy(false); }
  };
  const Conversation = commodoreConversationRenderer();
  const speakerSection = useCommodoreSpeakerSection();
  const messageContent: AgentConversationProps["messageContent"] = (message) => {
    const entry = bySeq.get(Number(message.id)); if (!entry) return;
    const owner = entry.speaker.kind === "commodore" ? entry.speaker.commodoreId : undefined;
    let header: ReactNode = undefined;
    if (entry.speaker.kind === "commodore" || entry.speaker.kind === "admiral") {
      const sourceSeq = replySourceSeq(entry);
      if (sourceSeq !== undefined) {
        const source = bySeq.get(sourceSeq);
        const excerpt = source ? extractTaskforceExcerpt(source.text, 34) : "";
        const label = excerpt
          ? t("taskforce.replyTo", { excerpt })
          : t("taskforce.replyToSeq", { seq: sourceSeq });
        header = (
          <button
            type="button"
            className="taskforce-reply-ref"
            onClick={() => jumpToSeq(sourceSeq)}
          >
            <span className="taskforce-reply-ref-text">{label}</span>
          </button>
        );
      }
    } else if (entry.speaker.kind === "person" && entry.supersedes !== undefined) {
      const target = bySeq.get(entry.supersedes);
      const excerpt = target ? extractTaskforceExcerpt(target.text, 34) : "";
      const label = excerpt
        ? t("taskforce.replaces", { excerpt })
        : t("taskforce.replacesSeq", { seq: entry.supersedes });
      header = (
        <button
          type="button"
          className="taskforce-reply-ref is-human"
          onClick={() => jumpToSeq(entry.supersedes!)}
        >
          <span className="taskforce-reply-ref-text">{label}</span>
        </button>
      );
    }
    // 지목 칩은 사람 말풍선(일반 글)에만 덧그린다. 사령관·제독 말은 일부 성원을 지목한 경우에만 하단 별도 구분에 아바타·이름으로 세운다.
    const showAdmiralRecipients = entry.speaker.kind === "admiral" && entry.mentions.length > 0 && (!state?.members.length || entry.mentions.length < state.members.length);
    const delivery = deliveries.get(entry.seq);
    const recipients = delivery ? (
      <div className="taskforce-status-list" role="group" aria-label={t("taskforce.recipients")}>
        {[...STATUS_KIND_ORDER, undefined].map((kind) => {
          const ids = delivery.get(kind);
          if (!ids) return null;
          return (
            <span key={kind ?? "sent"} className="taskforce-status-item" data-status={kind}>
              <span className="taskforce-status-names">{ids.map((id) => memberName(id, language)).join(", ")}</span>
              {kind ? <span className="taskforce-status-label"> · {t(`taskforce.status.${kind}`)}</span> : null}
            </span>
          );
        })}
      </div>
    ) : ((owner && shouldShowTaskforceRecipients(owner, entry.mentions, state?.members)) || showAdmiralRecipients)
      ? <TaskforceRecipients mentions={entry.mentions} language={language} />
      : null;
    return {
      fileTarget: owner && state?.members.includes(owner) ? commodoreFileTarget(owner) : undefined,
      ...(header ? { header } : {}),
      ...(entry.speaker.kind === "person" && (entry.mentions.length || entry.contextReferences?.length) ? { body: <MentionText entry={entry} language={language} speaker={speaker} /> } : {}),
      ...(recipients ? { footer: recipients } : {}),
    };
  };
  const cards = state?.chain.paused ? <TaskforcePause chain={state.chain} language={language} memberName={memberName} busy={busy} onResume={resume} /> : null;
  const emptyWorking = useMemo<readonly ConversationSpeaker[]>(() => [], []);
  const port = useMemo(() => taskforceAttachmentPort(id, activeServer), [id, activeServer]);
  const composerT = getCommodoreT(language);
  // 자리표는 사령관 입력과 같은 성격(상태·대상 정보, 사용법 설명 없음) — 판단할 성원 이름을 " · "로 잇는다.
  const composerPlaceholder = state ? state.members.map((memberId) => memberName(memberId, language)).join(" · ") : "";
  const activeSupersedeTarget = supersedesSeq !== null ? bySeq.get(supersedesSeq) ?? null : null;
  const supersedeTargetExcerpt = activeSupersedeTarget ? extractTaskforceExcerpt(activeSupersedeTarget.text, 24) : "";
  const supersedeLabel = supersedesSeq !== null ? t("taskforce.replaceCancel") : t("taskforce.replacePrevious");
  const trayContent: Omit<TaskforceTrayContent, "recipients"> = {
    unread: unreadCount > 0 && firstUnreadEntry ? { label: t("taskforce.jumpToUnread", { count: unreadCount }), ariaLabel: t("taskforce.jumpToUnreadAria", { count: unreadCount }) } : null,
    supersede: supersedesSeq !== null ? (() => {
      const label = t("taskforce.replacingPrevious", { excerpt: supersedeTargetExcerpt || `#${supersedesSeq}` });
      return { label, ariaLabel: `${t("taskforce.replaceCancel")} · ${label}` };
    })() : null,
  };
  // 앞선 요청 대체는 평소에도 한 번에 켜고 끌 수 있어야 하므로 캡슐 오른쪽 원형 단추로 둔다(폭 글리프가 없는 컴패니언·더 월드에서도 선다).
  const supersedeToggle = latestPersonEntry ? (
    <CaptionTipHost label={supersedeLabel}>
      <button
        type="button"
        className="fc-composer-circle objectives-commodore-composer-action taskforce-supersede-toggle"
        aria-pressed={supersedesSeq !== null}
        aria-label={supersedeLabel}
        onPointerDown={(event) => { event.stopPropagation(); }}
        onClick={() => setSupersedesSeq((current) => (current !== null ? null : latestPersonEntry.seq))}
      >
        <SupersedeGlyph />
      </button>
    </CaptionTipHost>
  ) : null;
  const trailingActions = supersedeToggle || chatWidth
    ? <>{supersedeToggle}{chatWidth ? <CommodoreChatWidthButton t={composerT} variant="composer" /> : null}</>
    : null;
  const renderComposer = () => <div className="taskforce-foot">{failure || snapshot.error ? <p className="taskforce-error" role="alert">{t(failure === "resumed" && !snapshot.error ? "taskforce.alreadyResumed" : "taskforce.failed")} {snapshot.error ? <button type="button" className="taskforce-link" onClick={() => void loadTaskforce(id)}>{t("taskforce.retry")}</button> : null}</p> : null}
    {state ? <CommodoreComposer t={composerT} theaterId={state.id} surface="taskforce" active
      topSlot={(references, recipientAction, pendingName) => {
        const mentions = taskforceMentions(references, state.members);
        const names = mentions.length === 0 || mentions.length === state.members.length
          ? t("taskforce.allRecipients", { count: state.members.length })
          : mentions.map((id) => memberCaption(id, memberName(id, language), state.members, language)).join(", ");
        const prompt = pendingName ? t("taskforce.chooseName", { name: pendingName }) : null;
        return {
          tray: <TaskforceComposerTray content={{ ...trayContent, recipientAction, recipients: prompt ?? t("taskforce.to", { names }) }} onJumpToUnread={jumpToFirstUnread} onCancelSupersede={() => setSupersedesSeq(null)} />,
          sendTitle: prompt ?? t("taskforce.sendTo", { names }),
        };
      }}
      trailingActions={trailingActions}
      placeholder={composerPlaceholder} ariaLabel={t("taskforce.aria.composer")} allowedCommodoreIds={state.members} attachmentPort={port} attachmentLimits={{ max: MAX_TASKFORCE_IMAGES, bytes: MAX_TASKFORCE_IMAGE_BYTES }} sender={async ({ text, attachmentIds, references, clientSendId }) => {
      const mentions = taskforceMentions(references, state.members);
      const seenPlugins = new Set<string>();
      const contextReferences: TaskforcePluginReference[] = [];
      for (const reference of references) {
        if (typeof reference === "string" || reference.kind !== "plugin") continue;
        if (seenPlugins.has(reference.id)) continue;
        seenPlugins.add(reference.id);
        contextReferences.push({ kind: "plugin", id: reference.id, label: reference.label ?? reference.id });
        if (contextReferences.length >= MAX_COMPOSER_CONTEXT_REFERENCES) break;
      }
      const payloads = taskforceImageBuckets.current(activeServer ?? getActiveServer());
      const images = attachmentIds.flatMap((imageId) => {
        const payload = payloads.get(imageId);
        return payload ? [{ name: payload.name, mime: payload.mime as "image/png" | "image/jpeg" | "image/gif" | "image/webp", dataBase64: payload.dataBase64 }] : [];
      });
      // 한 발언의 이미지 합계는 사령관 1:1 메시지와 같은 상한이다 — host가 거절하기 전에 같은 안내로 막는다.
      const imageBytes = images.reduce((total, image) => total + Math.floor(image.dataBase64.length * 3 / 4), 0);
      if (imageBytes > MAX_COMMODORE_MESSAGE_IMAGE_BYTES) throw new Error("attachment_budget_exceeded");
      // 공용 입력은 지목·플러그인 자리에 자리표시 문자를 둔다 — 원장에는 사람이 읽는 표기(`@이름` 또는 플러그인 이름)로 남긴다.
      let referenceIndex = 0;
      const plain = text.replace(new RegExp(CONVERSATION_REFERENCE_MARK, "g"), () => {
        const reference = references[referenceIndex++];
        if (!reference || typeof reference === "string") return "";
        if (reference.kind === "commodore") return `@${memberName(reference.id, language)}`;
        if (reference.kind === "plugin") return reference.label ?? reference.id;
        return "";
      }).trim();
      const targetSupersedes = supersedesSeq;
      let receipt: { entryId: string } | undefined;
      await mutateTaskforce("post", {
        taskforceId: state.id,
        text: plain,
        ...(mentions.length ? { mentions } : {}),
        ...(targetSupersedes !== null ? { supersedes: targetSupersedes } : {}),
        ...(contextReferences.length ? { contextReferences } : {}),
        ...(images.length ? { images } : {}),
      }, (entry) => {
        if (entry.speaker.kind === "person") receipt = { entryId: String(entry.seq) };
      }, clientSendId);
      setSupersedesSeq(null);
      for (const imageId of attachmentIds) payloads.delete(imageId);
      return receipt;
    }} onFail={() => setFailure(true)} onClear={() => setFailure(false)} /> : null}</div>;
  // 입력창 위 줄은 사령관 대화와 같은 오른쪽 끝 요약(쿼터 링)을 싣는다. 설정 칩이 없으니 진행 줄은 왼쪽 그대로다(폰은 요약을 세우지 않는다).
  return <div ref={rootRef} className="taskforce-conversation" style={taskforceAccent} data-chat-width={chatWidth}>{Conversation ? <Conversation inheritAccent presence={state?.id === id ? { scope: "group", conversationId: id } : undefined} entries={items} participants={participants} working={emptyWorking} language={language} speakerSection={speakerSection} accessibleNames={{ log: t("taskforce.aria.log"), composer: t("taskforce.aria.composer") }} loading={!snapshot.loaded && !snapshot.error} empty={snapshot.error ? t("taskforce.failed") : t("taskforce.empty")} messageContent={messageContent} onOpenReportObjective={openReport} openBoardAction={{ label: t("taskforce.openNotice"), open: (entry) => { if (entry.speaker.commodoreId) onOpenBoardAction(entry.speaker.commodoreId, entry.objectiveId); } }} older={snapshot.hasMore ? { label: t("taskforce.older"), loading: older, load: () => { setOlder(true); void loadTaskforce(id, true).finally(() => setOlder(false)); } } : null} reveal={reveal} cards={cards} composer={renderComposer()} inlineWorking composerTopEntries /> : <>{t("taskforce.loading")}{renderComposer()}</>}</div>;
}

const cardGlyph = (path: string) => <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>;
const TASKFORCE_CARDS = [
  { key: "settings", label: "taskforce.discussion", icon: cardGlyph("M2 5h6m4 0h2M2 11h2m4 0h6M10 3v4M6 9v4") },
  { key: "members", label: "taskforce.members", icon: cardGlyph("M9.5 5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM2 13c0-4.8 10-4.8 10 0m-.5-10a2.4 2.4 0 0 1 0 4.5M13 9.4q2 .8 2 3.4") },
] as const;
type TaskforceCard = typeof TASKFORCE_CARDS[number]["key"];

export function taskforceRailCards(
  id: string,
  name: string,
  language: "ko" | "en",
  callbacks?: {
    readonly onOpenCommodore?: ((commodoreId: string) => void) | undefined;
    readonly separateFromSessions?: boolean | undefined;
  },
): ContextRailExtraItem[] {
  const t = taskforceT(language);
  const openCommodore = callbacks?.onOpenCommodore ?? openCommodoreConversation;
  const separateFirst = callbacks?.separateFromSessions ?? true;
  return TASKFORCE_CARDS.map(({ key, label, icon }) => ({
    id: `taskforce:${id}:${key}`, label: t(label), icon, value: t(label),
    bubbleTitle: t(label), panelTitle: t(label), panelSubtitle: name,
    separateFromSessions: separateFirst && key === "settings",
    render: (close) => <TaskforceDetails key={`${id}:${key}`} id={id} tab={key} language={language}
      onOpenCommodore={(member) => { close(); openCommodore(member); }} />,
  }));
}

// 원탁은 논의 설정과 멤버를 한 개요에 함께 표시한다.
export type TaskforceDetailsTab = TaskforceCard | "overview";
export interface TaskforceDetailsProps {
  readonly id: string;
  readonly tab: TaskforceDetailsTab;
  readonly language: "ko" | "en";
  readonly onOpenCommodore?: ((commodoreId: string) => void) | undefined;
}
export function TaskforceDetails({ id, tab, language, onOpenCommodore }: TaskforceDetailsProps) {
  const t = taskforceT(language); const snapshot = useTaskforce(id); const { state, judging } = snapshot;
  const commodores = useCommodoreList(); const [topic, setTopic] = useState(""); const [editingTopic, setEditingTopic] = useState(false); const [busy, setBusy] = useState(false); const [failed, setFailed] = useState(false); const [removing, setRemoving] = useState<string | null>(null); const [adding, setAdding] = useState(false);
  const addRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (tab === "settings") { setAdding(false); setRemoving(null); }
  }, [tab]);
  const topicBase = useRef(""); const topicPreview = useRef<HTMLButtonElement>(null);
  const closeTopic = () => { setEditingTopic(false); window.requestAnimationFrame(() => topicPreview.current?.focus({ preventScroll: true })); };
  useEffect(() => { void loadTaskforce(id); }, [id]);
  useEffect(() => { const before = topicBase.current; const next = state?.topic ?? ""; topicBase.current = next; setTopic((current) => current === before ? next : current); }, [state?.topic]);
  const run = async (route: "update" | "addMembers" | "removeMembers", body: object = {}) => {
    if (busy) return; setBusy(true); setFailed(false);
    try { await mutateTaskforce(route, { taskforceId: id, ...body }); if (route === "update" && "topic" in body) closeTopic(); setRemoving(null); }
    catch { setFailed(true); } finally { setBusy(false); }
  };
  if (!state) return <p>{t("taskforce.loading")}</p>;
  return <div className="taskforce-details workspace-avatar-panel" style={taskforceAccent}>
    <div className="taskforce-overview">
      {tab === "members" && editingTopic ? <span className="taskforce-editing-topic">{t("taskforce.editingTopic")}</span> : null}
      {tab !== "members" ? <section className="objectives-commodore-section objectives-commodore-panel-section"><div className="objectives-commodore-panel-head"><h3 className="objectives-commodore-panel-title">{t("taskforce.topic")}</h3></div>{editingTopic ? <><textarea autoFocus className="objectives-commodore-input is-tall" aria-label={t("taskforce.topic")} maxLength={MAX_TASKFORCE_TOPIC} value={topic} readOnly={busy} onChange={(event) => setTopic(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape" && !event.nativeEvent.isComposing && !busy) { event.preventDefault(); event.stopPropagation(); setTopic(state.topic); closeTopic(); setFailed(false); } }} /><div className="objectives-commodore-description-actions"><button type="button" className="objectives-btn" disabled={busy} onClick={() => { setTopic(state.topic); closeTopic(); setFailed(false); }}>{t("taskforce.cancel")}</button><button type="button" className="objectives-btn" disabled={busy || !topic.trim() || topic === state.topic} onClick={() => void run("update", { topic: topic.trim() })}>{t("taskforce.save")}</button></div></> : <button ref={topicPreview} type="button" className={state.topic ? "objectives-commodore-description-preview" : "commodore-theaters-add"} title={state.topic ? t("taskforce.editTopic") : undefined} onClick={() => { setTopic(state.topic); setFailed(false); setEditingTopic(true); }}>{state.topic || <><span className="objectives-row-ic objectives-plus" aria-hidden="true"><PlusGlyph /></span><span>{t("taskforce.addTopic")}</span></>}</button>}</section> : null}
      {tab !== "settings" ? <section className="objectives-commodore-section objectives-commodore-panel-section taskforce-members-section" aria-label={t("taskforce.members")}><div className="objectives-commodore-panel-head"><h3 className="objectives-commodore-panel-title">{t("taskforce.members")}</h3></div><div className="taskforce-member-list">{state.members.map((member) => <div className="taskforce-member" key={member}><button type="button" className="taskforce-member-open" aria-label={t("taskforce.activity.openCommodore", { name: memberName(member, language) })} onClick={() => { if (onOpenCommodore) { onOpenCommodore(member); return; } openCommodoreConversation(member); }}><CommodoreAvatar commodoreId={member} state={judging.includes(member) ? "running" : "idle"} size={28} label="" decorative /><strong>{memberName(member, language)}</strong>{onOpenCommodore ? <span className="taskforce-member-chat">{t("taskforce.chat")}<MobileIcon name="right" size={16} /></span> : null}</button><button type="button" className="taskforce-text-button taskforce-member-remove" disabled={busy} onClick={() => setRemoving(member)}>{t("taskforce.remove")}</button></div>)}</div><button ref={addRef} type="button" className="commodore-theaters-add" disabled={busy || state.members.length >= MAX_TASKFORCE_MEMBERS} aria-expanded={adding} onClick={() => setAdding(!adding)}><span className="objectives-row-ic objectives-plus" aria-hidden="true"><PlusGlyph /></span><span>{t("taskforce.add")}</span></button>{adding ? <MemberPicker anchor={addRef.current} candidates={commodores.filter((row) => !state.members.includes(row.commodoreId)).map((row) => ({ id: row.commodoreId, name: memberName(row.commodoreId, language) }))} searchPlaceholder={t("taskforce.searchCommodores")} emptyText={t("taskforce.noMatchingCommodores")} listLabel={t("taskforce.members")} onPick={(id) => { if (busy || state.members.length >= MAX_TASKFORCE_MEMBERS) return; void run("addMembers", { commodoreIds: [id] }).finally(() => { window.requestAnimationFrame(() => { if (addRef.current?.isConnected) addRef.current.focus({ preventScroll: true }); }); }); }} onClose={() => setAdding(false)} /> : null}</section> : null}
      {tab !== "members" ? <TaskforceChainLimitRow value={state.chain.limit} language={language} onChange={(chainLimit) => void run("update", { chainLimit })} /> : null}
    </div>
    {(tab === "overview" || tab === "settings") && snapshot.hasMore ? <button type="button" className="taskforce-link" disabled={busy} onClick={() => { setBusy(true); void loadTaskforce(id, true).finally(() => setBusy(false)); }}>{t("taskforce.older")}</button> : null}
    {failed ? <p className="taskforce-error" role="alert">{t("taskforce.failed")}</p> : null}
    {removing ? <ConfirmDialog question={t("taskforce.removeConfirm", { name: memberName(removing, language) })} cancelLabel={t("taskforce.cancel")} confirmLabel={t("taskforce.remove")} danger busy={busy} error={failed ? t("taskforce.failed") : null} onCancel={() => { if (!busy) setRemoving(null); }} onConfirm={() => void run("removeMembers", { commodoreId: removing })} /> : null}
  </div>;
}

function TaskforceSurfaceBody({ id, language }: { readonly id: string; readonly language: "ko" | "en" }) {
  const chatWidth = useCommodoreChatWidth();
  const surface = useConversationSurface();
  const request = useMemo(() => {
    const params = surface?.params;
    return params?.taskforceId === id && typeof params.requestSeq === "number" ? { seq: params.requestSeq } : undefined;
  }, [surface, id]);
  return <TaskforceBody key={id} id={id} language={language} chatWidth={chatWidth} request={request} />;
}

function RoundtableContinueGlyph() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M8 1.9 13.3 4.95v6.1L8 14.1 2.7 11.05v-6.1Z" />
      <path d="M8 4.8 11.1 10.1H4.9Z" strokeWidth="1.1" />
      <path d="M8 1.9v2.9" strokeWidth="1.1" />
      <path d="M2.7 4.95 4.9 10.1 8 14.1" strokeWidth="1.1" />
      <path d="M13.3 4.95 11.1 10.1 8 14.1" strokeWidth="1.1" />
    </svg>
  );
}

function TaskforceRoundtableAction({ id, language }: { readonly id: string; readonly language: "ko" | "en" }) {
  const port = useSyncExternalStore(subscribe, () => worldRoundtable, () => undefined);
  const subscribeEnabled = useCallback(
    (listener: () => void) => (port ? port.subscribeEnabled(listener) : () => {}),
    [port],
  );
  const readEnabled = useCallback(() => (port ? port.isEnabled() : false), [port]);
  const enabled = useSyncExternalStore(subscribeEnabled, readEnabled, () => false);
  const snapshot = useTaskforce(id);
  const rows = useTaskforces();
  if (!port || !enabled) return null;
  const t = taskforceT(language);
  const name = snapshot.state?.name ?? rows.find((row) => row.id === id)?.name ?? t("taskforce.title");
  const aria = t("taskforce.openInRoundtableAria", { name });
  const tip = t("taskforce.openInRoundtable");
  return (
    <CaptionTipHost label={tip}>
      <button
        type="button"
        className="fleet-caption-action taskforce-roundtable-continue-btn"
        data-testid="taskforce-roundtable-continue"
        aria-label={aria}
        onPointerDown={(event) => { event.stopPropagation(); }}
        onClick={() => { port.openTaskforce(id); }}
      >
        <RoundtableContinueGlyph />
      </button>
    </CaptionTipHost>
  );
}

function CurrentStack({ size = 32 }: { readonly size?: number }) {
  const surface = useConversationSurface();
  const id = typeof surface?.params.taskforceId === "string" ? surface.params.taskforceId : "";
  const snapshot = useTaskforce(id);
  return <TaskforceStack members={snapshot.state?.members ?? []} judging={snapshot.judging} size={size} />;
}
const idOf = (params: Readonly<Record<string, unknown>>) => typeof params.taskforceId === "string" ? params.taskforceId : "";
export const taskforceConversationSurface: ConversationSurfaceDescriptor = {
  id: SURFACE,
  title: (ctx) => readTaskforce(idOf(ctx.params)).state?.name ?? readTaskforces().find((row) => row.id === idOf(ctx.params))?.name ?? taskforceT(ctx.language)("taskforce.title"),
  subtitle: (ctx) => readTaskforce(idOf(ctx.params)).state?.topic ?? null,
  mark: () => <CurrentStack />,
  avatarHeader: (ctx) => {
    const taskforceId = idOf(ctx.params);
    if (!taskforceId) return null;
    const snapshot = readTaskforce(taskforceId);
    const summary = readTaskforces().find((row) => row.id === taskforceId);
    const memberIds = snapshot.state?.members ?? summary?.members ?? [];
    const judging = snapshot.judging;
    const members = memberIds.map((commodoreId) => ({
      id: commodoreId,
      name: memberName(commodoreId, ctx.language),
      avatarKey: commodoreAvatarKey(commodoreId),
      role: "commodore" as const,
      state: (judging.includes(commodoreId) ? "running" : "idle") as "running" | "idle",
      onPress: () => { openCommodoreConversation(commodoreId); },
    }));
    return {
      stage: <CurrentStack size={80} />,
      members,
      ...(members.length > 0 ? {
        roster: {
          count: members.length,
          triggerMode: "pill" as const,
        },
      } : {}),
    };
  },
  subscribe: (listener) => {
    const off = subscribeTaskforces(listener);
    const offList = subscribeCommodoreList(listener);
    const offActivity = subscribeTaskforceActivityPanel(listener);
    return () => { off(); offList(); offActivity(); };
  },
  actions: (ctx) => {
    const taskforceId = idOf(ctx.params);
    if (!taskforceId) return null;
    return <TaskforceRoundtableAction id={taskforceId} language={ctx.language === "ko" ? "ko" : "en"} />;
  },
  rename: (ctx) => (name) => { void mutateTaskforce("update", { taskforceId: idOf(ctx.params), name: name.slice(0, MAX_TASKFORCE_NAME) }).catch(() => {}); },
  render: (ctx) => <TaskforceSurfaceBody key={idOf(ctx.params)} id={idOf(ctx.params)} language={ctx.language} />,
  sidePanel: (ctx) => {
    const taskforceId = idOf(ctx.params);
    if (!taskforceId) return null;
    return <TaskforceActivityPanel id={taskforceId} language={ctx.language === "ko" ? "ko" : "en"} />;
  },
  sidePanelOpen: (ctx) => {
    const taskforceId = idOf(ctx.params);
    if (!taskforceId) return false;
    return isTaskforceActivityPanelDockedOpen();
  },
  // 플릿 브라우저의 주석·스크린샷은 이 TF의 공용 입력창에 붙는다 — 사령관 대화와 같은 수신함 길이다.
  sessionBrowser: (ctx) => {
    const taskforceId = idOf(ctx.params);
    if (!taskforceId) return null;
    return { scopeId: `taskforce:${taskforceId}`, attach: (files: readonly File[]) => attachToCommodoreComposer(taskforceId, files) };
  },
};
