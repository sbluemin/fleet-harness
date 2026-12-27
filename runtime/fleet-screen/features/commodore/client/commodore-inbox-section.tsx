import { DeliveryNotice } from "../../execution/client/composer-primitives/delivery-notice.js";
import { type DeliveryDraft, DeliveryDismissed, DeliveryRejected, DeliveryReturned, useMessageDelivery } from "../../execution/client/composer-primitives/message-delivery.js";
import { captureConversationDraft, restoreConversationDraft, readConversationDraft, saveConversationDraft } from "./conversation-draft.js";
import { openCommodoreConversation, openCommodoreMap, openCommodoreTheaterSettings } from "./commodore-conversation-nav.js";
import { PlusGlyph } from "@fleet-console/ui/react";
import { ComposerAttachmentMenu } from "./composer-attachment-menu.js";
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { SentBubbleContext } from "../../execution/client/composer-primitives/sent-bubble.js";
import { ComposerSendLabel } from "../../execution/client/composer-primitives/attachment-surface.js";

import { CaptionTipHost } from "../../workspace/client/components/caption-actions.js";
import { focusComposerDomElement, useRegisterStageComposer } from "../../workspace/client/conversation/conversation-composer-focus.js";
import { useConversationSurface, useTaskforceOrigin } from "../../workspace/client/conversation/conversation-surface-store.js";
import { useAvatarAccent } from "../../workspace/client/avatar-accent.js";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { taskforceAccent } from "./taskforce/taskforce-accent.js";
import { ComposerAttachmentTray, ComposerNotice, ComposerSendButton } from "../../execution/client/composer-primitives/attachment-surface.js";
import { ComposerQuoteTray, composerQuotePlaceholder, useComposerQuotes } from "../../execution/client/composer-primitives/quote-tray.js";
import { composeQuotedPrompt, composerQuoteValues, createComposerQuotes } from "@fleet-console/protocol/features/execution/client/composer-primitives/quotes";
import { composerAttachmentNoticeText, composerT } from "../../execution/client/composer-primitives/messages.js";
import { createComposerAttachments, type ComposerAttachmentLimits, type ComposerAttachmentPort } from "../../execution/client/composer-primitives/attachment-store.js";
import { isComposerAttachmentCandidate } from "../../execution/client/composer-primitives/attachments.js";
import { useComposerAttachmentSnapshot } from "../../execution/client/composer-primitives/attachment-input.js";
import { isPhoneTouchEnterNewline, SyncedTextarea } from "../../execution/client/composer-primitives/input.js";
import { closeUnifiedViewer, getUnifiedViewerState } from "../../../core/client/src/chrome/media-viewer/unified-media-viewer-store.js";
import { screenshotSource, type CapturedTab } from "../../browser/client/browser-page-slot.js";
import { confirmScreenshotTab, useScreenshotTab } from "../../browser/client/browser-surface.js";
import { CHROME_DISCONNECTED_CODE, isChromeSendFailure, useOpenFleetChromeSettings } from "../../browser/client/fleet-chrome-recovery.js";
import { CONVERSATION_REFERENCE_MARK, referencePlainText } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { readRegisteredComposerText, registerComposerDraft } from "./commodore-composer-bridge.js";
import type { Translate } from "@fleet-console/i18n";
import { SettingsRow } from "../../settings/client/preferences-context.js";
import { CommodoreTheaters } from "./commodore-theater-tab.js";
import type { TheaterInboxBodyContext, TheaterInboxSectionDescriptor, TheaterInboxSectionState } from "../../workspace/shared/theater-inbox.js";

import { errorWord } from "./commodore-chat.js";
import { CommodoreCliGate, cliGateBlocks, useCommodoreCliStatus } from "./commodore-cli-status.js";
import { commanderByJudgment, commanderCoordinates, commanderValue, CommodoreCoordinateField, commodoreCoordinates, commodoreValue } from "./commodore-controls.js";
import { ENDED_ASK_CODES } from "./commodore-ask.js";
import { type CommodoreDecisionDock } from "./commodore-person-inbox.js";
import { CommodoreMentionGlyph } from "./commodore-glyphs.js";
import { changePastedMember, hasPastedMember, pastedMember, PastedMemberActions, type PastedMember } from "./taskforce/pasted-member.js";
import { canAppendReferences, CommodoreReferenceInput, EMPTY_REFERENCE_VALUE, outgoingReference, type CommodoreReference, type CommodoreReferenceInputHandle, type CommodoreReferenceInputProps } from "./commodore-reference-input.js";
import { clockTime, nextRoutineWord } from "./commodore-header.js";
import { CommodoreRoutines } from "./commodore-routines.js";
import {
  clearCommodore,
  commodoreLanguage,
  COMMODORE_INBOX_SECTION_ID,
  commodoreName,
  loadCommodore,
  messageCommodore,
  uploadCommodoreAttachment,
  discardCommodoreAttachment,
  noteCommodoreLanguage,
  readCommodore,
  readCommodoreExperiment,
  retryCommodore,
  retryCommodoreNewSession,
  skipCommodoreFailed,
  stopCommodore,
  saveCommodoreDescription,
  setCommodoreCommander,
  setCommodoreCoordinates,
  subscribeCommodore,
  subscribeCommodorePruned,
  useCommodore,
  commodoreTabOf,
  type CommodoreOutgoingReference,
  type CommodoreTab,
} from "./commodore-state.js";
import { subscribeCommodoreLifecycle } from "./commodore-delete-events.js";
import { getT, type CommodoreMessageKey } from "./i18n/index.js";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { getOptionalScreenStorage } from "../../../core/client/src/runtime/screen-runtime.js";
import { createServerBucket, getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { COMMANDER_PRESET } from "@fleet-console/protocol/features/objectives/shared/types";

type T = Translate<CommodoreMessageKey>;


/* ── Theater Inbox 섹션 ──────────────────────────────────────────────── */

const sectionStates = new Map<string, { readonly key: string; readonly state: TheaterInboxSectionState }>();
function cachedSectionState(slotKey: string, state: TheaterInboxSectionState): TheaterInboxSectionState {
  const key = `${state.availability}|${state.scope}|${state.disabledNote ?? ""}`;
  const hit = sectionStates.get(slotKey);
  if (hit?.key === key) return hit.state;
  sectionStates.set(slotKey, { key, state });
  return state;
}
function evictSectionStatesFor(theaterId: string): void {
  const prefix = `${theaterId}|`;
  for (const slotKey of [...sectionStates.keys()]) {
    if (slotKey.startsWith(prefix)) sectionStates.delete(slotKey);
  }
}

const COMMODORE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Inbox 주소가 가리키는 사령관 — 사령관 섹션의 주소는 사령관 UUID 다(사이드바 사령관 줄·사령관 대화가 그렇게 연다).
 * Theater 해시로 열린 Inbox 에는 사령관이 없다: 같은 폴더를 여러 사령관이 쓸 수 있으므로 주인을 거꾸로 찾지 않는다.
 */
function inboxCommodore(id: string | null | undefined): string | null {
  return id && COMMODORE_UUID.test(id) ? id : null;
}

/** 사령관의 지금 한 줄 — 옛 「사령관 기록」 시트 왼쪽 머리에 있던 그 말(자율 운영 · 다음 루틴 …). */
function commodoreStatusLine(t: T, commodoreId: string): string {
  const view = readCommodore(commodoreId).view;
  if (!view) return t("commodore.inbox.scope");
  const on = view.active;
  const run = view.run;
  return [
    on ? t("commodore.meta.autonomous") : t("commodore.meta.inactive"),
    nextRoutineWord(t, view),
    run.phase === "turn" ? t("commodore.meta.turn") : null,
    run.phase === "retrying" && run.nextWakeAt ? t("commodore.drawer.retryAt", { time: clockTime(run.nextWakeAt) }) : null,
    run.phase === "error" ? `${t("commodore.meta.error")}${run.reason ? ` · ${errorWord(t, run.reason)}` : ""}` : null,
  ].filter(Boolean).join(" · ");
}

/**
 * 없어진 「정보」 칸(옛 지시·기억 칸 포함) 주소가 가는 신경망 노드 — null 은 고르지 않은 요약이다. 설명·기억은 신경망이 맡는다.
 */
const RETIRED_INFO_PAGES: ReadonlyMap<string, string | null> = new Map([["info", null], ["directive", "desc"], ["memory", null]]);

/**
 * Theater Inbox 의 「사령관」 섹션 — 대화·루틴·설정. 시트 틀과 칸 목록은 호스트가, 본문은 여기가 그린다.
 * 실험 기능 「자율 운영」이 꺼져 있으면 섹션은 제목과 안내 한 줄만 남고 본문을 마운트하지 않는다(읽기·쓰기 없음).
 */
export const createCommodoreInboxSection = (renderConversation: (id: string, language: "en" | "ko") => ReactNode): TheaterInboxSectionDescriptor => ({
  id: COMMODORE_INBOX_SECTION_ID,
  title: (language, theaterId) => commodoreName(inboxCommodore(theaterId) ?? "", getT(language)),
  icon: () => <CommodoreMentionGlyph className="objectives-commodore-inbox-glyph" />,
  pages: [
    { id: "conversation", title: (language) => getT(language)("commodore.tabs.conversation"), layout: "fill" },
    { id: "routines", title: (language) => getT(language)("commodore.tabs.routines") },
    { id: "settings", title: (language) => getT(language)("commodore.tabs.settings"), applies: (language) => getT(language)("commodore.inbox.applies.settings") },
  ],
  read: (theater, language) => {
    const t = getT(language);
    const slotKey = `${theater.id}|${language}`;
    const experiment = readCommodoreExperiment();
    if (!experiment.known) return cachedSectionState(slotKey, { availability: "loading", scope: "" });
    if (!experiment.enabled) return cachedSectionState(slotKey, { availability: "disabled", scope: "", disabledNote: t("commodore.inbox.disabled") });
    const commodoreId = inboxCommodore(theater.id);
    if (!commodoreId) return cachedSectionState(slotKey, { availability: "disabled", scope: "", disabledNote: t("commodore.inbox.noCommodore") });
    return cachedSectionState(slotKey, { availability: "available", scope: commodoreStatusLine(t, commodoreId) });
  },
  subscribe: subscribeCommodore,
  render: (context) => {
    if (!context.pageId || context.pageId === "conversation") {
      const id = inboxCommodore(context.theater.id);
      return id && context.visible ? renderConversation(id, context.language) : null;
    }
    return <CommodoreInboxSection context={context} />;
  },
  // 대화 중심 화면에서 이 섹션을 여는 요청은 가운데 칸의 사령관 대화가 받는다 — 「활동」 칸은 그 대화의 오른쪽 사이드바가 대신한다.
  // 사령관 머리 착지는 이 칸을 연다. 주소가 사령관 UUID 가 아니면(Theater 해시) 대화를 세우지 않는다.
  // 「설정」 칸 요청은 대화 입력창의 설정 칸(작전 구역)이 받는다 — 대화 중심 화면의 오른쪽 사이드바에는 설정이 없다.
  // 없어진 「정보」 칸(옛 지시·기억 칸 포함) 주소는 그 대화의 신경망에서 해당 노드를 고른다.
  openConversation: ({ theater, pageId }) => {
    const retired = RETIRED_INFO_PAGES.get(pageId);
    if (pageId !== "conversation" && pageId !== "settings" && retired === undefined) return false;
    const commodoreId = inboxCommodore(theater.id);
    if (!commodoreId) return false;
    if (retired !== undefined) return openCommodoreMap(commodoreId, retired);
    return pageId === "settings" ? openCommodoreTheaterSettings(commodoreId) : openCommodoreConversation(commodoreId);
  },
});

function CommodoreInboxSection({ context }: { readonly context: TheaterInboxBodyContext }) {
  const { theater, language, pageId, visible } = context;
  const theaterId = theater.id;
  const commodoreId = inboxCommodore(theaterId);
  const t = getT(language);
  noteCommodoreLanguage(language);
  const tab: CommodoreTab = commodoreTabOf(pageId) ?? "routines";
  const { view } = useCommodore(commodoreId);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    if (!commodoreId) return;
    void loadCommodore(commodoreId);
  }, [commodoreId]);
  const run = view?.run;
  const fail = (error: unknown) => {
    const code = error instanceof Error ? error.message : "failed";
    if (ENDED_ASK_CODES.has(code)) { setFailure(errorWord(t, code)); return; }
    setFailure(code === "commodore_disabled" ? t("commodore.failed.disabled") : code === "commodore_inactive" ? t("commodore.failed.inactive") : t("commodore.failed", { code }));
  };

  return (
    <div className="objectives-commodore-inbox">
      {(run?.phase === "retrying" || run?.phase === "error") ? (
        <div className="objectives-commodore-retry">
          <span>{run.reason ? errorWord(t, run.reason) : t("commodore.meta.error")}</span>
          <button type="button" className="objectives-commodore-text-button" onClick={() => { if (!commodoreId) return; setFailure(null); void retryCommodore(commodoreId).catch(fail); }}>{t("commodore.drawer.retryNow")}</button>
          <button type="button" className="objectives-commodore-text-button" onClick={() => { if (!commodoreId) return; setFailure(null); void retryCommodoreNewSession(commodoreId).catch(fail); }}>{t("commodore.drawer.retryNewSession")}</button>
          {/* 대기 중인 실패 메시지가 있을 때만 — 대화를 지우지 않고 그 말만 빼고 이어 간다. */}
          {run.failedMessage ? <button type="button" className="objectives-commodore-text-button" onClick={() => { if (!commodoreId) return; setFailure(null); void skipCommodoreFailed(commodoreId).catch(fail); }}>{t("commodore.drawer.skipFailed")}</button> : null}
        </div>
      ) : null}
      <div className={`objectives-commodore-body is-${tab}`}>
        {tab === "routines" && visible ? <CommodoreRoutines commodoreId={commodoreId ?? ""} language={language} /> : null}
        {/* 설정 칸의 메뉴(모델 좌표)는 body 포털이라 숨김이 닿지 않는다 — 섹션이 가려지면 칸째 내려 메뉴를 닫는다.
            설정은 누르는 즉시 저장이라 내려도 잃는 입력이 없다. */}
        {tab === "settings" && view && visible ? <CommodoreSettings t={t} language={language} theaterId={commodoreId ?? ""} view={view} onFail={(error) => { fail(error); }} onClear={() => setFailure(null)} /> : null}
      </div>
      {failure ? <p className="objectives-commodore-failure" role="alert">{failure}</p> : null}
    </div>
  );
}

