import { commodoreAliasEditor } from "../../integration/commodore-identity.js";
import { useEffect, useId, useRef, useState } from "react";

import type { MobileConfirmSpec } from "../../../../../features/workspace/shared/mobile.js";
import { addCommodoreTheaterFromPath } from "../../../../../features/commodore/client/theaters-api.js";
import { describeTheaterRegistrationError } from "../../integration/failure-notices.js";
import { requestCommodoreCreate } from "../../../../../features/commodore/client/commodore-create-modal.js";
import { requestTaskforceCreate } from "../../../../../features/commodore/client/taskforce/taskforce.js";
import { useTaskforceExperiment } from "../../../../../features/commodore/client/taskforce/state.js";
import { taskforceT } from "../../../../../features/commodore/client/taskforce/i18n.js";
import { CommodoreDeleteFlow } from "../../../../../features/commodore/client/commodore-delete-body.js";
import { announceCommodoreDeletion, subscribeCommodoreLifecycle, wasCommodoreRemoved } from "../../../../../features/commodore/client/commodore-delete-events.js";
import { commodoreSectionLabel, readCommodoreList, refreshCommodoreList, setZoneCommodore, useCommodoreList, useCommodoreSidebarLayout, useMobileCommodoreSelection, selectMobileCommodore } from "../../../../../features/commodore/client/commodore-list.js";
import { openCommodoreMobile } from "../../../../../features/commodore/client/commodore-state.js";
import { useCommodoreSidebarCommands } from "../../../../../features/commodore/client/sidebar-sections.js";
import { useConsoleLocale, useT } from "../../i18n/index.js";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import { commodoreAvatarKey, isPromotedBaseId, mongleVoiceOf, pickMongleBase } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { setMongleLook, useMongleLook } from "../../../../../features/workspace/client/avatar-events.js";
import { MongleAvatarPicker, type MongleAvatarPreviewState } from "../../../../../features/workspace/client/components/mongle-avatar-picker.js";
import { MongleAvatar } from "../../../../../features/workspace/client/components/mongle-avatar.js";
import { useMobileAppearance } from "../../integration/mobile-appearance-store.js";
import { useHostCapabilities } from "../../integration/use-host-capabilities.js";
import {
  useOptionalActiveServerStore,
  useOptionalScreenRuntime,
  useOptionalScreenSlots,
  useOptionalServerStores,
  useOptionalSlotValue,
  useSlotValue,
} from "../../runtime/screen-context.js";
import { describeServerAddResult } from "../../runtime/server-add-result.js";
import { useServerAttention } from "../../runtime/server-attention.js";
import { serverStatusMessageKey, serverUrgentCount } from "../../runtime/server-navigation.js";
import { resolveServerMark, type ServerStore } from "../../runtime/server-store.js";
import type { ServerAddResult } from "../../../../../slots/index.js";

type ServerAddFailure = Extract<ServerAddResult, { readonly ok: false }>;
import { mobileHomeCommodoreId } from "./mobile-destinations.js";
import type { ConsoleState } from "../../integration/types.js";
import { pushBackLayer } from "./mobile-back.js";
import { MobileFolderSheet } from "./mobile-folder-sheet.js";
import { MobileSettingsPage } from "./mobile-settings-page.js";
import { MobileIcon } from "./mobile-icons.js";
import { showMobileToast } from "./mobile-toast.js";
import { MobileMonogram } from "./mobile-monogram.js";
import { pushOverlayHistory, releaseOverlayHistory } from "./mobile-overlay-history.js";
import { MobileSheet } from "./mobile-sheet.js";
import { getMobileSheetStack, closeMobileSheets, popMobileSheet, pushMobileSheet, setMobileListTheater, useMobileSheetStack } from "./mobile-store.js";

/**
 * 하단 시트의 호스트. 쌓인 시트 가운데 맨 위 하나만 그리고, 닫으면 앞 시트로 돌아간다.
 * 쌓인 시트 전체가 history 항목 하나를 든다.
 */
export function MobileSheetHost({ state }: { readonly state: ConsoleState }) {
  const t = useT();
  const stack = useMobileSheetStack();
  const depth = stack.length;
  const historyIdRef = useRef<number | null>(null);

  useEffect(() => {
    if (depth === 0) {
      if (historyIdRef.current !== null) { releaseOverlayHistory(historyIdRef.current); historyIdRef.current = null; }
      return;
    }
    // 시트가 열려 있는 동안은 하드웨어 뒤로가 맨 위 시트를 먼저 닫는다.
    const back = () => {
      const current = getMobileSheetStack().at(-1);
      if (current?.kind === "custom" && current.onBack) current.onBack(); else popMobileSheet();
    };
    const releaseLayer = pushBackLayer(back);
    // 확인 패널의 뒤로·busy 무시는 스택 깊이를 바꾸지 않는다. 이미 걷힌 history 항목도 다시 받친다.
    const fromHistory = () => {
      historyIdRef.current = null;
      back();
      if (getMobileSheetStack().length) historyIdRef.current = pushOverlayHistory(fromHistory);
    };
    if (historyIdRef.current === null) historyIdRef.current = pushOverlayHistory(fromHistory);
    return releaseLayer;
  }, [depth]);

  const top = stack.at(-1);
  if (!top) return null;
  if (top.kind === "rename") return <RenameSheet key={top.objectiveId} state={state} objectiveId={top.objectiveId} />;
  if (top.kind === "console") return <ConsoleSheet />;
  if (top.kind === "create") return <CreateSheet state={state} />;
  if (top.kind === "profile") return <ProfileSheet />;
  if (top.kind === "custom") return <>{top.render(popMobileSheet)}</>;
  if (top.kind === "confirm") return <ConfirmSheet spec={top.spec} resolve={top.resolve} />;
  if (top.kind === "folder") return <FolderSheetWithTarget onClose={popMobileSheet} />;
  return <TheaterSheet />;
}

