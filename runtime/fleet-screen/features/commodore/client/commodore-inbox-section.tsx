import { useConversationDockHeight } from "../../workspace/client/conversation/conversation-dock-height.js";
import { ContextRailInlineChip } from "../../workspace/client/conversation/context-rail/inline.js";
import { COMMODORE_SURFACE_ID } from "./commodore-conversation.js";
import { ChevronGlyph, PlusGlyph } from "@fleet-console/ui/react";
import { getOwnerDocument, usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { useCommodoreOpenUIPort } from "./openui-ports.js";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";

import { CaptionTipHost } from "../../workspace/client/components/caption-actions.js";
import { useConversationSurface } from "../../workspace/client/conversation/conversation-surface-store.js";
import { useAvatarAccent } from "../../workspace/client/avatar-accent.js";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { AttachImageIcon } from "../../execution/client/composer-primitives/icons.js";
import { ComposerAttachmentTray, ComposerMenu, ComposerMenuItem, ComposerNotice, ComposerPlusButton, ComposerSendButton } from "../../execution/client/composer-primitives/attachment-surface.js";
import { ComposerQuoteTray, composerQuotePlaceholder, useComposerQuotes } from "../../execution/client/composer-primitives/quote-tray.js";
import { composeQuotedPrompt, composerQuoteValues, createComposerQuotes } from "@fleet-console/protocol/features/execution/client/composer-primitives/quotes";
import { composerAttachmentNoticeText, composerT } from "../../execution/client/composer-primitives/messages.js";
import { createComposerAttachments, type ComposerAttachmentLimits, type ComposerAttachmentPort } from "../../execution/client/composer-primitives/attachment-store.js";
import { isComposerAttachmentCandidate } from "../../execution/client/composer-primitives/attachments.js";
import { useComposerAttachmentSnapshot } from "../../execution/client/composer-primitives/attachment-input.js";
import { SyncedTextarea } from "../../execution/client/composer-primitives/input.js";
import { referencePlainText } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { registerComposerDraft } from "./commodore-composer-bridge.js";
import type { Translate } from "@fleet-console/i18n";
import { SettingsRow, SettingsToggle } from "../../settings/client/preferences-context.js";
import { CommanderSubagentsSection, CommodoreBasePromptSection, useCommanderSubagents, useCommodoreBasePrompt } from "../../settings/client/commodore-session-settings.js";
import { CommodoreTheaters } from "./commodore-theater-tab.js";
import type { TheaterInboxBodyContext, TheaterInboxSectionDescriptor, TheaterInboxSectionState } from "../../workspace/shared/theater-inbox.js";

import type { CommodoreLiveEvent, CommodoreState, CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { commodoreLogBlocks, commodoreTurnCovering, errorWord, type CommodoreLogTurn } from "./commodore-chat.js";
import { CommodoreCliGate, cliGateBlocks, useCommodoreCliStatus } from "./commodore-cli-status.js";
import { commanderByJudgment, commanderCoordinates, commanderValue, CommodoreCoordinateField, commodoreCoordinates, commodoreValue } from "./commodore-controls.js";
import { ENDED_ASK_CODES } from "./commodore-ask.js";
import { useCommodoreDecisionDock, type CommodoreDecisionDock } from "./commodore-person-inbox.js";
import { CommodoreMentionGlyph } from "./commodore-glyphs.js";
import { CommodoreReferenceInput, useCommodoreObjectiveIndex, useCommodoreReferenceHost, type CommodoreReference, type CommodoreReferenceInputHandle } from "./commodore-reference-input.js";
import { CommodoreTrail } from "./commodore-trail.js";
import { clampTrailWidth, CommodoreTrailSeam, readTrailWidth, TRAIL_WIDTH_DEFAULT, writeTrailWidth } from "./commodore-trail-seam.js";
import { clockTime, nextRoutineWord } from "./commodore-header.js";
import { openCommodoreConversation, openCommodoreMap, openCommodoreTheaterSettings } from "./commodore-conversation.js";
import { CommodoreRoutines } from "./commodore-routines.js";
import {
  addCommodoreIntel,
  clearCommodore,
  commodoreLanguage,
  COMMODORE_INBOX_SECTION_ID,
  commodoreName,
  commodoreTranscriptRenderer,
  loadCommodore,
  loadTranscript,
  messageCommodore,
  uploadCommodoreAttachment,
  discardCommodoreAttachment,
  noteCommodoreLanguage,
  openCommodoreMobile,
  readCommodore,
  transcriptNeeded,
  readCommodoreExperiment,
  removeCommodoreIntel,
  INTEL_EDIT_ATTRIBUTE,
  useCommodoreIntelEdits,
  retryCommodore,
  retryCommodoreNewSession,
  skipCommodoreFailed,
  stopCommodore,
  saveCommodoreDescription,
  setCommodoreCommander,
  setCommodoreAutoMemory,
  setCommodoreCoordinates,
  subscribeCommodore,
  useCommodore,
  commodoreTabOf,
  type CommodoreTab,
} from "./commodore-state.js";
import { getT, type CommodoreMessageKey } from "./i18n/index.js";
import { useT as useConsoleT } from "../../../core/client/src/i18n/index.js";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { createServerBucket, getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { getTransitionalStorage, hasTransitionalStorage } from "../../../core/client/src/runtime/transitional/index.js";
import { COMMANDER_PRESET } from "@fleet-console/protocol/features/objectives/shared/types";

type T = Translate<CommodoreMessageKey>;

/** 본문이 이보다 좁으면 기록 곁 칸(목표)을 기록 아래로 내린다 — 옛 시트의 좁은 모양과 같은 자리. */
const COMPACT_BODY_WIDTH = 500;

/* ── Theater Inbox 섹션 ──────────────────────────────────────────────── */

const sectionStates = new Map<string, TheaterInboxSectionState>();
function cachedSectionState(state: TheaterInboxSectionState): TheaterInboxSectionState {
  const key = `${state.availability}|${state.scope}|${state.disabledNote ?? ""}`;
  const cached = sectionStates.get(key);
  if (cached) return cached;
  sectionStates.set(key, state);
  return state;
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
 * 없어진 「정보」 칸(옛 지시·기억 칸 포함) 주소가 가는 신경망 노드 — null 은 고르지 않은 요약이다. 설명·정보·기억은 신경망이 맡는다.
 */
const RETIRED_INFO_PAGES: ReadonlyMap<string, string | null> = new Map([["info", "intel"], ["directive", "desc"], ["memory", null]]);

/**
 * Theater Inbox 의 「사령관」 섹션 — 기록·루틴·설정. 시트 틀과 칸 목록은 호스트가, 본문은 여기가 그린다.
 * 실험 기능 「자율 운영」이 꺼져 있으면 섹션은 제목과 안내 한 줄만 남고 본문을 마운트하지 않는다(읽기·쓰기 없음).
 */
export const commodoreInboxSection: TheaterInboxSectionDescriptor = {
  id: COMMODORE_INBOX_SECTION_ID,
  title: (language, theaterId) => commodoreName(inboxCommodore(theaterId) ?? "", getT(language)),
  icon: () => <CommodoreMentionGlyph className="objectives-commodore-inbox-glyph" />,
  pages: [
    // 기록은 툴바·질문을 고정하고 기록 칸이 스스로 스크롤한다(바닥 붙기) — 칸 전체를 받는다. 나머지 칸은 호스트 읽기 열에 선다.
    { id: "log", title: (language) => getT(language)("commodore.tabs.log"), layout: "fill" },
    { id: "routines", title: (language) => getT(language)("commodore.tabs.routines") },
    { id: "settings", title: (language) => getT(language)("commodore.tabs.settings"), applies: (language) => getT(language)("commodore.inbox.applies.settings") },
  ],
  read: (theater, language) => {
    const t = getT(language);
    const experiment = readCommodoreExperiment();
    if (!experiment.known) return cachedSectionState({ availability: "loading", scope: "" });
    if (!experiment.enabled) return cachedSectionState({ availability: "disabled", scope: "", disabledNote: t("commodore.inbox.disabled") });
    const commodoreId = inboxCommodore(theater.id);
    if (!commodoreId) return cachedSectionState({ availability: "disabled", scope: "", disabledNote: t("commodore.inbox.noCommodore") });
    return cachedSectionState({ availability: "available", scope: commodoreStatusLine(t, commodoreId) });
  },
  subscribe: subscribeCommodore,
  render: (context) => <CommodoreInboxSection context={context} />,
  // 폰 배치로 바뀌면 같은 구역의 폰 사령관 화면으로 넘긴다.
  onLeaveDesktop: ({ theater, pageId }) => {
    const commodoreId = inboxCommodore(theater.id);
    if (commodoreId) openCommodoreMobile(commodoreTabOf(pageId) ?? "log", commodoreId, true);
  },
  // 대화 중심 화면에서 기록을 여는 요청은 가운데 칸의 사령관 대화가 받는다 — 「활동」 칸은 그 대화의 오른쪽 사이드바가 대신한다.
  // 사령관 머리 착지는 이 칸을 연다. 주소가 사령관 UUID 가 아니면(Theater 해시) 대화를 세우지 않는다.
  // 「설정」 칸 요청은 대화 입력창의 설정 칸(작전 구역)이 받는다 — 대화 중심 화면의 오른쪽 사이드바에는 설정이 없다.
  // 없어진 「정보」 칸(옛 지시·기억 칸 포함) 주소는 그 대화의 신경망에서 해당 노드를 고른다.
  openConversation: ({ theater, pageId }) => {
    const retired = RETIRED_INFO_PAGES.get(pageId);
    if (pageId !== "log" && pageId !== "settings" && retired === undefined) return false;
    const commodoreId = inboxCommodore(theater.id);
    if (!commodoreId) return false;
    if (retired !== undefined) return openCommodoreMap(commodoreId, retired);
    return pageId === "settings" ? openCommodoreTheaterSettings(commodoreId) : openCommodoreConversation(commodoreId);
  },
};

function CommodoreInboxSection({ context }: { readonly context: TheaterInboxBodyContext }) {
  const { theater, language, pageId, visible, focusRequest, links, navigation } = context;
  const theaterId = theater.id;
  const commodoreId = inboxCommodore(theaterId);
  const t = getT(language);
  noteCommodoreLanguage(language);
  const tab: CommodoreTab = commodoreTabOf(pageId) ?? "log";
  const { view, entries, live, hasMore, transcriptLoaded, transcriptError } = useCommodore(commodoreId);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const dockRef = useRef<HTMLElement | null>(null);
  useConversationDockHeight(dockRef);
  const [failure, setFailure] = useState<string | null>(null);
  // 곁 칸에서 고른 시각 — 기록 칸이 그 시각의 턴을 드러낸다. 같은 줄을 다시 눌러도 다시 드러나게 nonce 가 오른다.
  const [reveal, setReveal] = useState<{ readonly at: number; readonly nonce: number } | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [trailPreferred, setTrailPreferred] = useState(readTrailWidth);
  const [logBodyWidth, setLogBodyWidth] = useState(0);
  // 섹션을 처음 들를 때 상태와 기록 한 쪽을 읽는다 — 이미 읽었으면 다시 읽지 않는다.
  useEffect(() => {
    if (!commodoreId) return;
    void loadCommodore(commodoreId);
    if (transcriptNeeded(commodoreId)) void loadTranscript(commodoreId);
  }, [commodoreId]);
  useLayoutEffect(() => {
    const node = bodyRef.current;
    if (!node || !visible) return;
    const measure = () => setLogBodyWidth(node.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible]);
  const measured = logBodyWidth > 0;
  const compact = measured && logBodyWidth < COMPACT_BODY_WIDTH;
  const trailWidth = measured ? clampTrailWidth(trailPreferred, logBodyWidth) : trailPreferred;
  const setTrailWidth = (next: number) => {
    const clamped = clampTrailWidth(next, logBodyWidth);
    setTrailPreferred(clamped);
    writeTrailWidth(clamped);
  };
  // 더블클릭·Enter는 기본 260을 기억한다. 지금 본문이 좁으면 화면에는 절반까지만 그리고, 본문이 넓어지면 기본으로 돌아온다.
  const resetTrailWidth = () => {
    setTrailPreferred(TRAIL_WIDTH_DEFAULT);
    writeTrailWidth(TRAIL_WIDTH_DEFAULT);
  };
  const run = view?.run;

  // 입구가 맡긴 기록 포커스는 입력란으로 간다.
  // 그 밖의 칸은 호스트가 준 칸 제목 포커스를 그대로 둔다.
  const handledFocus = useRef(0);
  useEffect(() => {
    if (!visible || !focusRequest || handledFocus.current === focusRequest.nonce) return;
    const selector = tab === "log" ? ".objectives-commodore-composer-input" : null;
    if (!selector) { handledFocus.current = focusRequest.nonce; return; }
    const field = rootRef.current?.querySelector<HTMLTextAreaElement>(selector);
    if (!field) return;
    handledFocus.current = focusRequest.nonce;
    if (field.hasAttribute("disabled")) return;
    field.focus({ preventScroll: true });
    if (focusRequest.kind === "editor-end") {
      const end = field.value.length;
      field.setSelectionRange(end, end);
      field.scrollTop = field.scrollHeight;
    }
  }, [visible, focusRequest, tab, view !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  const fail = (error: unknown) => {
    const code = error instanceof Error ? error.message : "failed";
    if (ENDED_ASK_CODES.has(code)) { setFailure(errorWord(t, code)); return; }
    setFailure(code === "commodore_disabled" ? t("commodore.failed.disabled") : code === "commodore_inactive" ? t("commodore.failed.inactive") : t("commodore.failed", { code }));
  };
  // 결정 한 줄(B+) — 기록 탭의 입력 푸터 안에 선다. 사령관을 가리키는 Inbox가 아니면 대기함이 없다.
  const decision = useCommodoreDecisionDock({ theaterId: commodoreId ?? "", contextTheaterId: theaterId, language, onEnded: fail });
  const totals = !view ? "" : [
    run && run.totals.session > 0 ? t("commodore.drawer.session", { n: run.totals.session }) : null,
    t("commodore.drawer.cost", { cost: (run?.totals.costUsd ?? 0).toFixed(2) }),
  ].filter(Boolean).join(" · ");

  return (
    <div ref={rootRef} data-decision-host="" className={`objectives-commodore-inbox${compact ? " is-compact" : ""}`}>
      {(run?.phase === "retrying" || run?.phase === "error") ? (
        <div className="objectives-commodore-retry">
          <span>{run.reason ? errorWord(t, run.reason) : t("commodore.meta.error")}</span>
          <button type="button" className="objectives-commodore-text-button" onClick={() => { if (!commodoreId) return; setFailure(null); void retryCommodore(commodoreId).catch(fail); }}>{t("commodore.drawer.retryNow")}</button>
          <button type="button" className="objectives-commodore-text-button" onClick={() => { if (!commodoreId) return; setFailure(null); void retryCommodoreNewSession(commodoreId).catch(fail); }}>{t("commodore.drawer.retryNewSession")}</button>
          {/* 대기 중인 실패 메시지가 있을 때만 — 대화를 지우지 않고 그 말만 빼고 이어 간다. */}
          {run.failedMessage ? <button type="button" className="objectives-commodore-text-button" onClick={() => { if (!commodoreId) return; setFailure(null); void skipCommodoreFailed(commodoreId).catch(fail); }}>{t("commodore.drawer.skipFailed")}</button> : null}
        </div>
      ) : null}
      {tab === "log" ? (
        <div className="objectives-commodore-toolbar">
          <span className="objectives-commodore-totals">{totals}</span>
          <CommodoreClearButton t={t} theaterId={commodoreId ?? ""} onFail={fail} onClear={() => setFailure(null)} />
        </div>
      ) : null}
      <div ref={bodyRef} className={`objectives-commodore-body is-${tab}`}>
        {tab === "log" ? (
          <>
            <CommodoreLog t={t} language={language} theaterId={commodoreId ?? ""} entries={entries} live={live} hasMore={hasMore} loaded={transcriptLoaded} reveal={reveal} />
            {compact ? null : (
              <CommodoreTrailSeam
                label={t("commodore.trail.resize")}
                value={trailWidth}
                bodyWidth={logBodyWidth}
                onChange={setTrailWidth}
                onReset={resetTrailWidth}
              />
            )}
            <CommodoreTrail t={t} language={language} theaterId={commodoreId ?? ""} width={compact || !measured ? undefined : trailWidth} onReveal={(at) => setReveal((current) => ({ at, nonce: (current?.nonce ?? 0) + 1 }))} />
          </>
        ) : null}
        {tab === "routines" && visible ? <CommodoreRoutines commodoreId={commodoreId ?? ""} language={language} /> : null}
        {/* 설정 칸의 메뉴(모델 좌표)는 body 포털이라 숨김이 닿지 않는다 — 섹션이 가려지면 칸째 내려 메뉴를 닫는다.
            설정은 누르는 즉시 저장이라 내려도 잃는 입력이 없다. */}
        {tab === "settings" && view && visible ? <CommodoreSettings t={t} language={language} theaterId={commodoreId ?? ""} view={view} onFail={(error) => { fail(error); }} onClear={() => setFailure(null)} /> : null}
      </div>
      {tab !== "log" && (failure || transcriptError) ? <p className="objectives-commodore-failure" role="alert">{failure ?? t("commodore.failed", { code: transcriptError ?? "failed" })}</p> : null}
      {tab === "log" ? <footer ref={dockRef} className="objectives-commodore-foot">{failure || transcriptError ? <p className="objectives-commodore-failure" role="alert">{failure ?? t("commodore.failed", { code: transcriptError ?? "failed" })}</p> : null}{commodoreId ? <ContextRailInlineChip scope={{ kind: "surface", surfaceId: COMMODORE_SURFACE_ID, params: { commodoreId } }} /> : null}<CommodoreComposer t={t} theaterId={commodoreId ?? ""} active={view?.boardReady === true && view.enabled} running={run?.phase === "turn"} decisionDock={commodoreId ? decision : null} onFail={fail} onClear={() => setFailure(null)} /></footer> : null}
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
      <CommodoreSessionSettings key={theaterId} t={t} commodoreId={theaterId} state={state} />
      <div className="objectives-commodore-settings-divider" role="separator" />
      <CommodoreTheaters commodoreId={theaterId} />
    </div>
  );
}

/** `inline`이면 고급 옵션을 펼친 채로 선다 — 데스크톱 입력창의 작전 구역 칸 아래가 쓴다. */
export function CommodoreSessionSettings({ t, commodoreId, state, phone = false, inline = false }: { readonly t: T; readonly commodoreId: string; readonly state: CommodoreState; readonly phone?: boolean; readonly inline?: boolean }) {
  const [memorySaving, setMemorySaving] = useState(false);
  const [memoryFailed, setMemoryFailed] = useState(false);
  const autoMemoryEnabled = state.autoMemoryEnabled !== false;
  const changeMemory = (next: boolean) => {
    setMemorySaving(true);
    setMemoryFailed(false);
    // 성공한 서버 상태만 그린다. 쓰기 실패 시 이전 선택은 그대로 남는다.
    void setCommodoreAutoMemory(commodoreId, next).catch(() => setMemoryFailed(true)).finally(() => setMemorySaving(false));
  };
  const basePrompt = useCommodoreBasePrompt(commodoreId);
  const subagents = useCommanderSubagents(commodoreId);
  const promptT = useConsoleT(phone);
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  const loading = basePrompt.state === "loading" || subagents.state === "loading";
  const failed = basePrompt.state === "loadFailed" || subagents.state === "loadFailed";
  const summary = loading ? promptT("sidebar.commodore.setting.loading") : failed ? t("commodore.settings.advancedLoadFailed") : t("commodore.settings.advancedSummary", {
    prompt: promptT(basePrompt.value ? "sidebar.commodore.basePrompt.on" : "sidebar.commodore.basePrompt.off"),
    memory: promptT(autoMemoryEnabled ? "sidebar.commodore.basePrompt.on" : "sidebar.commodore.basePrompt.off"),
    subagents: promptT(subagents.value ? "sidebar.commodore.basePrompt.on" : "sidebar.commodore.basePrompt.off"),
  });
  if (!commodoreId) return null;
  const options = (
    <>
      <CommodoreBasePromptSection controller={basePrompt} mobile={phone} />
      <div className="commodore-session-setting">
        <SettingsRow label={t("commodore.settings.autoMemory")} hint={t(autoMemoryEnabled ? "commodore.settings.autoMemoryOnHint" : "commodore.settings.autoMemoryOffHint")}>
          <SettingsToggle checked={autoMemoryEnabled} busy={memorySaving} ariaLabel={t("commodore.settings.autoMemoryAria")} onChange={changeMemory} />
        </SettingsRow>
        {memoryFailed ? <p className="commodore-session-setting-status is-error" role="alert">{promptT("sidebar.commodore.setting.saveFailed")}</p> : null}
      </div>
      <CommanderSubagentsSection controller={subagents} mobile={phone} />
    </>
  );
  if (inline) return <div className="objectives-commodore-advanced is-inline">{options}</div>;
  return (
    <div className="objectives-commodore-advanced">
      <button type="button" className="objectives-commodore-advanced-toggle" aria-expanded={expanded} aria-controls={bodyId} onClick={() => setExpanded(!expanded)}>
        <span className="objectives-commodore-advanced-copy">
          <span className="objectives-commodore-advanced-label">{t("commodore.settings.advanced")}</span>
          {!expanded ? <span className="objectives-commodore-advanced-summary">{summary}</span> : null}
        </span>
        <ChevronGlyph direction="right" className={`objectives-commodore-advanced-chevron${expanded ? " is-open" : ""}`} />
      </button>
      <div id={bodyId} className="objectives-commodore-commander-options" hidden={!expanded}>{options}</div>
      {!expanded && (memoryFailed || basePrompt.state === "saveFailed" || subagents.state === "saveFailed") ? <p className="objectives-commodore-hint is-error" role="alert">{promptT("sidebar.commodore.setting.saveFailed")}</p> : null}
    </div>
  );
}

/* ── 기록 ─────────────────────────────────────────────────────────────── */

/** 바닥에서 이만큼 안이면 새 줄을 따라 내려간다 — 위를 읽는 중이면 자리를 지킨다. */
const FOLLOW_SLACK_PX = 48;

/**
 * 사령관 기록 — Objective 채팅과 같은 턴 렌더러로 그린다. 진행 중인 턴과 마지막으로 끝난 턴만 펼치고,
 * 그 전 턴은 「출처 · 답 첫 줄 · 걸린 시간 · 시각」 한 줄로 접는다. 줄 자체가 버튼이고, 곁 칸에서 시각을 누르면 그 턴이 펼쳐진다.
 */
export function CommodoreLog({ t, language, theaterId, entries, live, hasMore, loaded, reveal }: { readonly t: T; readonly language: "en" | "ko"; readonly theaterId: string; readonly entries: readonly CommodoreTranscriptEntry[]; readonly live: readonly CommodoreLiveEvent[]; readonly hasMore: boolean; readonly loaded: boolean; readonly reveal: { readonly at: number; readonly nonce: number } | null }) {
  const Transcript = commodoreTranscriptRenderer();
  // 답 단추는 같은 Theater의 사령관 메시지 API로 보낸다. 초안 단추는 보내지 않고 입력창에 채운다.
  const sendOpenUI = useCallback((text: string) => { void messageCommodore(theaterId, text).catch(() => {}); }, [theaterId]);
  const draftOpenUI = useCallback((text: string) => { fillCommodoreComposerDraft(theaterId, text); }, [theaterId]);
  // 질문 줄의 지금(답을 기다림·답함·거둠)은 상태의 질문에서 읽는다.
  const asks = useCommodore(theaterId).view?.state.asks;
  const index = useCommodoreObjectiveIndex(theaterId);
  const blocks = useMemo(() => commodoreLogBlocks(t, theaterId, entries, live, asks, index), [t, theaterId, entries, live, asks, index]);
  const references = useCommodoreReferenceHost(t, theaterId);
  const openUIOpen = useCommodoreOpenUIPort(theaterId, undefined, openCommodoreConversation);
  const lastFinishedId = useMemo(() => {
    for (let index = blocks.length - 1; index >= 0; index -= 1) {
      const block = blocks[index];
      if (block?.kind === "turn" && !block.turn.working) return block.turn.id;
    }
    return null;
  }, [blocks]);
  const [pinnedOpen, setPinnedOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [pinnedClosed, setPinnedClosed] = useState<ReadonlySet<string>>(() => new Set());
  const revealedId = reveal ? commodoreTurnCovering(blocks, reveal.at)?.id ?? null : null;
  useEffect(() => {
    if (!revealedId) return;
    setPinnedOpen((current) => (current.has(revealedId) ? current : new Set(current).add(revealedId)));
    setPinnedClosed((current) => {
      if (!current.has(revealedId)) return current;
      const next = new Set(current);
      next.delete(revealedId);
      return next;
    });
  }, [reveal?.nonce, revealedId]);
  const openTurn = (turn: CommodoreLogTurn) => turn.working || pinnedOpen.has(turn.id) || (!pinnedClosed.has(turn.id) && turn.id === lastFinishedId);
  const toggleTurn = (turn: CommodoreLogTurn) => {
    if (turn.working) return;
    const open = openTurn(turn);
    setPinnedOpen((current) => {
      const next = new Set(current);
      if (open) next.delete(turn.id);
      else next.add(turn.id);
      return next;
    });
    setPinnedClosed((current) => {
      const next = new Set(current);
      if (open) next.add(turn.id);
      else next.delete(turn.id);
      return next;
    });
  };
  const [loadingOlder, setLoadingOlder] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const follow = useRef(true);
  const anchor = useRef<number | null>(null);
  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    if (anchor.current !== null) { node.scrollTop += node.scrollHeight - anchor.current; anchor.current = null; return; }
    if (follow.current) node.scrollTop = node.scrollHeight;
  }, [blocks]);
  const older = () => {
    if (loadingOlder) return;
    anchor.current = scrollRef.current?.scrollHeight ?? null;
    setLoadingOlder(true);
    void loadTranscript(theaterId, { older: true }).finally(() => setLoadingOlder(false));
  };
  const empty = loaded && blocks.length === 0;
  return (
    <div ref={scrollRef} className="objectives-commodore-log" onScroll={(event) => { const node = event.currentTarget; follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < FOLLOW_SLACK_PX; }}>
      {empty ? <p className="objectives-commodore-empty">{t("commodore.log.empty")}</p> : null}
      {hasMore ? (
        <button type="button" className="objectives-commodore-text-button objectives-commodore-older" disabled={loadingOlder} onClick={older}>
          {t("commodore.log.older")}
        </button>
      ) : null}
      {Transcript ? blocks.map((block) => {
        if (block.kind === "note") {
          const note = { kind: "note" as const, text: block.text, ...(block.at !== undefined ? { at: block.at } : {}), ...(block.tone ? { tone: block.tone } : {}) };
          return <Transcript key={`note-${block.at ?? block.text}`} entries={[{ event: note, ...(block.at !== undefined ? { at: block.at } : {}) }]} language={language} />;
        }
        const turn = block.turn;
        const open = openTurn(turn);
        const line = turn.working ? null : (
          <CommodoreTurnLine t={t} turn={turn} open={open} onToggle={() => toggleTurn(turn)} />
        );
        if (!open) return <div key={turn.id}>{line}</div>;
        const shown = turn.message || turn.working ? turn.entries : turn.entries.filter((entry) => entry.event.kind !== "dispatch");
        return (
          <div key={turn.id} className="objectives-commodore-turn-open" data-commodore-turn={turn.id}>
            {line}
            <Transcript entries={shown} language={language} reveal={reveal && revealedId === turn.id ? reveal : null} references={references} openUIOpen={openUIOpen} openui onOpenUISend={sendOpenUI} onOpenUIDraft={draftOpenUI} />
          </div>
        );
      }) : null}
    </div>
  );
}

/** 접힌 턴 한 줄. 채팅 작업 접힘과 같이 줄 끝의 ⌄가 열림을 말하고, 줄 자체가 버튼이다. */
function CommodoreTurnLine({ t, turn, open, onToggle }: { readonly t: T; readonly turn: CommodoreLogTurn; readonly open: boolean; readonly onToggle: () => void }) {
  const duration = turnDuration(t, turn.durationMs);
  const meta = [duration, clockTime(turn.at)].filter(Boolean).join(" · ");
  const tone = turn.failed ? " is-error" : turn.stopped ? " is-stopped" : turn.message ? " is-message" : "";
  return (
    <button
      type="button"
      className={`objectives-commodore-turn${tone}${open ? " is-open" : ""}`}
      aria-expanded={open}
      onClick={onToggle}
    >
      <span className="objectives-commodore-turn-dot" aria-hidden="true" />
      <span className="objectives-commodore-turn-label">{turn.label}</span>
      <span className="objectives-commodore-turn-summary">{turn.summary}</span>
      <span className="objectives-commodore-turn-meta">{meta}</span>
      <ChevronGlyph direction="down" className="objectives-commodore-turn-chev" />
    </button>
  );
}

function turnDuration(t: T, durationMs: number | undefined): string | null {
  if (durationMs === undefined) return null;
  const seconds = Math.round(durationMs / 1000);
  if (seconds < 60) return t("commodore.log.seconds", { n: seconds });
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0
    ? t("commodore.log.minutes", { n: minutes })
    : t("commodore.log.minutesSeconds", { m: minutes, s: rest });
}


/** 시트를 닫아도 남기는 입력. Theater마다 하나고, 전송·저장으로 비운 값은 지운다. */
interface SheetDraft {
  readonly description: string | null;
  readonly intel: string;
}
const sheetDrafts = new Map<string, SheetDraft>();
function sheetDraft(theaterId: string): SheetDraft {
  return sheetDrafts.get(theaterId) ?? { description: null, intel: "" };
}
function rememberSheetDraft(theaterId: string, patch: Partial<SheetDraft>): void {
  sheetDrafts.set(theaterId, { ...sheetDraft(theaterId), ...patch });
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
  return { armed, busy, request, disarm: () => setArmed(false) };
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
 * 기본은 시트 머리의 사각 단추다.
 */
export function CommodoreClearButton({ t, theaterId, variant = "sheet", onFail, onClear }: { readonly t: T; readonly theaterId: string; readonly variant?: "sheet" | "caption"; readonly onFail: (error: unknown) => void; readonly onClear: () => void }) {
  const clear = useClearConfirmation(theaterId, onFail, onClear);
  const key = useReleasedKey();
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
  /** 본문 — 지휘관 참조 토큰 자리마다 표식 글자 하나(`commodore-reference-input.tsx`). */
  readonly text: string;
  /** 본문 속 지휘관 참조 — 표식 글자가 나온 순서. */
  readonly references: readonly CommodoreReference[];
  readonly textRevision: number;
  readonly sending: boolean;
  /** 입력창 위 안내 줄 — 사령관만의 거절(합계 8 MiB). 그 밖 첨부 안내는 공유 스토어가 가진다. */
  readonly budgetNotice: string | null;
}

export const COMMODORE_DRAFTS_RETAIN_KEY = "commodore:drafts";

function createCommodoreDraft(port?: ComposerAttachmentPort, limits?: ComposerAttachmentLimits) {
  const attachments = createComposerAttachments({
    upload: (file) => (port ? port.upload(file) : uploadCommodoreAttachment(file)),
    discard: (id) => (port ? port.discard(id) : discardCommodoreAttachment(id)),
  }, limits);
  let current: CommodoreComposerDraft = { text: "", references: [], textRevision: 0, sending: false, budgetNotice: null };
  const listeners = new Set<() => void>();
  return {
    attachments,
    /** 다른 표면(파일 문서)이 붙인 인용 칩 — 보낼 때 문면 끝 줄로 합성된다. */
    quotes: createComposerQuotes(),
    read: () => current,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    update: (patch: Partial<CommodoreComposerDraft>) => {
      current = { ...current, ...patch };
      for (const listener of listeners) listener();
    },
  };
}

type CommodoreDraftStore = ReturnType<typeof createCommodoreDraft>;

interface CommodoreDraftsBucket {
  readonly drafts: Map<string, CommodoreDraftStore>;
  readonly focusListeners: Map<string, Set<() => void>>;
  readonly inbox: Map<string, File[]>;
  readonly inboxListeners: Map<string, Set<() => void>>;
}

function createCommodoreDraftsBucket(): CommodoreDraftsBucket {
  return {
    drafts: new Map(),
    focusListeners: new Map(),
    inbox: new Map(),
    inboxListeners: new Map(),
  };
}

function disposeCommodoreDraftsBucket(bucket: CommodoreDraftsBucket): void {
  bucket.drafts.clear();
  bucket.focusListeners.clear();
  bucket.inbox.clear();
  bucket.inboxListeners.clear();
}

const draftsBuckets = createServerBucket<CommodoreDraftsBucket>({
  key: COMMODORE_DRAFTS_RETAIN_KEY,
  create: () => createCommodoreDraftsBucket(),
  dispose: disposeCommodoreDraftsBucket,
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
  if (!draft) { draft = createCommodoreDraft(port, limits); bucket.drafts.set(theaterId, draft); }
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

/** OpenUI 초안 단추가 사령관 입력창에 텍스트를 채우고(전송하지 않음) 데스크톱 입력창에 초점을 옮긴다. */
export function fillCommodoreComposerDraft(theaterId: string, text: string): void {
  const bucket = resolveDraftsBucket();
  let draft = bucket.drafts.get(theaterId);
  if (!draft) { draft = createCommodoreDraft(); bucket.drafts.set(theaterId, draft); }
  const current = draft.read();
  draft.update({ text, references: [], textRevision: current.textRevision + 1, budgetNotice: null });
  for (const listener of bucket.focusListeners.get(theaterId) ?? []) listener();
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

/** 폰 사령관 화면의 「보내는 중…」 말풍선 — 확정 줄이 오기 전까지 기록 맨 아래에 선다. 이미지는 보낸 썸네일 그대로다. */
export interface CommodorePendingMessage {
  readonly key: number;
  readonly text: string;
  readonly at: number;
  readonly images: readonly { readonly key: string; readonly name: string; readonly url: string }[];
}

/**
 * 폰 사령관 화면(바로가기 목적지)에서 쓸 때만 싣는다. 데스크톱과 같은 캡슐·초안·첨부 길이고, 폰에서 달라지는 것만 여기서 받는다:
 * 연결이 끊기면 잠그고, 보내기 실패는 입력창 위 안내 줄이 말하고, 보내는 동안의 말풍선은 화면이 그린다.
 */
export interface CommodoreComposerPhone {
  readonly online: boolean;
  readonly failure: string | null;
  readonly onPending: (pending: CommodorePendingMessage | null) => void;
}

interface CommodoreComposerProps {
  readonly t: T;
  readonly theaterId: string;
  readonly active: boolean;
  readonly running?: boolean;
  readonly phone?: CommodoreComposerPhone;
  readonly topEntries?: ReactNode;
  /**
   * 결정 한 줄의 조각 — 대화 독(`GroupConversation`)이 아닌 표면(기록 탭·폰 기록)이 입력창과 함께 세운다.
   * 한 줄은 위 요약 줄 자리에, 펼친 내용은 그 위에 선다. 대화 독이 조각을 세우는 표면은 이 값을 주지 않는다.
   */
  readonly decisionDock?: CommodoreDecisionDock | null;
  readonly placeholder?: string;
  readonly onFail: (error: unknown) => void;
  readonly onClear: () => void;
  /** TaskForce 등 사령관 1:1이 아닌 표면이 공용 캡슐을 그대로 쓸 때의 확장점. 없으면 기존 사령관 길이다. */
  readonly allowedCommodoreIds?: readonly string[];
  readonly attachmentPort?: ComposerAttachmentPort;
  readonly attachmentLimits?: ComposerAttachmentLimits;
  /**
   * 캡슐 안 오른쪽(보내기 버튼 왼쪽)에 서는 요약 슬롯 — 데스크톱 사령관 대화가 호스트의 `composer` 슬롯에서 받은
   * 사용 한도 요약(`trailing`)을 넘긴다. 폰·TaskForce·Theater Inbox 입력창은 넘기지 않는다.
   */
  readonly trailing?: ReactNode;
  /** 입력란의 접근성 이름 — 없으면 사령관에게 보내는 말로 읽힌다(TaskForce처럼 다른 대상에 쓸 때 넘긴다). */
  readonly ariaLabel?: string;
  /**
   * 사령관 1:1 대화의 CLI 문(C1) — 입력창 위 상태 줄을 세우고, CLI가 없거나 로그인이 없으면 보내기를 막는다.
   * TaskForce·Theater Inbox의 같은 캡슐은 넘기지 않는다(그 표면은 이번 범위 밖).
   */
  readonly cliGate?: boolean;
  /** 대화의 최신 실패가 CLI 원인이면 그 원인 — 새로 바뀔 때 C1 상태 줄을 다시 읽는다. */
  readonly cliFailure?: "missing" | "signedout" | null;
  readonly sender?: (input: { readonly text: string; readonly attachmentIds: readonly string[]; readonly references: readonly (string | { readonly kind: "commodore"; readonly id: string })[] }) => Promise<void>;
}

/** 터치 기기의 화면 키보드에서는 Enter 가 줄바꿈이다 — 보내기는 원으로 한다. 하드웨어 키보드(정밀 포인터)는 Enter 로 보낸다. */
const touchFirst = () => typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true;

export function CommodoreComposer(props: CommodoreComposerProps) {
  const activeServer = useOptionalActiveServerStore() ?? getActiveServer();
  // Theater·활성 서버가 바뀌면 /clear 확인·메뉴·조합 상태도 새 대화의 것이 된다. 초안만 서버별 외부 메모리에서 복원한다.
  return <CommodoreComposerBody key={`${activeServer?.id ?? ""}:${props.theaterId}`} server={activeServer} {...props} />;
}

/**
 * 캡슐은 지휘관 대화 입력창(그룹 입력창)과 같은 부품이다 — 왼쪽 「+」 원, 가운데 입력, 오른쪽 요약·보내기 원, 캡슐 맨 위 첨부 줄,
 * 입력창 위 한 줄 안내. 외형·첨부 문구는 SDK(`Execution composer primitives`)가 한 벌로 가진다. 「+」 메뉴의 둘째 행만 사령관의 것
 * (「지휘관 참조」)이다.
 */
function CommodoreComposerBody({ server, t, theaterId, active, running = false, phone, topEntries, decisionDock, placeholder, onFail, onClear, allowedCommodoreIds, attachmentPort, attachmentLimits, sender, ariaLabel, trailing, cliGate = false, cliFailure = null }: CommodoreComposerProps & { readonly server: ServerStore | null }) {
  const accent = useAvatarAccent(commodoreAvatarKey(theaterId));
  const ct = composerT(commodoreLanguage());
  const draft = commodoreDraft(theaterId, attachmentPort, attachmentLimits, server);
  const { text, references, sending, budgetNotice } = useSyncExternalStore(draft.subscribe, draft.read, draft.read);
  // CLI 문은 사령관 1:1 대화만 세운다 — TaskForce·Inbox의 같은 캡슐은 이번 범위 밖이다.
  const cli = useCommodoreCliStatus(theaterId, cliGate, cliFailure);
  const cliBlocked = cliGate && cliGateBlocks(cli.status);
  const attachmentSnap = useComposerAttachmentSnapshot(draft.attachments);
  const attachments = attachmentSnap.items;
  const quotes = useComposerQuotes(draft.quotes);
  const value = useMemo(() => ({ text, references }), [text, references]);
  const setValue = (next: { readonly text: string; readonly references: readonly CommodoreReference[] }) => draft.update({ text: next.text, references: next.references, textRevision: draft.read().textRevision + 1 });
  const setSending = (value: boolean) => draft.update({ sending: value });
  const setBudgetNotice = (value: string | null) => draft.update({ budgetNotice: value });
  const composing = useRef(false);
  const inputRef = useRef<CommodoreReferenceInputHandle | null>(null);
  // 결정 한 줄의 「범위 넓히기」가 이 입력창의 글을 한마디로 가져간다 — 읽기·비우기·초점의 손잡이만 맡긴다.
  useEffect(() => registerComposerDraft(theaterId, {
    read: () => { const current = draft.read(); return { text: referencePlainText(current.text, current.references.map(({ id, title }) => ({ id, label: title }))), revision: current.textRevision, sending: current.sending }; },
    clear: (revision) => { if (draft.read().textRevision === revision) draft.update({ text: "", references: [] }); },
    focus: () => inputRef.current?.focus({ preventScroll: true }),
    reserve: (on) => draft.update({ sending: on }),
  }), [theaterId, draft]);
  const clear = useClearConfirmation(theaterId, onFail, onClear);
  const clearKey = useReleasedKey();
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [menuOpen, setMenuOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const stop = () => {
    if (!running || stopping || (phone && !phone.online)) return;
    onClear();
    setStopping(true);
    void stopCommodore(theaterId).catch((error) => { if (mounted.current) onFail(error); }).finally(() => { if (mounted.current) setStopping(false); });
  };
  const plusRootRef = useRef<HTMLDivElement | null>(null);
  const plusRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const menuId = `commodore-composer-menu-${theaterId}`;
  // 폰은 연결이 끊기면 잠근다. 데스크톱은 /clear와 초안 편집을 위해 입력을 열어 둔다.
  const usable = active && (phone ? phone.online : true);
  const surface = useConversationSurface();
  const handledFocus = useRef(0);
  const focusRequest = surface?.params.focusComposer === true && (
    (surface.surfaceId === "commodore" && surface.params.commodoreId === theaterId && !surface.params.readOnly)
    || (surface.surfaceId === "taskforce" && surface.params.taskforceId === theaterId)
  ) ? surface.nonce : 0;
  // 데이터가 늦게 와서 컴포저가 뒤늦게 서도 선택 요청을 소비한다. 같은 요청으로 초안을 다시 그릴 때는 포커스를 빼앗지 않는다.
  useLayoutEffect(() => {
    if (phone || !focusRequest || handledFocus.current === focusRequest || sending || clear.busy || !inputRef.current) return;
    inputRef.current.focus({ preventScroll: true });
    handledFocus.current = focusRequest;
  }, [focusRequest, phone, sending, clear.busy]);
  const finishSentDraft = (sentKeys: readonly string[], sentRevision: number, discardSent: boolean, sentQuoteKeys: readonly string[] = []) => {
    const current = draft.read();
    draft.attachments.releaseSent(sentKeys, discardSent);
    draft.quotes.releaseSent(sentQuoteKeys);
    draft.update({
      ...(current.textRevision === sentRevision ? { text: "", references: [] } : {}),
    });
  };
  const plusAnchorRefs = useMemo(() => [plusRootRef] as const, []);
  usePopupDismiss({
    open: menuOpen,
    surfaceRef: menuRef,
    anchorRefs: plusAnchorRefs,
    outsidePolicy: "topmost",
    onDismiss: (reason) => {
      setMenuOpen(false);
      if (reason === "escape") plusRef.current?.focus();
    },
  });
  useEffect(() => {
    if (!menuOpen) return;
    menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const doc = getOwnerDocument(menuRef.current) ?? document;
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Tab") setMenuOpen(false);
      else if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
        event.preventDefault();
        const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
        const at = items.indexOf(doc.activeElement as HTMLButtonElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : at < 0 ? 0 : (at + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
        items[next]?.focus();
      }
    };
    doc.addEventListener("keydown", key);
    return () => { doc.removeEventListener("keydown", key); };
  }, [menuOpen]);
  useEffect(() => { if (!usable) setMenuOpen(false); }, [usable]);
  const addFiles = (files: readonly File[]) => {
    if (!usable || draft.read().sending || clear.busy) return;
    setBudgetNotice(null);
    draft.attachments.add(files, (file) => file.name.trim().length > 0 ? file.name : ct("composer.attach.pasted"));
  };
  // 수신함 — 받을 수 있을 때만 꺼낸다(잠긴 동안 맡겨진 것은 풀리면 선다). 최신 판정을 읽도록 ref 로 잇는다.
  const takeInbox = useRef<() => void>(() => undefined);
  takeInbox.current = () => {
    if (!usable || draft.read().sending || clear.busy) return;
    const files = drainCommodoreInbox(theaterId, server);
    if (files.length === 0) return;
    addFiles(files);
    if (!phone) inputRef.current?.focus();
  };
  useEffect(() => subscribeCommodoreInbox(theaterId, () => takeInbox.current(), server), [theaterId, server]);
  useEffect(() => subscribeCommodoreDraftFocus(theaterId, () => {
    if (phone) return;
    window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
  }, server), [theaterId, phone, server]);
  // 다른 표면이 인용을 붙이면 커서가 이 입력창으로 온다(폰은 화면 키보드를 올리지 않는다). 처음 서는 순간의 기존 칩은 초점을 가져가지 않는다.
  const quoteCount = useRef(quotes.length);
  useEffect(() => {
    if (quotes.length > quoteCount.current && !phone) inputRef.current?.focus();
    quoteCount.current = quotes.length;
  }, [quotes.length, phone]);
  useEffect(() => { takeInbox.current(); }, [usable, sending, clear.busy]);
  const uploading = attachments.some((item) => item.uploading);
  // /clear 는 데스크톱 입력창의 길이다 — 폰에서는 두 번 눌러 확정하는 안내를 둘 자리가 없어 보통 말로 보낸다(지금과 같다).
  const isClear = !phone && text.trim() === "/clear";
  const armed = (usable || isClear) && (!!text.trim() || (!isClear && quotes.length > 0)) && !sending && !clear.busy && !uploading && !cliBlocked;
  // 그룹 채팅 입력창(`group-composer.tsx`)처럼 턴 진행 중이고 보낼 내용(글·첨부·인용)이 없을 때만 한 자리 버튼을 정지로 바꾼다.
  const stopMode = running && !text.trim() && attachments.length === 0 && quotes.length === 0 && !sending && !clear.busy;
  const send = () => {
    const typed = text.trim();
    const sentQuotes = draft.quotes.read();
    // 인용은 문면 끝 줄로 합성된다 — 사령관 기록은 그 줄을 떼어 칩으로 세운다(`commodore-chat.ts`).
    const message = composeQuotedPrompt(typed, composerQuoteValues(sentQuotes)).trim();
    // 폰에서 빈 입력으로 원을 누르면 입력칸에 초점만 간다(FD-19).
    if (phone && !message) { inputRef.current?.focus(); return; }
    if (draft.read().sending || uploading || clear.busy) return;
    const sent = draft.read();
    const sentItems = draft.attachments.read().items;
    const sentKeys = sentItems.map((item) => item.key);
    if (isClear) {
      if (clear.armed) setSending(true);
      void clear.request().then((cleared) => { if (cleared) finishSentDraft(sentKeys, sent.textRevision, true); }).finally(() => setSending(false));
      return;
    }
    if (!usable || !message) return;
    // CLI가 없거나 로그인이 없으면 초안만 남긴다 — 상태 줄이 이유와 해결 동선을 이미 말한다.
    if (cliBlocked) return;
    onClear(); setBudgetNotice(null); setMenuOpen(false);
    setSending(true);
    // 보내는 동안의 말풍선은 토큰 대신 「@제목」 평문이다 — 확정 줄이 오면 기록이 같은 자리에 토큰을 세운다.
    phone?.onPending({
      key: Date.now(),
      text: referencePlainText(typed, sent.references.map(({ id, title }) => ({ id, label: title }))),
      at: Date.now(),
      images: sentItems.map((item) => ({ key: item.key, name: item.name, url: item.previewUrl })),
    });
    const ids = draft.attachments.ids();
    const references = sent.references.map((reference) => reference.kind === "commodore" ? { kind: "commodore" as const, id: reference.id } : reference.id);
    // 실패하면 쓴 말과 이미지는 남는다 — 입력창 위 안내 줄이 이유를 말한다. 만료만 칩을 걷는다.
    const deliver = sender ? sender({ text: message, attachmentIds: ids, references }) : messageCommodore(theaterId, message, ids, references);
    void deliver.then(() => finishSentDraft(sentKeys, sent.textRevision, false, sentQuotes.map((quote) => quote.key))).catch((error) => {
      if (draft.attachments.noteSendFailure(error, ids) === "expired") return;
      if (error instanceof Error && error.message === "attachment_budget_exceeded") setBudgetNotice(ct("composer.attach.commodoreBudget"));
      else if (mounted.current) onFail(error);
    }).finally(() => {
      setSending(false);
      phone?.onPending(null);
      // 폰은 화면 키보드를 다시 올리지 않는다 — 보낸 뒤 기록을 읽는 자리다.
      if (mounted.current && !phone) inputRef.current?.focus({ preventScroll: true });
    });
  };
  const failure = phone?.failure ?? null;
  const capsule = (
    <div className={`fc-composer-capsule objectives-commodore-composer${active ? "" : " is-inactive"}${phone && !usable ? " is-disabled" : ""}${attachments.length ? " has-attachments" : ""}${trailing ? " has-trailing" : ""}${cliBlocked ? " is-cli-blocked" : ""}`} style={accent} onClick={(event) => { if (event.target === event.currentTarget) inputRef.current?.focus(); }}>
      <ComposerQuoteTray store={draft.quotes} t={ct} disabled={sending || clear.busy} onDone={() => inputRef.current?.focus()} />
      <ComposerAttachmentTray store={draft.attachments} t={ct} disabled={sending || clear.busy} />
      <div ref={plusRootRef} className="objectives-commodore-composer-plus-root">
        {menuOpen ? <ComposerMenu ref={menuRef} id={menuId} className="objectives-commodore-composer-menu" aria-label={ct("composer.more")}>
          <ComposerMenuItem glyph={<AttachImageIcon />} onClick={() => { setMenuOpen(false); fileRef.current?.click(); }}>{ct("composer.attach.image")}</ComposerMenuItem>
          <ComposerMenuItem glyph="@" keyHint="@" onClick={() => { setMenuOpen(false); inputRef.current?.openReferences(); }}>{t("commodore.reference.menu")}</ComposerMenuItem>
        </ComposerMenu> : null}
        <ComposerPlusButton ref={plusRef} aria-label={ct("composer.more")} title={ct("composer.more")} aria-expanded={menuOpen} aria-controls={menuOpen ? menuId : undefined} disabled={!usable || sending || clear.busy} onClick={() => setMenuOpen((open) => !open)} onKeyDown={(event) => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setMenuOpen(true); } }} />
        <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(event) => { addFiles(Array.from(event.target.files ?? [])); event.target.value = ""; if (!phone) inputRef.current?.focus(); }} />
      </div>
      {/* 본문 속 지휘관 참조('@')를 품는 입력 — 높이는 CSS 가 내용만큼 자라게 하고(max-height 에서 멈춤), 맞춤법 밑줄은 채팅·새 세션
          입력처럼 끈다. 한글 조합 중 Enter 는 보내지 않는다(조합 상태는 이 컴포저도 따로 센다). */}
      <CommodoreReferenceInput
        ref={inputRef}
        t={t}
        theaterId={theaterId}
        {...(phone ? { phone: true } : {})}
        {...(allowedCommodoreIds ? { allowedCommodoreIds } : {})}
        className="fc-composer-input objectives-commodore-composer-input"
        value={value}
        disabled={clear.busy || sending || (phone ? !usable : false)}
        onFiles={addFiles}
        isFile={isComposerAttachmentCandidate}
        ariaDescribedBy={active ? undefined : `objectives-commodore-composer-idle-${theaterId}`}
        placeholder={cliBlocked ? t("commodore.cli.gate.placeholder") : placeholder ?? composerQuotePlaceholder(quotes.length, ct) ?? t("commodore.composer.placeholder")}
        ariaLabel={ariaLabel ?? t("commodore.composer.aria")}
        onChange={(next) => { setValue(next); clear.disarm(); if (draft.read().budgetNotice) setBudgetNotice(null); if (draft.attachments.read().notice) draft.attachments.clearNotice(); }}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }}
        onKeyDown={(event) => { if (isClear && !clearKey.down(event)) return; if (event.key === "Enter" && !event.shiftKey && !composing.current && !event.nativeEvent.isComposing && !(phone && touchFirst())) { event.preventDefault(); send(); } }}
        onKeyUp={clearKey.up}
        onBlur={() => { clearKey.up(); clear.disarm(); }}
      />
      {trailing}
      {stopMode ? (
        <ComposerSendButton className="is-stop" aria-label={t("commodore.composer.stop")} title={t("commodore.composer.stop")} disabled={stopping || clear.busy || (phone ? !phone.online : false)} onClick={stop}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" rx="1.5" fill="currentColor" /></svg>
        </ComposerSendButton>
      ) : (
        /* 폰의 빈 원은 흐리지만 눌린다 — 누르면 입력칸으로 초점만 간다(FD-19). 올리는 중·보내는 중에는 잠긴다. */
        <ComposerSendButton
          className={armed ? undefined : "is-idle"}
          aria-label={cliBlocked ? t("commodore.cli.gate.sendBlocked") : t("commodore.composer.send")}
          title={cliBlocked ? t("commodore.cli.gate.sendBlocked") : t("commodore.composer.send")}
          disabled={cliBlocked || (phone ? !usable || sending || uploading || clear.busy : !armed)}
          onKeyDown={(event) => { if (isClear) clearKey.down(event); }}
          onKeyUp={clearKey.up}
          onClick={send}
        />
      )}
    </div>
  );
  return (
    <>
    {failure ? <ComposerNotice tone="danger" text={failure} dismissLabel={ct("composer.notice.dismiss")} onDismiss={onClear} />
      : (budgetNotice ?? composerAttachmentNoticeText(attachmentSnap.notice, ct)) ? <ComposerNotice tone="warn" text={budgetNotice ?? composerAttachmentNoticeText(attachmentSnap.notice, ct) ?? ""} dismissLabel={ct("composer.notice.dismiss")} onDismiss={() => { setBudgetNotice(null); draft.attachments.clearNotice(); inputRef.current?.focus(); }} /> : null}
    {decisionDock?.card}
    {decisionDock ? decisionDock.line : topEntries}
    {cliGate && cli.status ? <CommodoreCliGate t={t} status={cli.status} checking={cli.checking} recheck={cli.recheck} /> : null}
    {capsule}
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
    const raw = hasTransitionalStorage() ? getTransitionalStorage().device.get(DESCRIPTION_BOX_HEIGHT_KEY) : null;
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
    if (hasTransitionalStorage()) {
      getTransitionalStorage().device.set(DESCRIPTION_BOX_HEIGHT_KEY, JSON.stringify(rounded));
    }
  } catch { /* ignore */ }
}

/**
 * 사람이 적는 이 사령관 소개 — 데스크톱 신경망의 설명 노드 상세와 폰 정보 화면 맨 위가 함께 쓴다. 사령관은 읽기만 하고, 저장하면 개정이
 * 오르며 사령관을 깨운다.
 */
export function CommodoreDescription({ t, commodoreId, description, onFail, onClear, phone = false, online = true, autoEditKey }: { readonly t: T; readonly commodoreId: string; readonly description: { readonly text: string; readonly rev: number; readonly updatedAt: number }; readonly onFail: (error: unknown) => void; readonly onClear: () => void; readonly phone?: boolean; readonly online?: boolean; readonly autoEditKey?: number }) {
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
    if (phone) return;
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
  }, [editing, phone]);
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
  const preview = <button ref={previewRef} type="button" className={description.text ? "objectives-commodore-description-preview" : phone ? "objectives-cm-gr objectives-cm-intel-add commodore-theaters-phone-add" : "commodore-theaters-add"} title={description.text ? t("commodore.description.edit") : undefined} disabled={!online} onClick={() => { onClear(); setEditing(true); }}>
    {description.text || <><span className={phone ? "objectives-cm-intel-plus" : "objectives-row-ic objectives-plus"} aria-hidden="true"><PlusGlyph /></span><span className={phone ? "objectives-cm-gr-tx" : undefined}>{t("commodore.description.add")}</span></>}
  </button>;
  return (
    <section className="objectives-commodore-section objectives-commodore-panel-section">
      <div className="objectives-commodore-panel-head">
        <h3 className="objectives-commodore-panel-title"><label htmlFor={editing ? fieldId : undefined}>{t("commodore.description.label")}</label></h3>
        {description.text ? <span className="objectives-commodore-panel-meta">{t("commodore.description.rev", { rev: description.rev, time: clockTime(description.updatedAt) })}</span> : null}
      </div>
      {editing ? <>
        <SyncedTextarea ref={fieldRef} id={fieldId} className={phone ? "objectives-cm-field is-tall" : "objectives-commodore-input is-tall"} value={draft} maxLength={8_000} readOnly={saving} placeholder={t("commodore.description.placeholder")} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape" && !event.nativeEvent.isComposing && !saving) { event.preventDefault(); event.stopPropagation(); cancel(); } }} />
        <div className="objectives-commodore-description-actions">
          <button type="button" className={phone ? "objectives-cm-pill" : "objectives-btn"} disabled={saving} onClick={cancel}>{t("commodore.description.cancel")}</button>
          <button type="button" className={phone ? "objectives-cm-pill is-inverse" : "objectives-btn"} disabled={saving || !dirty || !online} onClick={save}>{t("commodore.description.save")}</button>
        </div>
      </> : phone && !description.text ? <div className="objectives-cm-grp">{preview}</div> : preview}
    </section>
  );
}

/* ── 정보 ─────────────────────────────────────────────────────────────── */

/** 자리 편집 입력이 열리면 커서를 글 끝에 둔다 — 고치기는 대개 덧붙이기다. 모듈 함수라 ref 는 붙을 때 한 번만 불린다. */
export function focusAtEnd(element: HTMLTextAreaElement | null): void {
  if (!element) return;
  element.focus();
  element.setSelectionRange(element.value.length, element.value.length);
}

/**
 * 「+ 정보 추가」 한 줄의 입력 — 데스크톱 신경망의 정보 노드와 폰 정보 화면이 함께 쓴다. 초안은 시트를 닫아도 남는다. Enter 는 추가, Shift+Enter 는
 * 줄바꿈이고 한글 조합 중의 Enter 는 넘긴다. 폰의 화면 키보드(굵은 포인터)에서는 Enter 가 줄바꿈이라 추가는 곁의 단추로 한다.
 * 추가하는 동안 고쳐 쓴 글은 지우지 않는다.
 */
export function useCommodoreIntelAdd(theaterId: string, { phone = false, online = true, onFail, onClear }: { readonly phone?: boolean; readonly online?: boolean; readonly onFail: (error: unknown) => void; readonly onClear: () => void }) {
  const [draft, setDraft] = useState(() => sheetDraft(theaterId).intel);
  useEffect(() => { rememberSheetDraft(theaterId, { intel: draft }); }, [theaterId, draft]);
  const [adding, setAdding] = useState(false);
  const composing = useRef(false);
  const add = () => {
    const value = draft.trim();
    if (!value || adding || !online) return;
    onClear();
    setAdding(true);
    void addCommodoreIntel(theaterId, value).then(() => setDraft((current) => (current === draft ? "" : current))).catch(onFail).finally(() => setAdding(false));
  };
  return {
    draft,
    adding,
    add,
    field: {
      value: draft,
      maxLength: 4_000,
      rows: 1,
      readOnly: adding,
      onChange: (event: { readonly target: { readonly value: string } }) => setDraft(event.target.value),
      onCompositionStart: () => { composing.current = true; },
      onCompositionEnd: () => { composing.current = false; },
      onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key !== "Enter" || event.shiftKey || event.altKey) return;
        if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229 || (phone && touchFirst())) return;
        event.preventDefault();
        add();
      },
    },
  };
}

export function CommodoreIntel({ t, theaterId, intel, sources, selectedId, focusAddKey, onFail, onClear }: {
  readonly t: T;
  readonly theaterId: string;
  readonly intel: readonly { readonly id: string; readonly at: number; readonly source: string; readonly text: string; readonly editedAt?: number | undefined }[];
  readonly sources: readonly { readonly id: string; readonly kind: string; readonly label: string; readonly locator: string }[];
  /** 신경망에서 고른 정보 항목 — 목록에서 같은 줄을 은은히 짚어 편집·삭제 대상을 바로 찾게 한다. */
  readonly selectedId?: string | null;
  /** 요약·빈 상태에서 「+ 정보 추가」를 눌렀을 때 입력창으로 바로 초점을 옮긴다. */
  readonly focusAddKey?: number;
  readonly onFail: (error: unknown) => void;
  readonly onClear: () => void;
}) {
  const editing = useCommodoreIntelEdits(theaterId, intel, { onClear });
  const adder = useCommodoreIntelAdd(theaterId, { onFail, onClear });
  const addInputRef = useRef<HTMLTextAreaElement | null>(null);
  const lastFocusAddKey = useRef(0);
  useEffect(() => {
    if (!focusAddKey || focusAddKey === lastFocusAddKey.current) return;
    lastFocusAddKey.current = focusAddKey;
    const frame = window.requestAnimationFrame(() => addInputRef.current?.focus({ preventScroll: true }));
    return () => window.cancelAnimationFrame(frame);
  }, [focusAddKey]);
  const hintId = `objectives-commodore-intel-add-hint-${theaterId}`;
  const sourceLabel = (source: string) => source === "person" ? t("commodore.intel.fromYou") : sources.find((candidate) => candidate.id === source)?.label ?? source;
  const day = (at: number) => { const date = new Date(at); return `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; };
  // 구분선(앞 섹션과의 경계) 하나 밑에 정보 목록과 「+ 정보 추가」가 한 덩어리로 선다.
  // 정보 출처 목록은 보이지 않는다(아직 없는 기능) — 출처가 단 항목의 이름표에만 `sources` 를 쓴다.
  return (
    <div className="objectives-commodore-section objectives-commodore-panel-section">
      <h3 className="objectives-commodore-panel-title">{t("commodore.intel.label")}</h3>
      {intel.length === 0 ? <p className="objectives-commodore-hint">{t("commodore.intel.empty")}</p> : (
        <ul ref={editing.listRef} className="objectives-commodore-intel-list">
          {intel.map((item) => {
            const edit = editing.edits[item.id];
            // 출처와 「수정됨」은 한 덩어리로 줄을 넘긴다 — 사이 공백은 끊기지 않는 공백이다.
            const meta = <span className="objectives-commodore-intel-source">{sourceLabel(item.source)}{item.editedAt !== undefined ? <span title={t("commodore.intel.editedAt", { time: `${day(item.editedAt)} ${clockTime(item.editedAt)}` })}>{"\u00a0·\u00a0"}{t("commodore.intel.edited")}</span> : null}</span>;
            if (edit) {
              const unchanged = edit.draft.trim() === item.text;
              return (
                <li key={item.id} className={`is-editing${selectedId === item.id ? " is-picked" : ""}`}>
                  <span className="objectives-commodore-intel-when">{day(item.at)}</span>
                  <div className="objectives-commodore-intel-edit">
                    <textarea
                      ref={focusAtEnd}
                      className="objectives-commodore-input objectives-commodore-intel-field"
                      value={edit.draft}
                      maxLength={4_000}
                      readOnly={edit.saving}
                      aria-label={t("commodore.intel.editField")}
                      onChange={(event) => editing.change(item.id, event.target.value)}
                      onKeyDown={(event) => {
                        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (!edit.saving) editing.cancel(item.id); return; }
                        // Enter 는 저장, Shift+Enter 는 줄바꿈 — 사령관 메시지 입력과 같은 손버릇이다.
                        if (event.key === "Enter" && !event.shiftKey && !event.altKey) { event.preventDefault(); editing.save(item.id); }
                      }}
                    />
                    {edit.error ? <p className="objectives-commodore-intel-error" role="alert">{t("commodore.failed", { code: errorWord(t, edit.error) })}</p> : null}
                    <div className="objectives-commodore-intel-edit-foot">
                      {meta}
                      <span className="objectives-commodore-hint">{t("commodore.intel.editHint")}</span>
                      <button type="button" className="objectives-commodore-text-button" disabled={edit.saving} onClick={() => editing.cancel(item.id)}>{t("commodore.intel.cancel")}</button>
                      <button type="button" className="objectives-btn" disabled={edit.saving || !edit.draft.trim() || unchanged} onClick={() => editing.save(item.id)}>{t(edit.saving ? "commodore.intel.saving" : "commodore.intel.save")}</button>
                    </div>
                  </div>
                </li>
              );
            }
            return (
              <li key={item.id} className={selectedId === item.id ? "is-picked" : undefined}>
                <span className="objectives-commodore-intel-when">{day(item.at)}</span>
                {/* 본문을 누르면 그 자리에서 고친다 — 글을 끌어 고른 뒤의 클릭은 복사하려는 것이라 열지 않는다. */}
                <span className="objectives-commodore-intel-text is-editable" onClick={() => { if (!window.getSelection()?.toString()) editing.open(item.id); }}>{item.text}{meta}</span>
                <span className="objectives-commodore-intel-actions">
                  <button type="button" className="objectives-commodore-text-button" {...{ [INTEL_EDIT_ATTRIBUTE]: item.id }} aria-label={t("commodore.intel.editAria")} onClick={() => editing.open(item.id)}>{t("commodore.intel.edit")}</button>
                  <button type="button" className="objectives-commodore-text-button" aria-label={t("commodore.intel.removeAria")} onClick={() => { onClear(); void removeCommodoreIntel(theaterId, item.id).catch(onFail); }}>{t("commodore.intel.remove")}</button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {/* 「+ 임무 추가」와 같은 한 줄 — 테두리 없는 입력의 자리표가 이름을 대신하고, 글이 길면 줄이 내용만큼 자란다. */}
      <div className="objectives-commodore-intel-add">
        <span className="objectives-row-ic objectives-plus" aria-hidden="true"><PlusGlyph /></span>
        <div className="objectives-commodore-intel-add-body">
          <textarea
            ref={addInputRef}
            {...adder.field}
            aria-label={t("commodore.intel.add")}
            placeholder={t("commodore.intel.add")}
            {...(adder.draft.trim() ? { "aria-describedby": hintId } : {})}
          />
          {adder.draft.trim() ? <p id={hintId} className="objectives-commodore-hint">{t("commodore.intel.addHint")}</p> : null}
        </div>
      </div>
    </div>
  );
}