/* ── 설정 ─────────────────────────────────────────────────────────────── */

type CommodoreView = NonNullable<ReturnType<typeof useCommodore>["view"]>;

/** 「기본값 사용」 — 설정 줄 설명 끝의 글자 단추. 기본값을 쓰는 중이면 서지 않는다. */
function UseDefault({ t, onClick }: { readonly t: T; readonly onClick: () => void }) {
  return <> <button type="button" className="objectives-commodore-default" onClick={onClick}>{t("commodore.settings.useDefault")}</button></>;
}


/**
 * 설정 — Console 설정과 같은 줄(제목·설명·오른쪽 컨트롤). 모델·강도는 Console 공유 선택기 하나로 고른다(사령관은 Agent SDK
 * 로스터, 지휘관은 Agent CLI 로스터).
 */
export function CommodoreSettings({ t, theaterId, view, onFail, onClear }: { readonly t: T; readonly language: "en" | "ko"; readonly theaterId: string; readonly view: CommodoreView; readonly onFail: (error: unknown) => void; readonly onClear: () => void }) {
  const { state, defaults } = view;
  const modelOverridden = state.model !== undefined;
  const act = (work: () => Promise<void>) => { onClear(); void work().catch(onFail); };
  return (
    <div className="objectives-commodore-settings">
      <SettingsRow
        label={t("commodore.settings.model")}
        hint={<>{t("commodore.settings.modelHint")}{modelOverridden ? <UseDefault t={t} onClick={() => act(() => setCommodoreCoordinates(theaterId, null))} /> : null}</>}
      >
        <CommodoreCoordinateField
          t={t}
          target="agent"
          label={t("commodore.drawer.modelAria")}
          value={commodoreValue(state)}
          fallback={defaults}
          onChange={(next) => act(() => setCommodoreCoordinates(theaterId, commodoreCoordinates(state, defaults, next)))}
        />
      </SettingsRow>
      <div className="objectives-commodore-settings-divider" role="separator" />
      <SettingsRow
        label={t("commodore.settings.commander")}
        hint={t("commodore.settings.commanderHint")}
      >
        <CommodoreCoordinateField
          t={t}
          target="launch"
          label={t("commodore.settings.commanderAria")}
          value={commanderValue(state)}
          fallback={COMMANDER_PRESET}
          judgment={{ active: commanderByJudgment(state), onPick: () => act(() => setCommodoreCommander(theaterId, null)) }}
          onChange={(next) => act(() => setCommodoreCommander(theaterId, commanderCoordinates(state, next)))}
        />
      </SettingsRow>
      <div className="objectives-commodore-settings-divider" role="separator" />
      <CommodoreTheaters commodoreId={theaterId} />
    </div>
  );
}



/** 시트를 닫아도 남기는 입력. Theater마다 하나고, 전송·저장으로 비운 값은 지운다. */
interface SheetDraft {
  readonly description: string | null;
}
function sheetDraft(theaterId: string, server?: ServerStore | null): SheetDraft {
  return resolveDraftsBucket(server).sheetDrafts.get(theaterId) ?? { description: null };
}
function rememberSheetDraft(theaterId: string, patch: Partial<SheetDraft>, server?: ServerStore | null): void {
  const bucket = resolveDraftsBucket(server);
  const next = { ...sheetDraft(theaterId, server), ...patch };
  if (next.description === null) bucket.sheetDrafts.delete(theaterId);
  else bucket.sheetDrafts.set(theaterId, next);
}