function FolderSheetWithTarget({ onClose }: { readonly onClose: () => void }) {
  const t = useT();
  const commodores = useCommodoreList();
  const fallback = t("sidebar.commodore.fallback");
  const targets = commodores.map((commodore) => ({ commodoreId: commodore.commodoreId, label: commodoreSectionLabel(commodore, fallback) }));
  return (
    <MobileFolderSheet
      onClose={onClose}
      commodores={targets}
      initialCommodoreId={mobileHomeCommodoreId()}
      onConfirm={(path, commodoreId) => { closeMobileSheets(); void addTheaterWithToast(path, t, commodoreId); }}
    />
  );
}

/** 사령관이 있으면 고른(또는 기본) 사령관 목록에 더한다. 사령관이 없으면 새 사령관 만들기 흐름으로 이어진다. */
async function addTheaterWithToast(path: string, t: ReturnType<typeof useT>, preferredCommodoreId?: string | null): Promise<void> {
  const commodoreId = preferredCommodoreId ?? mobileHomeCommodoreId() ?? readCommodoreList()[0]?.commodoreId ?? null;
  if (!commodoreId) {
    requestCommodoreCreate();
    return;
  }
  try {
    const theaterId = await addCommodoreTheaterFromPath(commodoreId, path);
    if (!theaterId) return;
    await refreshCommodoreList();
    const label = readCommodoreList().find((row) => row.commodoreId === commodoreId)?.theaters.find((row) => row.theaterId === theaterId)?.label;
    if (label) showMobileToast(t("mobile.toast.theaterAdded", { name: label }));
  } catch (error) { showMobileToast(describeTheaterRegistrationError(error, t)); }
}

/** S-13 — 입력칸 하나. 저장하면 닫히고 토스트가 알린다. 빈 문자열은 저장하지 않는다. */
function RenameSheet({ state, objectiveId }: { readonly state: ConsoleState; readonly objectiveId: string }) {
  const t = useT();
  const capabilities = useHostCapabilities();
  const activeServer = useOptionalActiveServerStore();
  const activeServerRef = useRef(activeServer);
  activeServerRef.current = activeServer;
  const objectiveRecord = state.objectiveRecords.find((item) => item.id === objectiveId);
  const [value, setValue] = useState(objectiveRecord?.title ?? "");
  const [saving, setSaving] = useState(false);
  const trimmed = value.trim();
  const save = () => {
    if (trimmed === "" || saving) return;
    const originServer = activeServerRef.current;
    setSaving(true);
    void capabilities.objectiveRecords.rename(objectiveId, trimmed)
      .then(() => {
        if (activeServerRef.current !== originServer) return;
        closeMobileSheets();
        showMobileToast(t("mobile.toast.renamed"));
      })
      .catch(() => {
        if (activeServerRef.current === originServer) setSaving(false);
      });
  };
  return (
    <MobileSheet
      title={t("mobile.sheet.rename.title")}
      onClose={popMobileSheet}
      footer={<>
        <button type="button" className="mobile-pill-secondary" onClick={popMobileSheet}>{t("mobile.sheet.cancel")}</button>
        <button type="button" className="mobile-pill-secondary is-inverse" onClick={save} disabled={trimmed === "" || saving}>{t("mobile.sheet.save")}</button>
      </>}
    >
      <input
        className="mobile-field"
        value={value}
        aria-label={t("mobile.sheet.rename.aria")}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); save(); } }}
        autoFocus
      />
    </MobileSheet>
  );
}

/** 사령관 목록에서 전환한다. 빈 목록을 전역 Theater 등록부로 대체하지 않는다. */
function TheaterSheet() {
  const t = useT();
  const commodores = useCommodoreList();
  const selected = useMobileCommodoreSelection();
  const cancel = () => popMobileSheet();
  return (
    <MobileSheet title={t("sidebar.commodore.fallback")} onClose={cancel}>
      {commodores.map((commodore) => {
        const label = commodoreSectionLabel(commodore, t("sidebar.commodore.fallback"));
        return (
          <div key={commodore.commodoreId} className="mobile-sheet-row is-theater is-split">
            <button type="button" className="mobile-sheet-row-main" aria-current={selected === commodore.commodoreId ? "true" : undefined} onClick={() => { selectMobileCommodore(commodore.commodoreId); const home = commodore.theaters.find((theater) => theater.theaterId)?.theaterId ?? null; setMobileListTheater(home ? { commodoreId: commodore.commodoreId, theaterId: home } : null); closeMobileSheets(); }}>
              <span className="mobile-sheet-row-copy"><strong>{label}</strong></span>
            </button>
            <button type="button" className="mobile-sheet-kebab" aria-label={t("sidebar.theater.actionsMenuAria", { theater: label })} onClick={() => pushMobileSheet({ kind: "custom", render: (dismiss) => <CommodoreRowActions commodoreId={commodore.commodoreId} label={label} alias={commodore.alias ?? ""} onClose={dismiss} /> })}>
              <MobileIcon name="kebab" />
            </button>
          </div>
        );
      })}
      <button type="button" className="mobile-sheet-row" onClick={() => runAfterSheetRelease(requestCommodoreCreate)}>
        <span className="mobile-sheet-row-glyph"><MobileIcon name="plus" /></span>
        <span className="mobile-sheet-row-copy"><strong>{t("mobile.create.commodore")}</strong></span>
      </button>
      <TaskforceCreateSheetRow />
      <div className="mobile-sheet-sep" role="separator" />
      <p className="mobile-sheet-hint">{t("mobile.sheet.commodore.actionsHint")}</p>
    </MobileSheet>
  );
}

