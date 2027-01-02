import { commodoreAliasEditor } from "../../integration/commodore-identity.js";
import { useEffect, useId, useRef, useState } from "react";

import type { MobileConfirmSpec } from "../../../../../features/workbench/shared/mobile.js";
import { requestCommodoreCreate } from "../../../../../features/commodore/client/commodore-create-modal.js";
import { requestTaskforceCreate } from "../../../../../features/commodore/client/taskforce/taskforce.js";
import { taskforceT } from "../../../../../features/commodore/client/taskforce/i18n.js";
import { CommodoreDeleteFlow } from "../../../../../features/commodore/client/commodore-delete-body.js";
import { announceCommodoreDeletion, subscribeCommodoreLifecycle, wasCommodoreRemoved } from "../../../../../features/commodore/client/commodore-delete-events.js";
import { commodoreSectionLabel, refreshCommodoreList, serverOfCommodore, setZoneCommodore, useMobileCommodoreSelection, selectMobileCommodore } from "../../../../../features/commodore/client/commodore-list.js";
import { openCommodoreMobile } from "../../../../../features/commodore/client/commodore-state.js";
import { useConsoleLocale, useT } from "../../i18n/index.js";
import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";
import { commodoreAvatarKey, isPromotedBaseId, mongleVoiceOf, pickMongleBase } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { setMongleLook, useMongleLook } from "../../../../../features/commodore/client/avatars/avatar-events.js";
import { MongleAvatarPicker, type MongleAvatarPreviewState } from "../../../../../features/commodore/client/avatars/mongle-avatar-picker.js";
import { useCommodoreOutfit } from "../../../../../features/the-world/client/world-store.js";
import { MongleAvatar } from "../../../../../features/character/portrait/mongle-avatar.js";
import { useMobileAppearance } from "../../integration/mobile-appearance-store.js";
import { useHostCapabilities } from "../../integration/use-host-capabilities.js";
import {
  useOptionalScreenRuntime,
  useOptionalScreenSlots,
  useOptionalServerStores,
  useOptionalSlotValue,
  useSlotValue,
} from "../../runtime/screen-context.js";
import { describeServerAddResult } from "../../runtime/server-add-result.js";
import { ServerAdmiralAvatar } from "../../../../../features/admiral/client/admiral-avatar.js";
import { FleetAttention, useFleetRow } from "../../../../../features/workbench/client/sidebar/fleet-row.js";
import { LinkIcon } from "../../../../../features/workbench/client/sidebar/sidebar-menu-icons.js";
import { MachineScope, useMachine } from "../../runtime/machine-scope.js";
import { useFleets, type Fleet } from "../../runtime/fleets.js";
import { MachineChip } from "../components/machine-chip.js";
import { getServerConsoleState, machineOfObjective } from "../../integration/store.js";
import { resolveServerMark } from "../../runtime/server-store.js";
import type { ServerAddResult } from "../../../../../slots/index.js";

type ServerAddFailure = Extract<ServerAddResult, { readonly ok: false }>;
import { mobileHomeCommodoreId } from "./mobile-destinations.js";
import { pushBackLayer } from "./mobile-back.js";
import { MobileShortcutSheet } from "./mobile-shortcut-sheet.js";
import { useFleetCommodores } from "./mobile-fleet.js";
import { openMachineSheet } from "./mobile-machine-sheet.js";
import { useCommodoreSections } from "./mobile-roster.js";
import { addCommodoreTheater, MobileFolderSheet } from "./mobile-folder-sheet.js";
import { MobileIcon } from "./mobile-icons.js";
import { showMobileToast } from "./mobile-toast.js";
import { MobileMonogram } from "./mobile-monogram.js";
import { pushOverlayHistory, releaseOverlayHistory } from "./mobile-overlay-history.js";
import { MobileSheet } from "./mobile-sheet.js";
import { runAfterSheetRelease, getMobileSheetStack, closeMobileSheets, popMobileSheet, pushMobileSheet, setMobileListTheater, useMobileSheetStack } from "./mobile-store.js";