/**
 * 사령관에게 말하기 — 채팅 화면의 입력과 같은 문법: 한 상자 안에 자라는 입력과 원형 전송, 초점이면 상자가 brass 로 선다.
 * 메시지와 /clear를 받는다. 서버가 전송을 거절하면 쓰던 초안은 그대로 둔다.
 * 다른 창에서 막 끈 경합은 서버가 거절하고(`commodore_inactive`) 초안은 지우지 않는다.
 */
function useClearConfirmation(theaterId: string, onFail: (error: unknown) => void, onClear: () => void) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 5_000);
    return () => clearTimeout(timer);
  }, [armed]);
  const request = async () => {
    if (working.current) return false;
    if (!armed) { setArmed(true); return false; }
    working.current = true; setBusy(true); setArmed(false); onClear();
    try { await clearCommodore(theaterId); return true; }
    catch (error) { onFail(error); return false; }
    finally { working.current = false; setBusy(false); }
  };
  return { armed, busy, request, arm: () => setArmed(true), disarm: () => setArmed(false) };
}

/** 글리프와 /clear 모두 키를 뗀 뒤의 두 번째 입력만 확정으로 받는다. */
function useReleasedKey() {
  const held = useRef<string | null>(null);
  return {
    down: (event: KeyboardEvent) => {
      if (event.key !== "Enter" && event.key !== " ") return true;
      if (event.repeat || held.current === event.key) { event.preventDefault(); return false; }
      held.current = event.key;
      return true;
    },
    up: () => { held.current = null; },
  };
}

/**
 * `caption` — 대화 중심 화면 머리 pill 안의 30px 원형 단추. 확인 상태에서는 같은 단추 안에 문구가 펼쳐진다.
 * `composer` — 메인 데스크톱 사령관 입력 캡슐 오른쪽의 원형 단추. 확인 상태에서는 coral 알약으로 펼쳐진다.
 * 기본은 시트 머리의 사각 단추다.
 */
export function CommodoreClearButton({ t, theaterId, variant = "sheet", onFail, onClear }: { readonly t: T; readonly theaterId: string; readonly variant?: "sheet" | "caption" | "composer"; readonly onFail: (error: unknown) => void; readonly onClear: () => void }) {
  const clear = useClearConfirmation(theaterId, onFail, onClear);
  const key = useReleasedKey();
  if (variant === "composer") {
    return <div className="objectives-commodore-clear-wrap is-composer">
      <CaptionTipHost label={t("commodore.clear.title")}>
        <button type="button" className={`fc-composer-circle objectives-commodore-composer-action objectives-commodore-clear-composer${clear.armed ? " is-armed" : ""}`} disabled={clear.busy} aria-label={t(clear.armed ? "commodore.clear.confirm" : "commodore.clear.title")} onPointerDown={(event) => { event.stopPropagation(); }} onClick={() => void clear.request()} onKeyDown={key.down} onKeyUp={key.up} onBlur={() => { key.up(); clear.disarm(); }}>
          <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m3 10 6-7 6 5-6 7H6zM9 15h6M6 7l6 5" /></svg>
          {clear.armed ? <span className="objectives-commodore-clear-confirm" role="status">{t("commodore.clear.confirm")}</span> : null}
        </button>
      </CaptionTipHost>
    </div>;
  }
  if (variant === "caption") {
    return <div className="objectives-commodore-clear-wrap is-caption">
      <CaptionTipHost label={t("commodore.clear.title")}>
        <button type="button" className={`fleet-caption-action${clear.armed ? " is-armed" : ""}`} disabled={clear.busy} aria-label={t(clear.armed ? "commodore.clear.confirm" : "commodore.clear.title")} onPointerDown={(event) => { event.stopPropagation(); }} onClick={() => void clear.request()} onKeyDown={key.down} onKeyUp={key.up} onBlur={() => { key.up(); clear.disarm(); }}>
          <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m3 10 6-7 6 5-6 7H6zM9 15h6M6 7l6 5" /></svg>
          {clear.armed ? <span className="objectives-commodore-clear-confirm" role="status">{t("commodore.clear.confirm")}</span> : null}
        </button>
      </CaptionTipHost>
    </div>;
  }
  return <div className="objectives-commodore-clear-wrap">
    {clear.armed ? <span className="objectives-commodore-clear-confirm" role="status">{t("commodore.clear.confirm")}</span> : null}
    <button type="button" className={`objectives-commodore-clear${clear.armed ? " is-armed" : ""}`} disabled={clear.busy} aria-label={t(clear.armed ? "commodore.clear.confirm" : "commodore.clear.title")} title={t("commodore.clear.hint")} onClick={() => void clear.request()} onKeyDown={key.down} onKeyUp={key.up} onBlur={() => { key.up(); clear.disarm(); }}>
      <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m3 10 6-7 6 5-6 7H6zM9 15h6M6 7l6 5" /></svg>
    </button>
  </div>;
}

interface CommodoreComposerDraft {
  readonly pasted?: PastedMember | null;
  /** 본문 — 지휘관 참조 토큰 자리마다 표식 글자 하나(`commodore-reference-input.tsx`). */
  readonly text: string;
  /** 본문 속 지휘관 참조 — 표식 글자가 나온 순서. */
  readonly references: readonly CommodoreReference[];
  readonly textRevision: number;
  readonly sending: boolean;
  /**
   * 입력창 위 안내 줄 — 사령관만의 거절(합계 8 MiB·참조). 그 밖 첨부 안내는 공유 스토어가 가진다.
   * `chromeDisconnected` 는 플릿 크롬 칩이 끊김으로 거절된 자리라 설정 → 브라우저 바로가기를 단다.
   */
  readonly budgetNotice: string | { readonly kind: "chromeDisconnected" } | null;
}

const CHROME_REFERENCE_NOTICE = { kind: "chromeDisconnected" } as const;

export const COMMODORE_DRAFTS_RETAIN_KEY = "commodore:drafts";

function createCommodoreDraft(server: ServerStore | null, theaterId: string, port?: ComposerAttachmentPort, limits?: ComposerAttachmentLimits) {
  const attachments = createComposerAttachments({
    upload: (file) => (port ? port.upload(file) : uploadCommodoreAttachment(file)),
    discard: (id) => (port ? port.discard(id) : discardCommodoreAttachment(id)),
  }, limits);
  const selectionMemory: NonNullable<CommodoreReferenceInputProps["selectionMemory"]> = { current: null };
  const key = "commodore:" + theaterId;
  // 동명이인 선택 대기만 복구한다. 후보는 저장된 명단 대신 방의 현재 멤버에서 다시 찾는다.
  const { pendingRecipient, text, references } = readConversationDraft(server, key);
  const pending = pendingRecipient ? { name: pendingRecipient, selected: null, plain: false } : null;
  let current: CommodoreComposerDraft = {
    text, references, textRevision: 0, sending: false, budgetNotice: null,
    pasted: pending && hasPastedMember({ text, references }, pending) ? pending : null,
  };
  const listeners = new Set<() => void>();
  const unsubscribe = server?.conversations?.onReset(() => {
    selectionMemory.current = null;
    current = { text: "", references: [], textRevision: current.textRevision + 1, sending: false, budgetNotice: null };
    for (const listener of listeners) listener();
  });
  return {
    unsubscribe,
    attachments,
    selectionMemory,
    /** 다른 표면(파일 문서)이 붙인 인용 칩 — 보낼 때 문면 끝 줄로 합성된다. */
    quotes: createComposerQuotes(),
    read: () => current,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    update: (patch: Partial<CommodoreComposerDraft>) => {
      if (patch.text !== undefined) selectionMemory.current = null;
      current = { ...current, ...patch };
      if (current.pasted && patch.text !== undefined && !hasPastedMember(current, current.pasted)) {
        current = { ...current, pasted: null };
      }
      if (patch.text !== undefined || patch.references !== undefined || patch.pasted !== undefined) {
        const paste = current.pasted;
        const pending = paste && !paste.selected && !paste.plain && hasPastedMember(current, paste);
        saveConversationDraft(server, key, {
          text: current.text, references: current.references,
          ...(pending ? { pendingRecipient: paste.name } : {}),
        });
      }
      for (const listener of listeners) listener();
    },
  };
}

type CommodoreDraftStore = ReturnType<typeof createCommodoreDraft>;