/** 사령관 칩 시트의 ⋯. 설정(맨 위가 그 사령관의 Theater)과 이름·모양 별칭. 길게 누르기에 기대지 않는다. */
export function CommodoreRowActions({ commodoreId, label, alias, onClose }: { readonly commodoreId: string; readonly label: string; readonly alias: string; readonly onClose: () => void }) {
  const t = useT();
  // Theater 목록은 그 사령관 「설정」 맨 위에 있다 — 다른 사령관과 나누는 목록 시트를 따로 띄우지 않는다.
  // 시트의 history 항목이 걷힌 뒤에 옮긴다 — 먼저 옮기면 세부의 깊이 항목이 걷히는 시트 항목과 뒤엉켜 뒤로가 주소만 홈으로 돌린다.
  const openSettings = () => {
    setZoneCommodore(commodoreId);
    runAfterSheetRelease(() => openCommodoreMobile("settings", commodoreId, true));
  };
  useDismissRemovedCommodore(commodoreId, onClose);
  const openAppearance = () => openCommodoreLookSheet(commodoreId, label, alias);
  const layout = useCommodoreSidebarLayout();
  const currentSection = layout.sections.find((section) => section.id === layout.membership[commodoreId]);
  const openMove = () => pushMobileSheet({ kind: "custom", render: (dismiss) => <CommodoreSectionMoveSheet commodoreId={commodoreId} onClose={dismiss} /> });
  return (
    <MobileSheet title={label} onClose={onClose}>
      <button type="button" className="mobile-sheet-row" onClick={openSettings}>
        <span className="mobile-sheet-row-glyph"><MobileIcon name="spark" /></span>
        <span className="mobile-sheet-row-copy"><strong>{t("mobile.commodore.settings")}</strong></span>
      </button>
      <button type="button" className="mobile-sheet-row" onClick={openAppearance}>
        <span className="mobile-sheet-row-glyph"><MobileIcon name="pencil" /></span>
        <span className="mobile-sheet-row-copy"><strong>{t("sidebar.commodore.appearance")}</strong></span>
      </button>
      {layout.sections.length > 0 ? <button type="button" className="mobile-sheet-row" onClick={openMove}>
        <span className="mobile-sheet-row-glyph"><MobileIcon name="folder" /></span>
        <span className="mobile-sheet-row-copy"><strong>{t("sidebar.commodoreSection.move")}</strong><small>{currentSection?.name ?? t("sidebar.commodoreSection.none")}</small></span>
        <MobileIcon name="right" />
      </button> : null}
      <div className="mobile-sheet-sep" role="separator" />
      <button type="button" className="mobile-sheet-row is-danger" onClick={() => openCommodoreDeleteSheet(commodoreId)}>
        <span className="mobile-sheet-row-glyph"><MobileIcon name="trash" /></span>
        <span className="mobile-sheet-row-copy"><strong>{t("sidebar.commodore.delete")}</strong></span>
      </button>
    </MobileSheet>
  );
}

function CommodoreSectionMoveSheet({ commodoreId, onClose }: { readonly commodoreId: string; readonly onClose: () => void }) {
  const t = useT();
  const sections = useCommodoreSidebarCommands();
  useDismissRemovedCommodore(commodoreId, onClose);
  const current = sections.layout.membership[commodoreId] ?? null;
  const move = async (sectionId: string | null) => {
    // targetId 없는 이동은 대상 섹션 끝에 놓는다. 다른 창의 행 순서를 덮어쓰지 않는다.
    const result = await sections.run({ op: "move", rowId: commodoreId, sectionId });
    if (result) closeMobileSheets();
  };
  return <MobileSheet title={t("sidebar.commodoreSection.move")} onClose={onClose} dismissible={!sections.busy}>
    {sections.error ? <p className="mobile-sheet-error" role="alert">{t("sidebar.commodoreSection.error")}</p> : null}
    {[...sections.layout.sections, { id: null, name: t("sidebar.commodoreSection.none") }].map((section) => (
      <button key={section.id ?? "none"} type="button" className="mobile-sheet-row" aria-current={current === section.id ? "true" : undefined}
        disabled={sections.busy || current === section.id} onClick={() => { void move(section.id); }}>
        <span className="mobile-sheet-row-copy"><strong>{section.name}</strong></span>
        {current === section.id ? <MobileIcon name="check" className="mobile-sheet-check" /> : null}
      </button>
    ))}
  </MobileSheet>;
}

function useDismissRemovedCommodore(commodoreId: string, onClose: () => void): void {
  useEffect(() => {
    if (wasCommodoreRemoved(commodoreId)) { onClose(); return; }
    return subscribeCommodoreLifecycle((event) => { if (event.op === "removed" && event.commodoreId === commodoreId) onClose(); });
  }, [commodoreId, onClose]);
}