export { runAfterSheetRelease } from "./mobile-store.js";

/**
 * 하단 시트의 호스트. 쌓인 시트 가운데 맨 위 하나만 그리고, 닫으면 앞 시트로 돌아간다.
 * 쌓인 시트 전체가 history 항목 하나를 든다.
 */
export function MobileSheetHost() {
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

  useEffect(() => () => {
    if (historyIdRef.current !== null) {
      releaseOverlayHistory(historyIdRef.current);
      historyIdRef.current = null;
    }
    // 다른 함대로 가면 화면이 통째로 새로 선다. 열어 둔 시트를 다음 화면으로 넘기지 않는다.
    closeMobileSheets();
  }, []);

  const top = stack.at(-1);
  if (!top) return null;
  if (top.kind === "drawer") return <MobileShortcutSheet onClose={popMobileSheet} />;
  if (top.kind === "rename") return <RenameSheet key={top.objectiveId} objectiveId={top.objectiveId} />;
  if (top.kind === "console") return <ConsoleSheet />;
  if (top.kind === "connect-fleet") return <MobileConnectFleetSheet onClose={popMobileSheet} />;
  if (top.kind === "create") return <CreateSheet />;
  if (top.kind === "custom") return <MachineScope machine={top.machine ?? null}>{top.render(popMobileSheet)}</MachineScope>;
  if (top.kind === "confirm") return <ConfirmSheet spec={top.spec} resolve={top.resolve} />;
  if (top.kind === "folder") return <FolderSheetWithTarget onClose={popMobileSheet} />;
  return <TheaterSheet />;
}

function FolderSheetWithTarget({ onClose }: { readonly onClose: () => void }) {
  const t = useT();
  const commodores = useFleetCommodores();
  const fallback = t("sidebar.commodore.fallback");
  const targets = commodores.map(({ server, item: commodore }) => ({ server, commodoreId: commodore.commodoreId, label: commodoreSectionLabel(commodore, fallback) }));
  return (
    <MobileFolderSheet
      onClose={onClose}
      commodores={targets}
      initialCommodoreId={mobileHomeCommodoreId()}
      onConfirm={(path, commodoreId) => { closeMobileSheets(); if (commodoreId) void addCommodoreTheater(commodoreId, path, t); else requestCommodoreCreate(); }}
    />
  );
}

/** S-13 — 입력칸 하나. 저장하면 닫히고 토스트가 알린다. 빈 문자열은 저장하지 않는다. */
function RenameSheet({ objectiveId }: { readonly objectiveId: string }) {
  const [server] = useState(() => machineOfObjective(objectiveId));
  return <MachineScope machine={server}>
    <RenameForm objectiveId={objectiveId} title={getServerConsoleState(server).objectiveRecords.find((item) => item.id === objectiveId)?.title ?? ""} />
  </MachineScope>;
}