function ScreenshotTabAction({ draft, theaterId, source, itemKey, t }: {
  readonly draft: CommodoreDraftStore;
  readonly theaterId: string;
  readonly source: CapturedTab;
  readonly itemKey: string;
  readonly t: T;
}) {
  const title = useScreenshotTab(source, theaterId);
  const current = useSyncExternalStore(draft.subscribe, draft.read, draft.read);
  const [checking, setChecking] = useState(false);
  const [stale, setStale] = useState(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  if (title === null || stale || current.sending) return null;
  const ref: CommodoreReference = {
    kind: "tab", id: source.tabId, sourceDocumentId: source.documentId,
    title: title || composerT(commodoreLanguage())("composer.deck.browser"),
  };
  if (!canAppendReferences([...current.references, ref])) return null;
  const add = async () => {
    if (checking) return;
    setChecking(true);
    const confirmed = await confirmScreenshotTab(source, theaterId);
    if (!mounted.current) return;
    setChecking(false);
    if (!confirmed) { setStale(true); return; }
    const viewer = getUnifiedViewerState();
    if (!viewer || viewer.items[viewer.activeIndex]?.id !== itemKey) return;
    if (!draft.attachments.read().items.some((item) => item.key === itemKey && !item.uploading)) return;
    const latest = draft.read();
    const references = [...latest.references, ref];
    if (latest.sending || !canAppendReferences(references)) return;
    const space = latest.text && !/\s$/u.test(latest.text) ? " " : "";
    draft.update({
      text: latest.text + space + CONVERSATION_REFERENCE_MARK + " ",
      references,
      textRevision: latest.textRevision + 1,
      budgetNotice: null,
    });
    closeUnifiedViewer();
  };
  return <button type="button" title={ref.title} disabled={checking} onClick={() => { void add(); }}>
    {t("commodore.draft.addSourceTab")}
  </button>;
}

interface CommodoreDraftsBucket {
  readonly server: ServerStore | null;
  readonly drafts: Map<string, CommodoreDraftStore>;
  readonly sheetDrafts: Map<string, SheetDraft>;
  readonly focusListeners: Map<string, Set<() => void>>;
  readonly pendingFocus: Set<string>;
  readonly inbox: Map<string, File[]>;
  readonly inboxListeners: Map<string, Set<() => void>>;
}

const draftsDisposedListeners = new Set<(theaterIds: readonly string[], server: ServerStore | null) => void>();

/** 사령관/TF 초안이 정리될 때 외부 첨부 페이로드(예: TF 로컬 이미지 캐시)도 함께 비울 수 있게 알린다. */
export function subscribeCommodoreDraftsDisposed(
  listener: (theaterIds: readonly string[], server: ServerStore | null) => void,
): () => void {
  draftsDisposedListeners.add(listener);
  return () => { draftsDisposedListeners.delete(listener); };
}

function createCommodoreDraftsBucket(server: ServerStore | null): CommodoreDraftsBucket {
  return {
    server,
    drafts: new Map(),
    sheetDrafts: new Map(),
    focusListeners: new Map(),
    pendingFocus: new Set(),
    inbox: new Map(),
    inboxListeners: new Map(),
  };
}

function disposeCommodoreDraftsBucket(bucket: CommodoreDraftsBucket): void {
  const disposedIds = [...bucket.drafts.keys()];
  for (const draft of bucket.drafts.values()) {
    draft.attachments.dispose({ remoteDiscard: false });
  }
  bucket.drafts.clear();
  bucket.sheetDrafts.clear();
  bucket.focusListeners.clear();
  bucket.pendingFocus.clear();
  bucket.inbox.clear();
  bucket.inboxListeners.clear();
  if (disposedIds.length > 0) {
    for (const listener of [...draftsDisposedListeners]) listener(disposedIds, bucket.server);
  }
}

const draftsBuckets = createServerBucket<CommodoreDraftsBucket>({
  key: COMMODORE_DRAFTS_RETAIN_KEY,
  create: (server) => createCommodoreDraftsBucket(server),
  dispose: disposeCommodoreDraftsBucket,
});

/** 삭제·정리된 사령관 또는 TF의 입력 초안과 미리보기 blob URL을 즉시 회수한다. */
export function disposeCommodoreDraft(theaterId: string, server?: ServerStore | null): void {
  evictSectionStatesFor(theaterId);
  const resolvedServer = server !== undefined ? server : getActiveServer();
  resolvedServer?.conversations?.saveDraft("commodore:" + theaterId, null);
  const bucket = draftsBuckets.peek(resolvedServer);
  if (!bucket) return;
  const draft = bucket.drafts.get(theaterId);
  if (draft) {
    draft.attachments.dispose({ remoteDiscard: false });
    draft.unsubscribe?.();
    bucket.drafts.delete(theaterId);
  }
  bucket.sheetDrafts.delete(theaterId);
  bucket.focusListeners.delete(theaterId);
  bucket.pendingFocus.delete(theaterId);
  bucket.inbox.delete(theaterId);
  bucket.inboxListeners.delete(theaterId);
  if (draft) {
    for (const listener of [...draftsDisposedListeners]) listener([theaterId], resolvedServer);
  }
}

subscribeCommodorePruned((commodoreId, server) => {
  disposeCommodoreDraft(commodoreId, server);
});

subscribeCommodoreLifecycle((event) => {
  if (event.op !== "removed") return;
  disposeCommodoreDraft(event.commodoreId);
  for (const theaterId of event.theaterIds) disposeCommodoreDraft(theaterId);
});

/** 서버별 사령관 입력 초안·수신함 저장소(`ServerStore.retain("commodore:drafts")`). 서버 전환 뒤 돌아와도 작성 중 글·첨부가 유지된다. */
function resolveDraftsBucket(target?: ServerStore | null): CommodoreDraftsBucket {
  return draftsBuckets.current(target);
}

function commodoreDraft(
  theaterId: string,
  port?: ComposerAttachmentPort,
  limits?: ComposerAttachmentLimits,
  server?: ServerStore | null,
): CommodoreDraftStore {
  const bucket = resolveDraftsBucket(server);
  let draft = bucket.drafts.get(theaterId);
  if (!draft) { draft = createCommodoreDraft(bucket.server, theaterId, port, limits); bucket.drafts.set(theaterId, draft); }
  return draft;
}

function subscribeCommodoreDraftFocus(
  theaterId: string,
  listener: () => void,
  server?: ServerStore | null,
): () => void {
  const bucket = resolveDraftsBucket(server);
  const set = bucket.focusListeners.get(theaterId) ?? new Set<() => void>();
  set.add(listener);
  bucket.focusListeners.set(theaterId, set);
  return () => { set.delete(listener); if (set.size === 0) bucket.focusListeners.delete(theaterId); };
}

function consumePendingCommodoreDraftFocus(theaterId: string, server?: ServerStore | null): boolean {
  const bucket = resolveDraftsBucket(server);
  return bucket.pendingFocus.delete(theaterId);
}

/**
 * 사령관 입력창에 초안 텍스트를 채우고(전송하지 않음) 데스크톱 입력창에 초점을 옮긴다.
 * `preserveExisting`이 켜져 있고 기존 초안(글·참조)이 비어 있지 않으면 기존 글·참조를 유지한 채 빈 줄 뒤에 이어 붙인다.
 * 입력창이 아직 마운트되지 않았으면(지도 모드에서 채팅으로 돌아오는 중 등) 마운트 직후 초점만 한 번 예약한다.
 */
export function fillCommodoreComposerDraft(
  theaterId: string,
  text: string,
  options?: { readonly preserveExisting?: boolean | undefined },
): void {
  const bucket = resolveDraftsBucket();
  let draft = bucket.drafts.get(theaterId);
  if (!draft) { draft = createCommodoreDraft(bucket.server, theaterId); bucket.drafts.set(theaterId, draft); }
  const current = draft.read();
  const hasExistingText = current.text.trim().length > 0;
  const preserve = options?.preserveExisting === true && (hasExistingText || current.references.length > 0);
  const nextText = preserve && hasExistingText
    ? (current.text.includes(text) ? current.text : `${current.text.trimEnd()}\n\n${text}`)
    : text;
  draft.update({
    text: nextText,
    references: preserve ? current.references : [],
    textRevision: current.textRevision + 1,
    budgetNotice: null,
  });
  const listeners = bucket.focusListeners.get(theaterId);
  if (listeners && listeners.size > 0) {
    for (const listener of listeners) listener();
  } else {
    bucket.pendingFocus.add(theaterId);
  }
}

/** 첨부·인용을 제외한 대화 초안의 평문만 읽는다. */
export function useCommodoreComposerText(commodoreId: string): string {
  const server = useOptionalActiveServerStore() ?? getActiveServer();
  const draft = commodoreDraft(commodoreId, undefined, undefined, server);
  const { text, references } = useSyncExternalStore(draft.subscribe, draft.read, draft.read);
  return referencePlainText(text, references.map(({ id, title, kind }) => ({ id, label: kind === "tab" ? "Fleet Browser" : title })));
}

/** 조합 중 미뤄 둔 글까지 먼저 내보낸 뒤 사령관 입력창의 평문 초안을 읽는다. */
export function readFlushedCommodoreComposerText(commodoreId: string, server?: ServerStore | null): string {
  const registered = readRegisteredComposerText(commodoreId);
  if (registered !== null) return registered;
  const draft = commodoreDraft(commodoreId, undefined, undefined, server ?? getActiveServer());
  const { text, references } = draft.read();
  return referencePlainText(text, references.map(({ id, title, kind }) => ({ id, label: kind === "tab" ? "Fleet Browser" : title })));
}

/** 사령관 입력창에 전송 전 작성 중인 초안(본문·첨부·인용)이 있는지 반환한다. */
export function hasCommodoreComposerDraft(theaterId: string, server?: ServerStore | null): boolean {
  if (!theaterId) return false;
  const draft = resolveDraftsBucket(server).drafts.get(theaterId);
  if (!draft) return false;
  return (
    draft.read().text.trim().length > 0
    || draft.attachments.read().items.length > 0
    || draft.quotes.read().length > 0
  );
}

/** 사령관 입력창 초안(본문·첨부·인용) 변경을 구독한다. */
export function subscribeCommodoreComposerDraft(
  theaterId: string,
  listener: () => void,
  server?: ServerStore | null,
): () => void {
  if (!theaterId) return () => undefined;
  const draft = commodoreDraft(theaterId, undefined, undefined, server);
  const offDraft = draft.subscribe(listener);
  const offAttachments = draft.attachments.subscribe(listener);
  const offQuotes = draft.quotes.subscribe(listener);
  return () => {
    offDraft();
    offAttachments();
    offQuotes();
  };
}

/**
 * 사령관 입력창 수신함 — 대화 옆 칸의 플릿 브라우저가 맡긴 주석·스크린샷. 입력창이 서 있고 받을 수 있으면 곧장 붙여넣기와 같은 길
 * (업로드 → 칩)로 세우고, 아니면 받을 수 있게 될 때 꺼낸다. 보내지는 않는다 — 발사는 언제나 사람의 Enter 다.
 */
export function attachToCommodoreComposer(theaterId: string, files: readonly File[]): void {
  if (files.length === 0) return;
  const bucket = resolveDraftsBucket();
  bucket.inbox.set(theaterId, [...(bucket.inbox.get(theaterId) ?? []), ...files]);
  for (const listener of bucket.inboxListeners.get(theaterId) ?? []) listener();
}
function drainCommodoreInbox(theaterId: string, server?: ServerStore | null): File[] {
  const bucket = resolveDraftsBucket(server);
  const files = bucket.inbox.get(theaterId) ?? [];
  bucket.inbox.delete(theaterId);
  return files;
}
function subscribeCommodoreInbox(
  theaterId: string,
  listener: () => void,
  server?: ServerStore | null,
): () => void {
  const bucket = resolveDraftsBucket(server);
  const set = bucket.inboxListeners.get(theaterId) ?? new Set<() => void>();
  set.add(listener);
  bucket.inboxListeners.set(theaterId, set);
  return () => { set.delete(listener); if (set.size === 0) bucket.inboxListeners.delete(theaterId); };
}

interface CommodoreComposerProps {
  readonly t: T;
  readonly theaterId: string;
  readonly active: boolean;
  readonly running?: boolean;
  /**
   * 결정 한 줄의 조각 — 입력 셸이 입력창과 함께 세운다.
   * 한 줄은 위 요약 줄 자리에, 펼친 내용은 그 위에 선다. 대화 독이 조각을 세우는 표면은 이 값을 주지 않는다.
   */
  readonly decisionDock?: CommodoreDecisionDock | null;
  /**
   * 데스크톱 대화 — 결정 조각을 입력 캡슐과 한 몸(입력 셸)으로 세운다. 결정 칸은 캡슐 바로 위에서 캡슐과 같은 면·테두리를 쓰고,
   * 둘 사이는 헤어라인 하나로만 나뉜다. 안내 줄·CLI 상태 줄은 셸 위에 선다. 거짓이면 지금처럼 조각이 입력창 위 독 흐름에 선다.
   */
  readonly decisionShell?: boolean;
  readonly placeholder?: string;
  readonly onFail: (error: unknown) => void;
  readonly onClear: () => void;
  /** 표면 구분 — 태스크포스는 파일 제안·인용·사령관 `/clear` 로컬 분기를 상속하지 않는다. */
  readonly surface?: "commodore" | "taskforce";
  /** TaskForce 등 사령관 1:1이 아닌 표면이 공용 캡슐을 그대로 쓸 때의 확장점. 없으면 기존 사령관 길이다. */
  readonly allowedCommodoreIds?: readonly string[];
  readonly attachmentPort?: ComposerAttachmentPort;
  readonly attachmentLimits?: ComposerAttachmentLimits;
  /** 입력란의 접근성 이름 — 없으면 사령관에게 보내는 말로 읽힌다(TaskForce처럼 다른 대상에 쓸 때 넘긴다). */
  readonly ariaLabel?: string;
  /**
   * 사령관 1:1 대화의 CLI 문(C1) — 입력창 위 상태 줄을 세우고, CLI가 없거나 로그인이 없으면 보내기를 막는다.
   * TaskForce·Theater Inbox의 같은 캡슐은 넘기지 않는다(그 표면은 이번 범위 밖).
   */
  readonly cliGate?: boolean;
  readonly cliModel?: string;
  /** 대화의 최신 실패가 CLI 원인이면 그 원인 — 새로 바뀔 때 C1 상태 줄을 다시 읽는다. */
  readonly cliFailure?: "missing" | "signedout" | null;
  readonly sender?: (input: { readonly clientSendId?: string; readonly text: string; readonly attachmentIds: readonly string[]; readonly references: readonly CommodoreOutgoingReference[] }) => Promise<void | { readonly entryId: string }>;
  /**
   * 초안 저장·포커스·수신함·메뉴 ID를 사령관 1:1 대화(`theaterId`)와 분리할 때 쓰는 선택 키(예: `card:<objectiveId>`, `board:<commodoreId>`).
   * 지정하면 전역 `registerComposerDraft`를 덮어쓰지 않고, 아바타 톤·`@` 참조 후보는 그대로 `theaterId`를 따른다.
   */
  readonly draftKey?: string;
  /** 메인 데스크톱 사령관·태스크포스 대화에서 전송 버튼 왼쪽에 꽂는 보조 동작(기록 지우기는 사령관만). */
  readonly trailingActions?: ReactNode;
  /**
   * 캡슐 안 맨 위(인용·첨부 줄 앞)에 꽂는 선택 트레이 — 태스크포스의 수신자·새 답변 이동·활성 대체 표시가 쓴다.
   * 트레이는 스스로 `fc-composer-top-tray` 뿌리를 그리고, 보일 것이 없으면 아무것도 그리지 않아 캡슐이 원래 모양 그대로 남는다.
   */
  readonly topSlot?: (references: readonly CommodoreOutgoingReference[], action: ReactNode, pendingName?: string) => { readonly tray: ReactNode; readonly sendTitle: string };
}

export function CommodoreComposer(props: CommodoreComposerProps) {
  const activeServer = useOptionalActiveServerStore() ?? getActiveServer();
  // Theater·활성 서버가 바뀌면 /clear 확인·메뉴·조합 상태도 새 대화의 것이 된다. 초안만 서버별 외부 메모리에서 복원한다.
  return <CommodoreComposerBody key={`${activeServer?.id ?? ""}:${props.draftKey ?? props.theaterId}`} server={activeServer} {...props} />;
}

/**
 * 캡슐은 지휘관 대화 입력창(그룹 입력창)과 같은 부품이다 — 왼쪽 「+」 원, 가운데 입력, 오른쪽 요약·보내기 원, 캡슐 맨 위 첨부 줄,
 * 입력창 위 한 줄 안내. 외형·첨부 문구는 SDK(`Execution composer primitives`)가 한 벌로 가진다. 「+」 메뉴의 둘째 행만 사령관의 것
 * (「지휘관 참조」)이다.
 */
function CommodoreComposerBody({ server, t, theaterId, draftKey, active, running = false, decisionDock, decisionShell = false, placeholder, onFail, onClear, surface: surfaceProp, allowedCommodoreIds, attachmentPort, attachmentLimits, sender, ariaLabel, cliGate = false, cliModel, cliFailure = null, trailingActions, topSlot }: CommodoreComposerProps & { readonly server: ServerStore | null }) {
  const origin = useTaskforceOrigin();
  const isTaskforce = surfaceProp === "taskforce" || allowedCommodoreIds !== undefined;
  const storageKey = draftKey ?? theaterId;
  const avatarAccent = useAvatarAccent(isTaskforce ? null : commodoreAvatarKey(theaterId));
  const accent = isTaskforce ? taskforceAccent : avatarAccent;
  const ct = composerT(commodoreLanguage());
  const draft = commodoreDraft(storageKey, attachmentPort, attachmentLimits, server);
  const delivery = useMessageDelivery(sender || isTaskforce ? null : "commodore:" + storageKey);
  const { text, references, sending: draftSending, budgetNotice, pasted } = useSyncExternalStore(draft.subscribe, draft.read, draft.read);
  const sending = draftSending || !!delivery?.busy;
  // CLI 문은 사령관 1:1 대화만 세운다 — TaskForce·Inbox의 같은 캡슐은 이번 범위 밖이다.
  const cli = useCommodoreCliStatus(theaterId, cliGate, cliFailure, cliModel);
  const cliBlocked = cliGate && cliGateBlocks(cli.status);
  const attachmentSnap = useComposerAttachmentSnapshot(draft.attachments);
  const attachments = attachmentSnap.items;
  const quotes = useComposerQuotes(draft.quotes);
  const value = useMemo(() => ({ text, references }), [text, references]);
  const setValue = (next: { readonly text: string; readonly references: readonly CommodoreReference[] }) => {
    const previous = draft.read();
    // 문면 편집으로 토큰이 다시 만들어져도 같은 참조의 문서 확인 조건은 초안 안에서만 이어 간다.
    const references = next.references.map((ref) => {
      if (ref.kind !== "tab") return ref;
      const captured = previous.references.find((old) => old.kind === "tab" && old.id === ref.id && old.sourceDocumentId);
      return captured ?? ref;
    });
    draft.update({ text: next.text, references, textRevision: previous.textRevision + 1 });
  };
  const restoreDraft = (value: DeliveryDraft) => {
    const { text, references } = restoreConversationDraft(value);
    draft.update({ text, references, textRevision: draft.read().textRevision + 1 });
  };
  const deliveryEditor = {
    read: () => captureConversationDraft(draft.read()),
    write: restoreDraft,
    attachments: draft.attachments,
    quotes: draft.quotes,
  };
  const setSending = (value: boolean) => draft.update({ sending: value });
  const setBudgetNotice = (value: CommodoreComposerDraft["budgetNotice"]) => draft.update({ budgetNotice: value });
  const openChromeSettings = useOpenFleetChromeSettings();
  const composing = useRef(false);
  const inputRef = useRef<CommodoreReferenceInputHandle | null>(null);
  const capsuleRef = useRef<HTMLDivElement>(null);
  const beginSend = useContext(SentBubbleContext);

  // 결정 한 줄의 「범위 넓히기」가 이 입력창의 글을 한마디로 가져간다 — 읽기·비우기·초점의 손잡이만 맡긴다.
  useEffect(() => {
    if (draftKey !== undefined) return;
    return registerComposerDraft(theaterId, {
      read: () => {
        inputRef.current?.flush();
        const current = draft.read();
        return { text: referencePlainText(current.text, current.references.map(({ id, title, kind }) => ({ id, label: kind === "tab" ? "Fleet Browser" : title }))), revision: current.textRevision, sending: current.sending };
      },
      clear: (revision) => {
        if (draft.read().textRevision === revision) {
          draft.update({ text: "", references: [] });
          inputRef.current?.finishComposition(EMPTY_REFERENCE_VALUE);
        }
      },
      focus: () => inputRef.current?.focus({ preventScroll: true }),
      reserve: (on) => draft.update({ sending: on }),
    });
  }, [draftKey, theaterId, draft]);
  const clear = useClearConfirmation(theaterId, onFail, onClear);
  const clearKey = useReleasedKey();
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [stopping, setStopping] = useState(false);
  const stop = () => {
    if (!running || stopping) return;
    onClear();
    setStopping(true);
    void stopCommodore(theaterId).catch((error) => { if (mounted.current) onFail(error); }).finally(() => { if (mounted.current) setStopping(false); });
  };
  const fileRef = useRef<HTMLInputElement | null>(null);
  const usable = active;
  const surface = useConversationSurface();
  const handledFocus = useRef(0);
  const focusRequest = surface?.params.focusComposer === true && (
    (surface.surfaceId === "commodore" && surface.params.commodoreId === theaterId && !surface.params.readOnly)
    || (surface.surfaceId === "taskforce" && surface.params.taskforceId === theaterId)
  ) ? surface.nonce : 0;
  // 데이터가 늦게 와서 컴포저가 뒤늦게 서도 선택 요청을 소비한다. 같은 요청으로 초안을 다시 그릴 때는 포커스를 빼앗지 않는다.
  useLayoutEffect(() => {
    if (!focusRequest || handledFocus.current === focusRequest || sending || clear.busy || !inputRef.current) return;
    inputRef.current.focus({ preventScroll: true });
    handledFocus.current = focusRequest;
  }, [focusRequest, sending, clear.busy]);
  useRegisterStageComposer({
    hasDraftText: () => draft.read().text.trim().length > 0,
    focus: () => {
      if (sending || clear.busy) return false;
      const element = inputRef.current?.getElement() ?? null;
      if (!focusComposerDomElement(element)) return false;
      inputRef.current?.focus({ preventScroll: true });
      return true;
    },
    isFocused: () => {
      const element = inputRef.current?.getElement() ?? null;
      return element !== null && element.ownerDocument.activeElement === element;
    },
    contains: (node) => {
      const element = inputRef.current?.getElement() ?? null;
      return element !== null && node !== null && element.contains(node);
    },
  });
  const finishSentDraft = (sentKeys: readonly string[], sentRevision: number, discardSent: boolean, sentQuoteKeys: readonly string[] = []) => {
    const current = draft.read();
    draft.attachments.releaseSent(sentKeys, discardSent);
    draft.quotes.releaseSent(sentQuoteKeys);
    if (current.textRevision === sentRevision) {
      draft.update({ text: "", references: [] });
      inputRef.current?.finishComposition(EMPTY_REFERENCE_VALUE);
    }
  };
  const addFiles = (files: readonly File[]) => {
    if (!usable || draft.read().sending || clear.busy) return;
    setBudgetNotice(null);
    draft.attachments.add(files, (file) => file.name.trim().length > 0 ? file.name : ct("composer.attach.pasted"));
  };
  // 수신함 — 받을 수 있을 때만 꺼낸다(잠긴 동안 맡겨진 것은 풀리면 선다). 최신 판정을 읽도록 ref 로 잇는다.
  const takeInbox = useRef<() => void>(() => undefined);
  takeInbox.current = () => {
    if (!usable || draft.read().sending || clear.busy) return;
    const files = drainCommodoreInbox(storageKey, server);
    if (files.length === 0) return;
    addFiles(files);
    inputRef.current?.focus();
  };
  useEffect(() => subscribeCommodoreInbox(storageKey, () => takeInbox.current(), server), [storageKey, server]);
  useEffect(() => subscribeCommodoreDraftFocus(storageKey, () => {
    window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
  }, server), [storageKey, server]);
  useEffect(() => {
    if (!consumePendingCommodoreDraftFocus(storageKey, server)) return;
    const raf = window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    return () => { window.cancelAnimationFrame(raf); };
  }, [storageKey, server]);
  // 다른 표면이 인용을 붙이면 커서가 이 입력창으로 온다. 처음 서는 순간의 기존 칩은 초점을 가져가지 않는다.
  const quoteCount = useRef(quotes.length);
  useEffect(() => {
    if (quotes.length > quoteCount.current) inputRef.current?.focus();
    quoteCount.current = quotes.length;
  }, [quotes.length]);
  useEffect(() => { takeInbox.current(); }, [usable, sending, clear.busy]);
  const uploading = attachments.some((item) => item.uploading);
  // /clear 는 사령관 입력창만의 길이다 — 태스크포스에서는 사령관 /clear 로컬 분기를 상속하지 않는다.
  const isClear = !isTaskforce && text.trim() === "/clear";
  const pendingName = pasted && !pasted.selected && !pasted.plain ? pasted.name : undefined;
  const armed = !pendingName && (usable || isClear) && (!!text.trim() || (!isClear && quotes.length > 0)) && !sending && !clear.busy && !uploading && !cliBlocked;
  // 그룹 채팅 입력창(`group-composer.tsx`)처럼 턴 진행 중이고 보낼 내용(글·첨부·인용)이 없을 때만 한 자리 버튼을 정지로 바꾼다.
  const stopMode = running && !text.trim() && attachments.length === 0 && quotes.length === 0 && !sending && !clear.busy;
  const attachQuoteFromClipboard = () => {
    if (isTaskforce || !usable || draft.read().sending || clear.busy) return;
    const readClipboard = typeof navigator !== "undefined" ? navigator.clipboard?.readText?.bind(navigator.clipboard) : undefined;
    if (readClipboard) {
      void readClipboard().then((clipText) => {
        const trimmed = clipText.trim();
        if (trimmed) {
          draft.quotes.add({ kind: "comment", excerpt: trimmed, source: { label: ct("composer.quote.clipboard") } });
        } else {
          const current = draft.read();
          const prefix = current.text.length === 0 || current.text.endsWith("\n") ? "> " : "\n> ";
          setValue({ text: `${current.text}${prefix}`, references: current.references });
        }
        inputRef.current?.focus({ preventScroll: true });
      }).catch(() => {
        const current = draft.read();
        const prefix = current.text.length === 0 || current.text.endsWith("\n") ? "> " : "\n> ";
        setValue({ text: `${current.text}${prefix}`, references: current.references });
        inputRef.current?.focus({ preventScroll: true });
      });
    } else {
      const current = draft.read();
      const prefix = current.text.length === 0 || current.text.endsWith("\n") ? "> " : "\n> ";
      setValue({ text: `${current.text}${prefix}`, references: current.references });
      inputRef.current?.focus({ preventScroll: true });
    }
  };
  const send = () => {
    if (draft.read().sending || delivery?.busy || uploading || clear.busy) return;
    inputRef.current?.flush();
    const sent = draft.read();
    if (sent.pasted && !sent.pasted.selected && !sent.pasted.plain) return;
    const typed = sent.text.trim();
    const sentQuotes = draft.quotes.read();
    // 인용은 문면 끝 줄로 합성된다 — 사령관 기록은 그 줄을 떼어 칩으로 세운다(`commodore-chat.ts`).
    const message = composeQuotedPrompt(typed, composerQuoteValues(sentQuotes)).trim();
    const sentItems = draft.attachments.read().items;
    const sentKeys = sentItems.map((item) => item.key);
    const clearRequested = !isTaskforce && typed === "/clear";
    if (clearRequested) {
      if (clear.armed) setSending(true);
      void clear.request().then((cleared) => { if (cleared) finishSentDraft(sentKeys, sent.textRevision, true); }).finally(() => setSending(false));
      return;
    }
    if (!usable || !message) return;
    // CLI가 없거나 로그인이 없으면 초안만 남긴다 — 상태 줄이 이유와 해결 동선을 이미 말한다.
    if (cliBlocked) return;
    // 모바일은 실제 행이 오면 바로 표시한다. 접수 응답 유실로 비행이 취소되면 끝 따라가기도 풀린다.
    const animateOnEcho = !!delivery && !!capsuleRef.current?.closest(".mobile-console");
    const { clientSendId, finish } = beginSend(capsuleRef.current, animateOnEcho);
    onClear(); setBudgetNotice(null);
    setSending(true);
    const ids = draft.attachments.ids();
    const outgoingReferences = sent.references.map(outgoingReference);
    const original = { ...captureConversationDraft(sent), quotes: composerQuoteValues(sentQuotes) };
    const parked = delivery?.begin(original);
    if (parked) {
      restoreDraft(parked);
      inputRef.current?.finishComposition(restoreConversationDraft(parked));
    } else if (delivery) {
      draft.update({ text: "", references: [], textRevision: sent.textRevision + 1 });
      inputRef.current?.finishComposition(EMPTY_REFERENCE_VALUE);
    } else {
      inputRef.current?.finishComposition();
    }
    const deliver = sender ? sender({ text: message, attachmentIds: ids, references: outgoingReferences, clientSendId }) : messageCommodore(theaterId, message, ids, outgoingReferences, { clientSendId, delivery });
    void deliver.then((receipt) => {
      finishSentDraft(sentKeys, sent.textRevision, false, sentQuotes.map((quote) => quote.key));
      finish(mounted.current && receipt ? receipt.entryId : undefined);
    }).catch((error) => {
      finish();
      if (error instanceof DeliveryRejected) {
        return delivery?.recoverChips(deliveryEditor, sentKeys, sentQuotes.map(quote => quote.key));
      }
      if (error instanceof DeliveryReturned) {
        if (!draft.read().text) draft.update({ text: sent.text, references: sent.references });
        else delivery?.keepRejected(original);
        return;
      }
      if (error instanceof DeliveryDismissed) {
        draft.attachments.releaseSent(sentKeys);
        draft.quotes.releaseSent(sentQuotes.map(quote => quote.key));
        return;
      }
      if (delivery && sent.text) {
        if (draft.read().textRevision === sent.textRevision + 1) draft.update({ text: sent.text, references: sent.references, textRevision: sent.textRevision + 2 });
        else delivery.keepRejected(original);
      }
      if (draft.attachments.noteSendFailure(error, ids) === "expired") return;
      if (error instanceof Error && error.message === "attachment_budget_exceeded") setBudgetNotice(ct("composer.attach.commodoreBudget"));
      else if (error instanceof Error && (error.message === "invalid_context_reference" || error.message === CHROME_DISCONNECTED_CODE)) {
        // 크롬 칩이 끊김으로 거절됐으면 일반 참조 안내 대신 크롬 전용 안내와 설정 바로가기를 단다.
        return isChromeSendFailure(error.message, outgoingReferences, server).then((chrome) => {
          setBudgetNotice(chrome ? CHROME_REFERENCE_NOTICE : ct("composer.deck.invalidReference"));
        });
      }
      else if (mounted.current) onFail(error);
      return undefined;
    }).finally(() => {
      setSending(false);
      if (mounted.current) inputRef.current?.focus({ preventScroll: true });
    });
  };
  const choosePastedMember = (id: string | null) => {
    inputRef.current?.flush();
    const current = draft.read();
    if (!pasted || current.pasted !== pasted || current.sending) return;
    if (!id && !pasted.selected) {
      draft.update({ pasted: { ...pasted, plain: !pasted.plain } });
      return;
    }
    const next = changePastedMember(current, pasted, id);
    if (next === current || !canAppendReferences(next.references)) return;
    draft.update({ ...next, pasted: { ...pasted, selected: id, plain: !id }, textRevision: current.textRevision + 1 });
    inputRef.current?.focus({ preventScroll: true });
  };
  const action = pasted && allowedCommodoreIds
    ? <PastedMemberActions paste={pasted} members={allowedCommodoreIds} language={commodoreLanguage() ?? "en"} hasRecipients={references.some((item) => item.kind === "commodore")} choose={choosePastedMember} />
    : null;
  const preview = topSlot?.(references.map(outgoingReference), action, pendingName);
  const capsule = (
    <div ref={capsuleRef} className={`fc-composer-capsule objectives-commodore-composer${active ? "" : " is-inactive"}${attachments.length ? " has-attachments" : ""}${cliBlocked ? " is-cli-blocked" : ""}`} style={accent} onClick={(event) => { if (event.target === event.currentTarget) inputRef.current?.focus(); }}>
      {preview?.tray}
      <ComposerQuoteTray store={draft.quotes} t={ct} disabled={sending || clear.busy} onDone={() => inputRef.current?.focus()} />
      <ComposerAttachmentTray
        store={draft.attachments}
        t={ct}
        disabled={sending || clear.busy}
        previewAction={(item) => {
          if (isTaskforce || draftKey !== undefined || !usable || clear.busy) return null;
          const file = draft.attachments.uploaded().find((entry) => entry.previewUrl === item.previewUrl)?.source;
          const source = screenshotSource(file);
          return source && <ScreenshotTabAction key={item.key} itemKey={item.key} draft={draft} theaterId={theaterId} source={source} t={t} />;
        }}
      />
      <ComposerAttachmentMenu id={`commodore-composer-menu-${storageKey}`} t={t} ct={ct} disabled={!usable || sending || clear.busy} fileRef={fileRef} inputRef={inputRef} addFiles={addFiles} />
      {/* 본문 속 지휘관 참조('@')를 품는 입력 — 높이는 CSS 가 내용만큼 자라게 하고(max-height 에서 멈춤), 맞춤법 밑줄은 채팅·새 세션
          입력처럼 끈다. 한글 조합 중 Enter 는 보내지 않는다(조합 상태는 이 컴포저도 따로 센다). */}
      <CommodoreReferenceInput
        ref={inputRef}
        selectionMemory={draft.selectionMemory}
        t={t}
        theaterId={theaterId}
        surface={isTaskforce ? "taskforce" : "commodore"}
        {...(allowedCommodoreIds ? { allowedCommodoreIds } : {})}
        className="fc-composer-input objectives-commodore-composer-input"
        value={value}
        disabled={clear.busy || (sending && !delivery)}
        pastedRecipientName={pasted && !pasted.selected ? pasted.name : undefined}
        mapPlainPaste={isTaskforce && allowedCommodoreIds && topSlot ? (plain, before, after) => {
          if (pendingName) return null;
          const paste = pastedMember(plain, before, after, allowedCommodoreIds);
          if (!paste) return null;
          const token = "@" + paste.name;
          const ref = { kind: "commodore" as const, id: paste.ids[0]!, title: paste.name };
          const existing = draft.read().references;
          if (!canAppendReferences([...existing, ref]) || existing.some((item) => item.kind === "commodore" && paste.ids.includes(item.id))) return null;
          draft.update({ pasted: paste });
          return paste.selected ? { text: plain.replace(token, CONVERSATION_REFERENCE_MARK), references: [ref] } : null;
        } : undefined}
        onFiles={addFiles}
        isFile={isComposerAttachmentCandidate}
        onAttachImage={() => fileRef.current?.click()}
        {...(!isTaskforce ? { onAttachQuote: attachQuoteFromClipboard } : {})}
        {...(!isTaskforce ? { onPickSlashClear: () => clear.arm() } : {})}
        onSettingError={onFail}
        ariaDescribedBy={active ? undefined : `objectives-commodore-composer-idle-${theaterId}`}
        placeholder={cliBlocked ? t("commodore.cli.gate.placeholder") : placeholder ?? composerQuotePlaceholder(quotes.length, ct) ?? (origin && cliGate ? t("commodore.composer.recipient", { name: commodoreName(theaterId, t) }) : t("commodore.composer.placeholder"))}
        ariaLabel={ariaLabel ?? t("commodore.composer.aria")}
        onChange={(next) => { setValue(next); clear.disarm(); if (draft.read().budgetNotice) setBudgetNotice(null); if (draft.attachments.read().notice) draft.attachments.clearNotice(); }}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }}
        onKeyDown={(event) => {
          if (isClear && !clearKey.down(event)) return;
          if (event.key !== "Enter" || event.shiftKey || composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || isPhoneTouchEnterNewline()) return;
          event.preventDefault();
          if (!event.repeat) send();
        }}
        onKeyUp={clearKey.up}
        onBlur={() => { clearKey.up(); clear.disarm(); }}
      />
      {trailingActions ? <div className="objectives-commodore-composer-actions">{trailingActions}</div> : null}
      {stopMode ? (
        <ComposerSendButton className="is-stop" aria-label={t("commodore.composer.stop")} title={t("commodore.composer.stop")} disabled={stopping || clear.busy} onClick={stop}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" rx="1.5" fill="currentColor" /></svg>
        </ComposerSendButton>
      ) : (
        <ComposerSendButton
          className={armed ? undefined : "is-idle"}
          aria-busy={sending || undefined}
          aria-label={cliBlocked ? t("commodore.cli.gate.sendBlocked") : t("commodore.composer.send")}
          title={cliBlocked ? t("commodore.cli.gate.sendBlocked") : t("commodore.composer.send")}
          disabled={cliBlocked || !armed}
          onKeyDown={(event) => { if (isClear) clearKey.down(event); }}
          onKeyUp={clearKey.up}
          onClick={send}
        />
      )}
    </div>
  );
  return (
    <>
    <DeliveryNotice delivery={delivery} hasDraft={!!text} language={commodoreLanguage()} editor={deliveryEditor} />
    {typeof budgetNotice === "object" && budgetNotice !== null ? <ComposerNotice
      tone="warn"
      text={ct("composer.deck.chromeReferenceDisconnected")}
      action={{ label: ct("composer.deck.chromeSettings"), onClick: openChromeSettings }}
      dismissLabel={ct("composer.notice.dismiss")}
      onDismiss={() => { setBudgetNotice(null); inputRef.current?.focus(); }}
    /> : (budgetNotice ?? composerAttachmentNoticeText(attachmentSnap.notice, ct)) ? <ComposerNotice tone="warn" text={budgetNotice ?? composerAttachmentNoticeText(attachmentSnap.notice, ct) ?? ""} dismissLabel={ct("composer.notice.dismiss")} onDismiss={() => { setBudgetNotice(null); draft.attachments.clearNotice(); inputRef.current?.focus(); }} /> : null}
    {decisionShell ? null : decisionDock?.card}
    {decisionShell ? null : decisionDock?.line}
    {cliGate && cli.status ? <CommodoreCliGate t={t} status={cli.status} checking={cli.checking} recheck={cli.recheck} /> : null}
    {decisionShell && decisionDock ? <div className="commodore-decision-shell" role="region" aria-label={t("commodore.decision.region")}>{decisionDock.card}{decisionDock.line}</div> : null}
    <ComposerSendLabel.Provider value={cliBlocked ? undefined : preview?.sendTitle}>{capsule}</ComposerSendLabel.Provider>
    {clear.armed ? <p className="objectives-commodore-clear-confirm" role="status">{t("commodore.clear.enterConfirm")}</p> : null}
    {active ? null : <p id={`objectives-commodore-composer-idle-${theaterId}`} className="objectives-commodore-hint objectives-commodore-composer-idle">{t("commodore.composer.idle")}</p>}
    </>
  );
}