/** 삭제 확인 시트의 두 단계는 하나의 history 항목을 함께 쓴다. */
export function openCommodoreDeleteSheet(commodoreId: string): void {
  const control = { back: () => {} };
  pushMobileSheet({ kind: "custom", onBack: () => control.back(), render: (dismiss) => <CommodoreDeleteSheet commodoreId={commodoreId} dismiss={dismiss} control={control} /> });
}
function CommodoreDeleteSheet({ commodoreId, dismiss, control }: { readonly commodoreId: string; readonly dismiss: () => void; readonly control: { back: () => void } }) {
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  return <CommodoreDeleteFlow commodoreId={commodoreId} language={language} mobile onClose={dismiss} onBackHandler={(back) => { control.back = back; }}
    onComplete={(notice) => runAfterSheetRelease(() => announceCommodoreDeletion(notice))}
    renderFrame={(frame) => <MobileSheet title={frame.title} onClose={frame.close} full className="commodore-delete-sheet" focusInputOnTouch={false}
      dismissible={!frame.busy} scrimDismissible={frame.step === 1} describedBy={frame.questionId} footer={frame.footer}>{frame.body}</MobileSheet>} />;
}

export function openCommodoreLookSheet(commodoreId: string, label: string, alias: string): void {
  pushMobileSheet({ kind: "custom", render: (dismiss) => <CommodoreAliasSheet commodoreId={commodoreId} label={label} alias={alias} onClose={dismiss} /> });
}

function CommodoreAliasSheet({ commodoreId, label, alias, onClose }: { readonly commodoreId: string; readonly label: string; readonly alias: string; readonly onClose: () => void }) {
  useDismissRemovedCommodore(commodoreId, onClose);
  const t = useT();
  const locale = useConsoleLocale() === "ko" ? "ko" : "en";
  const look = useMongleLook(commodoreAvatarKey(commodoreId));
  const [value, setValue] = useState(alias);
  const [base, setBase] = useState(look.base);
  const [tone, setTone] = useState<IdentityTone | null>(look.tone);
  const [preview, setPreview] = useState<MongleAvatarPreviewState>("idle");
  const [saving, setSaving] = useState(false);
  const composingRef = useRef(false);
  const lookChanged = base !== look.base || tone !== look.tone;
  const save = () => {
    if (saving) return;
    const next = commodoreAliasEditor.clamp(value).trim();
    const saved = next.length > 0 ? next : null;
    const nameChanged = saved !== (alias || null);
    if (!nameChanged && !lookChanged) { onClose(); return; }
    setSaving(true);
    void (async () => {
      if (nameChanged) await commodoreAliasEditor.save(commodoreId, saved);
      if (lookChanged) {
        const wrote = await setMongleLook(commodoreAvatarKey(commodoreId), base, tone);
        if (!wrote) throw new Error("avatar");
      }
      void refreshCommodoreList();
      closeMobileSheets();
      // 진급 캐릭터로 응답 말투가 바뀌면 다음 턴부터 새 세션이 답한다는 안내를 함께 낸다.
      showMobileToast(lookChanged && mongleVoiceOf(look.base) !== mongleVoiceOf(base) ? t("avatar.editor.voiceNextTurn") : t(saved === null && nameChanged ? "mobile.toast.aliasCleared" : "mobile.toast.aliasSaved"));
    })().catch(() => setSaving(false));
  };
  return (
    <MobileSheet title={t("sidebar.commodore.appearance")} onClose={onClose}>
      {/* 고르는 모양·색·상태 미리보기를 연기하는 큰 얼굴 — 편집기 격자는 늘 대기 중 얼굴이다. */}
      <div className="mobile-avatar-hero"><MongleAvatar base={base} tone={tone} role="commodore" state={preview} size={88} label={label} decorative /></div>
      <input
        className="mobile-field"
        value={value}
        placeholder={label}
        aria-label={t("sidebar.theater.alias.inputAria", { theater: label })}
        onChange={(event) => setValue(composingRef.current ? event.target.value : commodoreAliasEditor.clamp(event.target.value))}
        onCompositionStart={() => { composingRef.current = true; }}
        onCompositionEnd={(event) => { composingRef.current = false; setValue(commodoreAliasEditor.clamp(event.currentTarget.value)); }}
        onKeyDown={(event) => { if (event.key === "Enter" && !composingRef.current && !event.nativeEvent.isComposing) { event.preventDefault(); save(); } }}
        autoFocus
      />
      <MongleAvatarPicker
        role="commodore"
        base={base}
        tone={tone}
        previewState={preview}
        locale={locale}
        dirty={value.trim() !== alias.trim() || lookChanged}
        busy={saving}
        labels={{
          heading: t("sidebar.commodore.shape"),
          reroll: t("avatar.editor.reroll"),
          reset: t("avatar.editor.reset"),
          preview: t("avatar.editor.preview"),
          cancel: t("mobile.sheet.cancel"),
          apply: t("mobile.sheet.save"),
          toneGroup: t("avatar.editor.toneGroup"),
          baseGroup: t("avatar.editor.baseGroup"),
          promotedGroup: t("avatar.editor.promotedGroup"),
          toneLocked: t("avatar.editor.toneLocked"),
          states: { running: t("avatar.state.running"), awaiting: t("avatar.state.awaiting"), unseen: t("avatar.state.unseen"), idle: t("avatar.state.idle"), ended: t("avatar.state.ended") },
          tones: { cerulean: t("avatar.tone.cerulean"), teal: t("avatar.tone.teal"), amber: t("avatar.tone.amber"), plum: t("avatar.tone.plum"), rose: t("avatar.tone.rose"), moss: t("avatar.tone.moss"), indigo: t("avatar.tone.indigo"), crimson: t("avatar.tone.crimson") },
        }}
        onBase={(next) => { setBase(next); if (isPromotedBaseId(next)) setTone(null); }}
        onTone={setTone}
        onPreviewState={setPreview}
        onReroll={() => setBase(pickMongleBase(new Set([base])))}
        onReset={() => { setBase(look.origin); setTone(null); }}
        onCancel={onClose}
        onApply={save}
      />
    </MobileSheet>
  );
}