function RenameForm({ objectiveId, title }: { readonly objectiveId: string; readonly title: string }) {
  const t = useT();
  const capabilities = useHostCapabilities();
  const [value, setValue] = useState(title);
  const [saving, setSaving] = useState(false);
  const trimmed = value.trim();
  const save = () => {
    if (trimmed === "" || saving) return;
    setSaving(true);
    void capabilities.objectiveRecords.rename(objectiveId, trimmed)
      .then(() => {
        closeMobileSheets();
        showMobileToast(t("mobile.toast.renamed"));
      })
      .catch(() => setSaving(false));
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
  const commodores = useFleetCommodores();
  const selected = useMobileCommodoreSelection();
  const cancel = () => popMobileSheet();
  return (
    <MobileSheet title={t("sidebar.commodore.fallback")} onClose={cancel}>
      {commodores.map(({ server, item: commodore }) => {
        const label = commodoreSectionLabel(commodore, t("sidebar.commodore.fallback"));
        return (
          <div key={commodore.commodoreId} className="mobile-sheet-row is-theater is-split">
            <button type="button" className="mobile-sheet-row-main" aria-current={selected === commodore.commodoreId ? "true" : undefined} onClick={() => { selectMobileCommodore(commodore.commodoreId); const home = commodore.theaters.find((theater) => theater.theaterId)?.theaterId ?? null; setMobileListTheater(home ? { commodoreId: commodore.commodoreId, theaterId: home } : null); closeMobileSheets(); }}>
              <span className="mobile-sheet-row-copy"><strong>{label}</strong><MachineChip server={server} /></span>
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
  const { sections, current } = useCommodoreSections(commodoreId);
  const currentSection = sections.find((section) => section.id === current);
  const openMove = () => pushMobileSheet({ kind: "custom", render: (dismiss) => <CommodoreSectionMoveSheet commodoreId={commodoreId} onClose={dismiss} /> });
  return (
    <MobileSheet title={label} onClose={onClose}>
      <button type="button" className="mobile-sheet-row" onClick={openSettings}>
        <span className="mobile-sheet-row-glyph"><MobileIcon name="gear" /></span>
        <span className="mobile-sheet-row-copy"><strong>{t("mobile.commodore.settings")}</strong></span>
      </button>
      <button type="button" className="mobile-sheet-row" onClick={openAppearance}>
        <span className="mobile-sheet-row-glyph"><MobileIcon name="pencil" /></span>
        <span className="mobile-sheet-row-copy"><strong>{t("sidebar.commodore.appearance")}</strong></span>
      </button>
      {sections.length > 0 ? <button type="button" className="mobile-sheet-row" onClick={openMove}>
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
  const { sections, current, move } = useCommodoreSections(commodoreId);
  useDismissRemovedCommodore(commodoreId, onClose);
  return <MobileSheet title={t("sidebar.commodoreSection.move")} onClose={onClose}>
    {[...sections, { id: null, name: t("sidebar.commodoreSection.none") }].map((section) => (
      <button key={section.id ?? "none"} type="button" className="mobile-sheet-row" aria-current={current === section.id ? "true" : undefined}
        disabled={current === section.id} onClick={() => { move(section.id); closeMobileSheets(); }}>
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
  pushMobileSheet({ kind: "custom", machine: serverOfCommodore(commodoreId), onBack: () => control.back(), render: (dismiss) => <CommodoreDeleteSheet commodoreId={commodoreId} dismiss={dismiss} control={control} /> });
}
function CommodoreDeleteSheet({ commodoreId, dismiss, control }: { readonly commodoreId: string; readonly dismiss: () => void; readonly control: { back: () => void } }) {
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  return <CommodoreDeleteFlow commodoreId={commodoreId} language={language} mobile onClose={dismiss} onBackHandler={(back) => { control.back = back; }}
    onComplete={(notice) => runAfterSheetRelease(() => announceCommodoreDeletion(notice))}
    renderFrame={(frame) => <MobileSheet title={frame.title} onClose={frame.close} full className="commodore-delete-sheet" focusInputOnTouch={false}
      dismissible={!frame.busy} scrimDismissible={frame.step === 1} describedBy={frame.questionId} footer={frame.footer}>{frame.body}</MobileSheet>} />;
}

export function openCommodoreLookSheet(commodoreId: string, label: string, alias: string): void {
  pushMobileSheet({ kind: "custom", machine: serverOfCommodore(commodoreId), render: (dismiss) => <CommodoreAliasSheet commodoreId={commodoreId} label={label} alias={alias} onClose={dismiss} /> });
}

function CommodoreAliasSheet({ commodoreId, label, alias, onClose }: { readonly commodoreId: string; readonly label: string; readonly alias: string; readonly onClose: () => void }) {
  useDismissRemovedCommodore(commodoreId, onClose);
  const t = useT();
  const locale = useConsoleLocale() === "ko" ? "ko" : "en";
  const server = useMachine();
  const look = useMongleLook(commodoreAvatarKey(commodoreId));
  const outfit = useCommodoreOutfit(commodoreId);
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
      if (nameChanged) await commodoreAliasEditor.save(commodoreId, saved, server);
      if (lookChanged) {
        const wrote = await setMongleLook(commodoreAvatarKey(commodoreId), base, tone, server);
        if (!wrote) throw new Error("avatar");
      }
      void refreshCommodoreList(server);
      closeMobileSheets();
      // 진급 캐릭터로 응답 말투가 바뀌면 다음 턴부터 새 세션이 답한다는 안내를 함께 낸다.
      showMobileToast(lookChanged && mongleVoiceOf(look.base) !== mongleVoiceOf(base) ? t("avatar.editor.voiceNextTurn") : t(saved === null && nameChanged ? "mobile.toast.aliasCleared" : "mobile.toast.aliasSaved"));
    })().catch(() => setSaving(false));
  };
  const dirty = value.trim() !== alias.trim() || lookChanged;
  return (
    <MobileSheet
      title={t("sidebar.commodore.appearance")}
      onClose={onClose}
      footer={<>
        <button type="button" className="mobile-pill-secondary" disabled={saving} onClick={onClose}>{t("mobile.sheet.cancel")}</button>
        <button type="button" className="mobile-pill-secondary is-inverse" disabled={!dirty || saving} onClick={save}>{t("mobile.sheet.save")}</button>
      </>}
    >
      {/* 고르는 모양·색·상태 미리보기를 연기하는 큰 얼굴 — 편집기 격자는 늘 대기 중 얼굴이다. */}
      <div className="mobile-avatar-hero"><MongleAvatar base={base} tone={tone} role="commodore" state={preview} outfit={outfit} size={88} label={label} decorative /></div>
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
        dirty={dirty}
        busy={saving}
        showActions={false}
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
 * 홈 머리 +의 메뉴 — 새 대화(새 작업 시트), 새 터미널(Shell 목적지, 보일 때만), Theater 추가(폴더 시트).
 * 고르면 이 시트를 닫고 이어서 연다. Theater 추가는 시트 위에 쌓아 닫으면 이 메뉴로 돌아온다.
 */
function TaskforceCreateSheetRow() {
  const t = taskforceT(useConsoleLocale());
  return <button type="button" className="mobile-sheet-row" onClick={() => runAfterSheetRelease(() => requestTaskforceCreate())}>
    <span className="mobile-sheet-row-glyph"><MobileIcon name="plus" /></span>
    <span className="mobile-sheet-row-copy"><strong>{t("taskforce.new")}</strong></span>
  </button>;
}

function CreateSheet() {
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

function MobileConnectFleetSheet({ onClose }: { readonly onClose: () => void }) {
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
        runAfterSheetRelease(() => runtime?.servers.openFleet(outcome.id));
        return;
      }
      if (outcome.kind === "canceled") return;
      if (outcome.kind === "self") {
        if (slots?.connections.home) runtime?.servers.openFleet(slots.connections.home.id);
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
      title={t("fleet.connect")}
      onClose={onClose}
      footer={<>
        {manage?.scanAccessLink ? (
          <button type="button" className="mobile-pill-secondary" disabled={busy} onClick={() => { void handleScanQr(); }}>
            {t("screen.servers.scanQr")}
          </button>
        ) : null}
        <button type="button" className="mobile-pill-secondary" onClick={onClose}>{t("mobile.sheet.cancel")}</button>
        <button type="button" className="mobile-pill-secondary is-inverse" disabled={busy || !link.trim()} onClick={() => { void submitValue(link); }}>
          {t("screen.addDialog.connect")}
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

function FleetSheetRow({ fleet, fleets, current, hasActions }: {
  readonly fleet: Fleet;
  readonly fleets: readonly Fleet[];
  readonly current: boolean;
  readonly hasActions: boolean;
}) {
  const t = useT();
  const runtime = useOptionalScreenRuntime();
  const { name, twin, broken } = useFleetRow(fleet, fleets);
  const access = useSlotValue(fleet.lead.connection.access);
  const note = [twin, access === "monitoring" ? t("screen.servers.readOnly") : null, broken].filter(Boolean).join(" · ");
  return (
    <div className={`mobile-sheet-row mobile-server-sheet-row${hasActions ? " is-split" : ""}`} data-server-id={fleet.id} data-status={fleet.lead.connection.status.get()}>
      <button type="button" className="mobile-sheet-row-main" aria-current={current ? "true" : undefined}
        onClick={() => {
          if (current || !runtime) closeMobileSheets();
          else runAfterSheetRelease(() => runtime.servers.openFleet(fleet.id));
        }}>
        <ServerAdmiralAvatar server={fleet.lead} state="idle" size={42} decorative />
        <span className="mobile-sheet-row-copy">
          <strong>{name}</strong>
          {note ? <small>{note}</small> : null}
        </span>
        {current ? null : <span className="fleet-menu-end"><FleetAttention fleet={fleet} /></span>}
      </button>
      {hasActions ? (
        <button type="button" className="mobile-sheet-kebab" aria-label={t("fleet.manageAria", { name })}
          onClick={() => openMachineSheet(fleet.lead)}>
          <MobileIcon name="kebab" />
        </button>
      ) : null}
    </div>
  );
}

/**
 * S-18 함대 고르기와 관리 하단 시트(`design.md` 4.3절).
 * 서버 1대 + 관리 불가 웹에서는 canary와 동일하게 현재 Console 한 줄만 보이고,
 * 연결이 여럿이거나 `slots.connections.manage`가 있으면 함대 목록과 관리, 함대 연결을 제공한다. 고르면 그 함대로 간다.
 */
function ConsoleSheet() {
  const t = useT();
  const slots = useOptionalScreenSlots();
  const stores = useOptionalServerStores();
  const { fleets, current } = useFleets();
  const appearance = useMobileAppearance();
  const manage = slots?.connections.manage ?? null;
  const managed = slots?.shell.managed ?? null;
  const managedTargets = useOptionalSlotValue(managed?.targets ?? null, EMPTY_MANAGED_IDS);

  if (stores.length === 0 || (stores.length === 1 && manage === null)) {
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

  return (
    <MobileSheet title={t("fleet.menu")} onClose={popMobileSheet}>
      {fleets.map((fleet) => {
        const status = fleet.lead.connection.status.get();
        return <FleetSheetRow key={fleet.id} fleet={fleet} fleets={fleets} current={fleet === current}
          hasActions={manage !== null || managedTargets.includes(fleet.id) || status === "closed" || status === "incompatible"} />;
      })}
      {manage !== null ? (
        <button
          type="button"
          className="mobile-sheet-row"
          onClick={() => pushMobileSheet({ kind: "connect-fleet" })}
        >
          <span className="mobile-sheet-row-glyph"><LinkIcon /></span>
          <span className="mobile-sheet-row-copy"><strong>{t("fleet.connect")}</strong></span>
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
      footer={<div className="mobile-confirm-actions" {...(spec.personOnly ? { "data-person-only": "" } : {})}>
        <button type="button" className="mobile-pill-secondary mobile-confirm-cancel" onClick={() => { answer(false); popMobileSheet(); }}>{spec.cancelLabel}</button>
        <button type="button" className={`mobile-pill-secondary${spec.danger ? " is-danger-fill" : " is-inverse"}`} onClick={() => { answer(true); popMobileSheet(); }}>{spec.confirmLabel}</button>
      </div>}
    >
      <p id={questionId} className="mobile-confirm-question">{spec.question}</p>
    </MobileSheet>
  );
}