/* ── 설명 ─────────────────────────────────────────────────────────────── */

/** 설명 입력의 기본 높이(CSS min-height)와 같은 바닥. 이보다 작은 저장값은 깨진 값이다. */
const DESCRIPTION_BOX_MIN_HEIGHT = 140;
/** 뷰포트가 아니라 저장값의 상한. 화면이 더 좁아 보여도 이 선호를 그 실측으로 덮어쓰지 않는다. */
const DESCRIPTION_BOX_MAX_HEIGHT = 1600;
// 옛 지시 입력칸에서 고른 높이를 설명 입력칸이 이어받는다 — 저장 키는 그대로 둔다.
const DESCRIPTION_BOX_HEIGHT_KEY = "fleet-console.commodore.directiveBoxHeight";

function readDescriptionBoxHeight(): number | null {
  try {
    const raw = getOptionalScreenStorage()?.device.get(DESCRIPTION_BOX_HEIGHT_KEY) ?? null;
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "number" || !Number.isFinite(parsed)) return null;
    const rounded = Math.round(parsed);
    if (rounded < DESCRIPTION_BOX_MIN_HEIGHT || rounded > DESCRIPTION_BOX_MAX_HEIGHT) return null;
    return rounded;
  } catch { return null; }
}

function saveDescriptionBoxHeight(height: number): void {
  if (!Number.isFinite(height)) return;
  const rounded = Math.min(DESCRIPTION_BOX_MAX_HEIGHT, Math.max(DESCRIPTION_BOX_MIN_HEIGHT, Math.round(height)));
  try {
    getOptionalScreenStorage()?.device.set(DESCRIPTION_BOX_HEIGHT_KEY, JSON.stringify(rounded));
  } catch { /* ignore */ }
}