/**
 * 프로필·설정 시트 — 홈 머리 왼쪽 아바타가 연다. X로 닫는 전체 높이 시트이고, 본문은 설정 목록(Console 정체 카드 · 화면 · 에이전트 · 사용 ·
 * 정보)이다. 행을 열면 시트를 닫고 `/settings` 상세 라우트로 가며, 상세의 ‹는 이 시트로 돌아온다. Console 카드는 전환기를 연다.
 */
function ProfileSheet() {
  const t = useT();
  const activeServerKey = useOptionalActiveServerStore()?.id ?? "__standalone__";
  return (
    <MobileSheet title={t("mobile.home.settings")} onClose={popMobileSheet} full className="is-profile" focusInputOnTouch={false}>
      <MobileSettingsPage key={activeServerKey} embedded />
    </MobileSheet>
  );
}

/**
 * 시트를 닫고 다음 일을 한다 — 시트가 쌓아 둔 history 항목이 걷힌 뒤(popstate)에 한다. 걷히기 전에 하면 그 일이 쓰는 history가 걷히는
 * 항목과 뒤엉킨다: 목적지는 `?dest=`가 걷히는 항목에 쓰여 새로고침이 목록으로 돌아가고, 새 작업 시트는 자기 항목이 걷기에 밀려 표식 없이
 * 열려 브라우저 뒤로가 시트를 닫지 않고 페이지를 떠난다. 걷을 항목이 없으면 popstate가 없으니 짧은 시간 뒤에 한다.
 */
export function runAfterSheetRelease(action: () => void): void {
  const run = () => { window.removeEventListener("popstate", run); window.clearTimeout(timer); action(); };
  const timer = window.setTimeout(run, 400);
  window.addEventListener("popstate", run);
  closeMobileSheets();
}

/**
 * 홈 머리 +의 메뉴 — 새 대화(새 작업 시트), 새 터미널(Shell 목적지, 보일 때만), Theater 추가(폴더 시트).
 * 고르면 이 시트를 닫고 이어서 연다. Theater 추가는 시트 위에 쌓아 닫으면 이 메뉴로 돌아온다.
 */
function TaskforceCreateSheetRow() {
  const t = taskforceT(useConsoleLocale());
  const { enabled } = useTaskforceExperiment();
  if (!enabled) return null;
  return <button type="button" className="mobile-sheet-row" onClick={() => runAfterSheetRelease(() => requestTaskforceCreate())}>
    <span className="mobile-sheet-row-glyph"><MobileIcon name="plus" /></span>
    <span className="mobile-sheet-row-copy"><strong>{t("taskforce.new")}</strong></span>
  </button>;
}

function CreateSheet(_props: { readonly state: ConsoleState }) {
  const t = useT();
  return (
    <MobileSheet title={t("mobile.create.title")} onClose={popMobileSheet}>
      <button type="button" className="mobile-sheet-row" onClick={() => runAfterSheetRelease(requestCommodoreCreate)}>
        <span className="mobile-sheet-row-glyph"><MobileIcon name="plus" /></span>
        <span className="mobile-sheet-row-copy"><strong>{t("mobile.create.commodore")}</strong></span>
      </button>
      <TaskforceCreateSheetRow />
      <button type="button" className="mobile-sheet-row" onClick={() => pushMobileSheet({ kind: "folder" })}>
        <span className="mobile-sheet-row-glyph"><MobileIcon name="folder" /></span>
        <span className="mobile-sheet-row-copy"><strong>{t("mobile.sheet.theater.add")}</strong></span>
      </button>
    </MobileSheet>
  );
}

const EMPTY_MANAGED_IDS: readonly string[] = [];

function ServerSheetAttentionBadge({ store }: { readonly store: ServerStore }) {
  const t = useT();
  const status = useSlotValue(store.connection.status);
  const attention = useServerAttention(store);
  if (status !== "open") return null;
  const urgent = serverUrgentCount(attention);
  if (urgent > 0) {
    return (
      <span className="screen-attention-pill is-urgent" aria-label={t("screen.servers.attentionUrgent", { count: String(urgent) })}>
        {urgent}
      </span>
    );
  }
  if (attention.unread > 0) {
    return (
      <span className="screen-attention-pill" aria-label={t("screen.servers.attentionUnread", { count: String(attention.unread) })}>
        {attention.unread}
      </span>
    );
  }
  if (attention.working > 0) {
    return <span className="side-server-working-dot" aria-hidden="true" />;
  }
  return null;
}

function ServerRenameSheet({ store, currentLabel, onClose }: {
  readonly store: ServerStore;
  readonly currentLabel: string;
  readonly onClose: () => void;
}) {
  const t = useT();
  const slots = useOptionalScreenSlots();
  const manage = slots?.connections.manage ?? null;
  const [value, setValue] = useState(currentLabel);
  const [saving, setSaving] = useState(false);
  const trimmed = value.trim();
  const save = () => {
    if (!trimmed || !manage || saving) return;
    setSaving(true);
    void manage.rename(store.id, trimmed).then(() => {
      onClose();
    }).catch(() => setSaving(false));
  };
  return (
    <MobileSheet
      title={t("screen.servers.rename")}
      onClose={onClose}
      footer={<>
        <button type="button" className="mobile-pill-secondary" onClick={onClose}>{t("mobile.sheet.cancel")}</button>
        <button type="button" className="mobile-pill-secondary is-inverse" onClick={save} disabled={!trimmed || saving}>{t("mobile.sheet.save")}</button>
      </>}
    >
      <input
        className="mobile-field"
        value={value}
        maxLength={80}
        aria-label={t("screen.servers.renameLabel")}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); save(); } }}
        autoFocus
      />
    </MobileSheet>
  );
}

function ServerActionsSheet({ store, isActive, isManaged, onClose }: {
  readonly store: ServerStore;
  readonly isActive: boolean;
  readonly isManaged: boolean;
  readonly onClose: () => void;
}) {
  const t = useT();
  const runtime = useOptionalScreenRuntime();
  const slots = useOptionalScreenSlots();
  const label = useSlotValue(store.connection.label);
  const status = useSlotValue(store.connection.status);
  const manage = slots?.connections.manage ?? null;
  const managed = slots?.shell.managed ?? null;

  return (
    <MobileSheet title={label} onClose={onClose}>
      {!isActive ? (
        <button type="button" className="mobile-sheet-row" onClick={() => runAfterSheetRelease(() => runtime?.servers.select(store.id))}>
          <span className="mobile-sheet-row-glyph"><MobileIcon name="right" /></span>
          <span className="mobile-sheet-row-copy"><strong>{t("screen.servers.switchHere")}</strong></span>
        </button>
      ) : null}
      {status === "closed" ? (
        <button type="button" className="mobile-sheet-row" onClick={() => { store.reopenByUser(); closeMobileSheets(); }}>
          <span className="mobile-sheet-row-glyph"><MobileIcon name="spark" /></span>
          <span className="mobile-sheet-row-copy"><strong>{t("screen.servers.reconnect")}</strong></span>
        </button>
      ) : null}
      {status === "incompatible" ? (
        <button type="button" className="mobile-sheet-row" onClick={() => { store.reopenByUser(); closeMobileSheets(); }}>
          <span className="mobile-sheet-row-glyph"><MobileIcon name="spark" /></span>
          <span className="mobile-sheet-row-copy"><strong>{t("screen.status.checkAgain")}</strong></span>
        </button>
      ) : null}
      {manage !== null ? (
        <button
          type="button"
          className="mobile-sheet-row"
          onClick={() => pushMobileSheet({
            kind: "custom",
            render: (dismiss) => <ServerRenameSheet store={store} currentLabel={label} onClose={dismiss} />,
          })}
        >
          <span className="mobile-sheet-row-glyph"><MobileIcon name="pencil" /></span>
          <span className="mobile-sheet-row-copy"><strong>{t("screen.servers.rename")}</strong></span>
        </button>
      ) : null}
      {isManaged && managed !== null ? (
        <>
          <div className="mobile-sheet-sep" role="separator" />
          {status === "closed" ? (
            <button type="button" className="mobile-sheet-row" onClick={() => { void managed.run(store.id, "start"); closeMobileSheets(); }}>
              <span className="mobile-sheet-row-copy"><strong>{t("screen.servers.managedStart")}</strong></span>
            </button>
          ) : (
            <>
              <button type="button" className="mobile-sheet-row" onClick={() => { void managed.run(store.id, "restart"); closeMobileSheets(); }}>
                <span className="mobile-sheet-row-copy"><strong>{t("screen.servers.managedRestart")}</strong></span>
              </button>
              <button type="button" className="mobile-sheet-row" onClick={() => { void managed.run(store.id, "stop"); closeMobileSheets(); }}>
                <span className="mobile-sheet-row-copy"><strong>{t("screen.servers.managedStop")}</strong></span>
              </button>
            </>
          )}
          {managed.openDetails ? (
            <button type="button" className="mobile-sheet-row" onClick={() => { managed.openDetails?.(store.id); closeMobileSheets(); }}>
              <span className="mobile-sheet-row-copy"><strong>{t("screen.servers.managedDetails")}</strong></span>
            </button>
          ) : null}
        </>
      ) : null}
      {manage !== null && store.kind !== "home" ? (
        <>
          <div className="mobile-sheet-sep" role="separator" />
          <button
            type="button"
            className="mobile-sheet-row is-danger"
            onClick={() => pushMobileSheet({
              kind: "confirm",
              spec: {
                question: t("screen.servers.forgetConfirmTitle", { name: label }),
                cancelLabel: t("mobile.sheet.cancel"),
                confirmLabel: t("screen.servers.forget"),
                danger: true,
              },
              resolve: (confirmed) => {
                if (!confirmed) return;
                void manage.forget(store.id);
                closeMobileSheets();
              },
            })}
          >
            <span className="mobile-sheet-row-glyph"><MobileIcon name="trash" /></span>
            <span className="mobile-sheet-row-copy"><strong>{t("screen.servers.forget")}</strong></span>
          </button>
        </>
      ) : null}
    </MobileSheet>
  );
}