/**
 * 데스크톱 신경망과 폰 정보 화면이 공유하는 사령관 설명 편집기. 여기서 설명을 바꾸면 개정이 오르고 사령관을 깨운다.
 */
export function CommodoreDescription({ t, commodoreId, description, onFail, onClear, online = true, autoEditKey }: { readonly t: T; readonly commodoreId: string; readonly description: { readonly text: string; readonly rev: number; readonly updatedAt: number }; readonly onFail: (error: unknown) => void; readonly onClear: () => void; readonly online?: boolean; readonly autoEditKey?: number }) {
  const [draft, setDraft] = useState(() => sheetDraft(commodoreId).description ?? description.text);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);
  const previewRef = useRef<HTMLButtonElement | null>(null);
  const lastAutoEditKey = useRef(0);
  const fieldId = useId();
  useEffect(() => {
    if (!autoEditKey || autoEditKey === lastAutoEditKey.current || !online) return;
    lastAutoEditKey.current = autoEditKey;
    onClear();
    setEditing(true);
  }, [autoEditKey, online]); // eslint-disable-line react-hooks/exhaustive-deps -- 요청 nonce가 증가할 때만 편집을 연다.
  // 편집을 열 때만 저장한 높이와 입력 끝 포커스를 되살린다.
  useLayoutEffect(() => {
    const node = fieldRef.current;
    if (!node || !editing) return;
    node.focus({ preventScroll: true });
    node.setSelectionRange(node.value.length, node.value.length);
    const stored = readDescriptionBoxHeight();
    if (stored !== null) node.style.height = `${stored}px`;
    let lastInline = node.style.height;
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const inline = node.style.height;
      if (inline === "" || inline === lastInline) return;
      lastInline = inline;
      saveDescriptionBoxHeight(Number.parseFloat(inline));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [editing]);
  // 다른 창의 수정은 깨끗한 입력만 갱신한다. 탭을 닫아도 저장 전 초안은 남는다.
  const base = useRef(description.text);
  useEffect(() => {
    if (draft === base.current) setDraft(description.text);
    base.current = description.text;
  }, [description.text]); // eslint-disable-line react-hooks/exhaustive-deps -- 서버 값이 바뀔 때만.
  useEffect(() => { rememberSheetDraft(commodoreId, { description: draft === description.text ? null : draft }); }, [commodoreId, draft, description.text]);
  const dirty = draft !== description.text;
  const close = () => { setEditing(false); window.requestAnimationFrame(() => previewRef.current?.focus({ preventScroll: true })); };
  const cancel = () => { if (saving) return; setDraft(description.text); onClear(); close(); };
  const save = () => {
    if (saving || !dirty || !online) return;
    onClear();
    setSaving(true);
    void saveCommodoreDescription(commodoreId, draft).then(close).catch(onFail).finally(() => setSaving(false));
  };
  const preview = <button ref={previewRef} type="button" className={description.text ? "objectives-commodore-description-preview" : "commodore-theaters-add"} title={description.text ? t("commodore.description.edit") : undefined} disabled={!online} onClick={() => { onClear(); setEditing(true); }}>
    {description.text || <><span className="objectives-row-ic objectives-plus" aria-hidden="true"><PlusGlyph /></span><span>{t("commodore.description.add")}</span></>}
  </button>;
  return (
    <section className="objectives-commodore-section objectives-commodore-panel-section">
      <div className="objectives-commodore-panel-head">
        <h3 className="objectives-commodore-panel-title"><label htmlFor={editing ? fieldId : undefined}>{t("commodore.description.label")}</label></h3>
        {description.text ? <span className="objectives-commodore-panel-meta">{t("commodore.description.rev", { rev: description.rev, time: clockTime(description.updatedAt) })}</span> : null}
      </div>
      {editing ? <>
        <SyncedTextarea ref={fieldRef} id={fieldId} className="objectives-commodore-input is-tall" value={draft} maxLength={8_000} readOnly={saving} placeholder={t("commodore.description.placeholder")} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape" && !event.nativeEvent.isComposing && !saving) { event.preventDefault(); event.stopPropagation(); cancel(); } }} />
        <div className="objectives-commodore-description-actions">
          <button type="button" className="objectives-btn" disabled={saving} onClick={cancel}>{t("commodore.description.cancel")}</button>
          <button type="button" className="objectives-btn" disabled={saving || !dirty || !online} onClick={save}>{t("commodore.description.save")}</button>
        </div>
      </> : preview}
    </section>
  );
}