function MobileAddServerSheet({ onClose }: { readonly onClose: () => void }) {
  const t = useT();
  const runtime = useOptionalScreenRuntime();
  const slots = useOptionalScreenSlots();
  const manage = slots?.connections.manage ?? null;
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorState, setErrorState] = useState<ServerAddFailure | "generic" | null>(null);

  const errorMessage = (() => {
    if (errorState === null) return null;
    if (errorState === "generic") return t("screen.addError.generic");
    const outcome = describeServerAddResult(errorState, t);
    return outcome.kind === "error" || outcome.kind === "self" ? outcome.message : null;
  })();

  const submitValue = async (raw: string) => {
    const trimmed = raw.trim();
    if (!manage || !trimmed || busy) return;
    setBusy(true);
    setErrorState(null);
    try {
      const result = await manage.add(trimmed);
      const outcome = describeServerAddResult(result, t);
      if (outcome.kind === "added") {
        runAfterSheetRelease(() => runtime?.servers.select(outcome.id));
        return;
      }
      if (outcome.kind === "canceled") return;
      if (outcome.kind === "self") {
        if (slots?.connections.home) runtime?.servers.select(slots.connections.home.id);
        setErrorState(result.ok ? "generic" : result);
        return;
      }
      setErrorState(result.ok ? "generic" : result);
    } catch (error) {
      console.error("[fleet-screen] mobile add server failed", error);
      setErrorState("generic");
    } finally {
      setBusy(false);
    }
  };

  const handleScanQr = async () => {
    if (!manage?.scanAccessLink || busy) return;
    setBusy(true);
    setErrorState(null);
    try {
      const scanned = await manage.scanAccessLink();
      if (scanned && scanned.trim()) {
        setLink(scanned);
        setBusy(false);
        await submitValue(scanned);
        return;
      }
    } catch (error) {
      console.error("[fleet-screen] mobile QR scan failed", error);
      setErrorState("generic");
    } finally {
      setBusy(false);
    }
  };

  return (
    <MobileSheet
      title={t("screen.servers.addServer")}
      onClose={onClose}
      footer={<>
        {manage?.scanAccessLink ? (
          <button type="button" className="mobile-pill-secondary" disabled={busy} onClick={() => { void handleScanQr(); }}>
            {t("screen.servers.scanQr")}
          </button>
        ) : null}
        <button type="button" className="mobile-pill-secondary" onClick={onClose}>{t("mobile.sheet.cancel")}</button>
        <button type="button" className="mobile-pill-secondary is-inverse" disabled={busy || !link.trim()} onClick={() => { void submitValue(link); }}>
          {t("screen.empty.addSubmit")}
        </button>
      </>}
    >
      <input
        className="mobile-field"
        value={link}
        placeholder={t("screen.empty.addPlaceholder")}
        aria-label={t("screen.empty.addPlaceholder")}
        autoComplete="off"
        spellCheck={false}
        disabled={busy}
        onChange={(event) => setLink(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void submitValue(link); } }}
        autoFocus
      />
      {errorMessage ? <p className="mobile-sheet-error" role="alert">{errorMessage}</p> : null}
    </MobileSheet>
  );
}

function ConsoleSheetServerRow({
  store,
  isActive,
  showAttention,
  isManaged,
  hasActions,
}: {
  readonly store: ServerStore;
  readonly isActive: boolean;
  readonly showAttention: boolean;
  readonly isManaged: boolean;
  readonly hasActions: boolean;
}) {
  const t = useT();
  const runtime = useOptionalScreenRuntime();
  const label = useSlotValue(store.connection.label);
  const detail = useSlotValue(store.connection.detail);
  const status = useSlotValue(store.connection.status);
  const access = useSlotValue(store.connection.access);
  useSlotValue(store.connection.mark);
  const mark = resolveServerMark(store.connection);
  const statusText = t(serverStatusMessageKey(status));
  const subtitle = detail ? `${detail} · ${statusText}` : statusText;

  return (
    <div className={`mobile-sheet-row mobile-server-sheet-row${hasActions ? " is-split" : ""}`} data-server-id={store.id} data-status={status}>
      <button
        type="button"
        className="mobile-sheet-row-main"
        aria-current={isActive ? "true" : undefined}
        onClick={() => {
          if (!isActive) {
            runAfterSheetRelease(() => runtime?.servers.select(store.id));
            return;
          }
          closeMobileSheets();
        }}
      >
        <MobileMonogram label={label} toneKey={label} tone={mark.tone} letters={mark.letters} round size={36} />
        <span className="mobile-sheet-row-copy">
          <span className="mobile-server-sheet-title-line">
            <strong>{label}</strong>
            {access === "monitoring" ? <span className="mobile-console-tag">{t("screen.servers.readOnly")}</span> : null}
          </span>
          <small>{subtitle}</small>
        </span>
        {showAttention ? <ServerSheetAttentionBadge store={store} /> : null}
        {isActive ? <MobileIcon name="check" className="mobile-sheet-check" /> : null}
      </button>
      {hasActions ? (
        <button
          type="button"
          className="mobile-sheet-kebab"
          aria-label={`${label}: ${t("screen.servers.moreActions")}`}
          onClick={() => pushMobileSheet({
            kind: "custom",
            render: (dismiss) => <ServerActionsSheet store={store} isActive={isActive} isManaged={isManaged} onClose={dismiss} />,
          })}
        >
          <MobileIcon name="kebab" />
        </button>
      ) : null}
    </div>
  );
}

/**
 * S-18 정식 서버 전환·관리 하단 시트(`design.md` 4.3절).
 * 서버 1대 + 관리 불가 웹에서는 canary와 동일하게 현재 Console 한 줄만 보이고,
 * 다중 서버 또는 `slots.connections.manage`가 있으면 전체 서버 목록·주의 배지·전환·이름 변경·잊기·서버 추가를 제공한다.
 */
function ConsoleSheet() {
  const t = useT();
  const slots = useOptionalScreenSlots();
  const stores = useOptionalServerStores();
  const activeStore = useOptionalActiveServerStore();
  const appearance = useMobileAppearance();
  const manage = slots?.connections.manage ?? null;
  const managed = slots?.shell.managed ?? null;
  const managedTargets = useOptionalSlotValue(managed?.targets ?? null, EMPTY_MANAGED_IDS);

  if (stores.length === 0 || (stores.length === 1 && manage === null && !managed?.openAddManaged)) {
    const only = stores[0] ?? null;
    const name = only?.connection.label.get().trim() || appearance.console?.label || "Fleet Console";
    const mark = only ? resolveServerMark(only.connection) : null;
    return (
      <MobileSheet title={t("mobile.sheet.console.title")} onClose={popMobileSheet}>
        <div className="mobile-sheet-row" aria-current="true">
          <MobileMonogram
            label={name}
            toneKey={name}
            tone={mark?.tone ?? appearance.console?.tone ?? null}
            letters={mark?.letters ?? appearance.console?.monogram ?? name.charAt(0).toUpperCase()}
            round
            size={36}
          />
          <span className="mobile-sheet-row-copy"><strong>{name}</strong><small>{t("mobile.sheet.console.connected")}</small></span>
          <MobileIcon name="check" className="mobile-sheet-check" />
        </div>
      </MobileSheet>
    );
  }

  const hasMultiServer = stores.length > 1;
  return (
    <MobileSheet title={t("mobile.sheet.console.title")} onClose={popMobileSheet}>
      {stores.map((store) => {
        const isActive = activeStore?.id === store.id;
        const isManaged = managedTargets.includes(store.id);
        const status = store.connection.status.get();
        const hasActions = manage !== null || isManaged || status === "closed" || status === "incompatible";
        return (
          <ConsoleSheetServerRow
            key={store.id}
            store={store}
            isActive={isActive}
            showAttention={hasMultiServer && !isActive}
            isManaged={isManaged}
            hasActions={hasActions}
          />
        );
      })}
      {manage !== null || managed?.openAddManaged ? <div className="mobile-sheet-sep" role="separator" /> : null}
      {manage !== null ? (
        <button
          type="button"
          className="mobile-sheet-row"
          onClick={() => pushMobileSheet({
            kind: "custom",
            render: (dismiss) => <MobileAddServerSheet onClose={dismiss} />,
          })}
        >
          <span className="mobile-sheet-row-glyph"><MobileIcon name="plus" /></span>
          <span className="mobile-sheet-row-copy"><strong>{t("screen.servers.addServer")}</strong></span>
        </button>
      ) : null}
      {managed?.openAddManaged ? (
        <button
          type="button"
          className="mobile-sheet-row"
          onClick={() => { managed.openAddManaged?.(); closeMobileSheets(); }}
        >
          <span className="mobile-sheet-row-glyph"><MobileIcon name="plus" /></span>
          <span className="mobile-sheet-row-copy"><strong>{t("screen.servers.addManaged")}</strong></span>
        </button>
      ) : null}
    </MobileSheet>
  );
}

/** 호스트 시트 문법의 확인 시트(예: S-14 채팅으로 보기) — 제목·닫기 없이 질문 한 문장과 반반 알약 두 개만 둔다. 확정이면 true, 취소·닫기·뒤로면 false로 한 번만 답한다. */
function ConfirmSheet({ spec, resolve }: { readonly spec: MobileConfirmSpec; readonly resolve: (confirmed: boolean) => void }) {
  const answered = useRef(false);
  const answer = (confirmed: boolean) => { if (answered.current) return; answered.current = true; resolve(confirmed); };
  // 어떤 경로로 내려가든(뒤로·스크림·끌어내리기) 답이 빠지지 않게 한다.
  useEffect(() => () => answer(false), []);
  const questionId = useId();
  return (
    <MobileSheet
      onClose={popMobileSheet}
      labelledBy={questionId}
      footer={<div className="mobile-confirm-actions">
        <button type="button" className="mobile-pill-secondary mobile-confirm-cancel" onClick={() => { answer(false); popMobileSheet(); }}>{spec.cancelLabel}</button>
        <button type="button" className={`mobile-pill-secondary${spec.danger ? " is-danger-fill" : " is-inverse"}`} onClick={() => { answer(true); popMobileSheet(); }}>{spec.confirmLabel}</button>
      </div>}
    >
      <p id={questionId} className="mobile-confirm-question">{spec.question}</p>
    </MobileSheet>
  );
}
