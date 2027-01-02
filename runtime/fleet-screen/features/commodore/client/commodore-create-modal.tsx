import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { PopupPortal, usePopupDismiss, usePopupFocus, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import { ChevronGlyph, MenuCheckGlyph, useSelect } from "@fleet-console/ui/react";

import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";
import { COMMODORE_ALIAS_MAX_LENGTH, clampCommodoreAlias } from "@fleet-console/protocol/features/commodore/shared/alias";
import { commodoreAvatarKey, isPromotedBaseId, pickMongleBase } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { setMongleLook } from "./avatars/avatar-events.js";
import { MongleBaseGrid, MonglePreviewStates, MongleToneDots, type MongleAvatarPreviewState } from "./avatars/mongle-avatar-picker.js";
import { MongleAvatar } from "../../character/portrait/mongle-avatar.js";
import { useT, useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import type { UnifiedCreateReason } from "@fleet-console/protocol/desktop/console-section";
import { isMachineOff } from "../../../core/client/src/integration/fleet-machines.js";
import { getFleetLead, useFleetMachines } from "../../../core/client/src/runtime/fleet.js";
import { setMobileDestination } from "../../../core/client/src/chrome/mobile/mobile-store.js";
import { MobileSheet } from "../../../core/client/src/chrome/mobile/mobile-sheet.js";
import { useViewMode } from "../../../core/client/src/integration/view-mode-store.js";
import { useMobileOverlayBack } from "../../settings/client/mobile-overlay-back.js";
import { machineLabelOf } from "../../../core/client/src/runtime/machine-label.js";
import { refreshServerAttentionRoster } from "../../../core/client/src/runtime/server-attention.js";
import { isMonitoringReadOnlyError, type ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { openTheaterInbox } from "./theaters/theater-inbox/store.js";
import { openCommodoreConversation } from "./commodore-conversation-nav.js";
import { createCommodore } from "./theaters-api.js";
import { readFleetCommodores, refreshCommodoreList, selectMobileCommodore, setZoneCommodore } from "./commodore-list.js";
import { openCommodoreMobile } from "./commodore-state.js";

let open = false;
/** 처음 골라 둘 머신. 없으면 함대의 대표다. */
let initialMachine: ServerStore | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

export function requestCommodoreCreate(machine: ServerStore | null = null): void {
  initialMachine = machine;
  open = true;
  emit();
}

export function CommodoreCreateModal() {
  const shown = useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => open, () => false);
  if (!shown) return null;
  return <CommodoreCreateDialog onClose={() => { open = false; emit(); }} />;
}

export function CommodoreCreateDialog({ onClose, onCreated }: {
  readonly onClose: () => void;
  /** A host with its own navigation can enter the new conversation directly. */
  readonly onCreated?: (commodoreId: string) => void;
}) {
  const t = useT();
  const locale = useConsoleLocale() === "ko" ? "ko" : "en";
  const layerId = usePopupLayerId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const [first] = useState(() => readFleetCommodores().length === 0);
  const [customizing, setCustomizing] = useState(false);
  const [name, setName] = useState("");
  const composingRef = useRef(false);
  const [base, setBase] = useState(() => pickMongleBase(new Set()));
  const [tone, setTone] = useState<IdentityTone | null>(null);
  const [preview, setPreview] = useState<MongleAvatarPreviewState>("idle");
  const [created, setCreated] = useState<{ readonly id: string; readonly server: ServerStore | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [createReason, setCreateReason] = useState<UnifiedCreateReason | null>(null);
  // 휴대폰에서도 늘 대표에서 시작하고, 머신이 둘 이상이면 고르게 한다.
  const machines = useFleetMachines();
  const [target, setTarget] = useState<ServerStore | null>(() => initialMachine ?? getFleetLead());
  const labelOf = (server: ServerStore): string => server.kind === "home" ? t("chrome.consoles.thisComputer") : machineLabelOf(server);
  const blockedReason = (server: ServerStore): UnifiedCreateReason | null =>
    server.connection.access.get() === "monitoring" ? "access" : isMachineOff(server) ? "unreachable" : null;
  const blockedNote = (machineLabel: string, reason: UnifiedCreateReason): string => {
    switch (reason) {
      case "unreachable": return t("sidebar.commodore.machineBlocked.unreachable", { machine: machineLabel });
      case "untrusted": return t("sidebar.commodore.machineBlocked.untrusted", { machine: machineLabel });
      case "access": return t("sidebar.commodore.machineBlocked.access", { machine: machineLabel });
      case "unavailable": return t("sidebar.commodore.machineBlocked.unavailable", { machine: machineLabel });
      case "invalid": return t("sidebar.commodore.machineBlocked.invalid", { machine: machineLabel });
      case "unsupported": return t("sidebar.commodore.machineBlocked.unsupported", { machine: machineLabel });
    }
  };
  const failedNote = (reason: UnifiedCreateReason): string => {
    switch (reason) {
      case "unreachable": return t("sidebar.commodore.createFailed.unreachable");
      case "untrusted": return t("sidebar.commodore.createFailed.untrusted");
      case "access": return t("sidebar.commodore.createFailed.access");
      case "unavailable": return t("sidebar.commodore.createFailed.unavailable");
      case "invalid": return t("sidebar.commodore.createFailed.invalid", { max: COMMODORE_ALIAS_MAX_LENGTH });
      case "unsupported": return t("sidebar.commodore.createFailed.unsupported");
    }
  };
  const alias = name.trim();
  const nameLimitReached = [...name].length >= COMMODORE_ALIAS_MAX_LENGTH;

  // 폰에서는 화면 전체를 덮는 시트다. 뒤로가 시트를 먼저 닫고, 만든 뒤에는 history 항목을 걷고 나서 대화로 옮긴다.
  const sheet = useViewMode().effective === "mobile";
  const leaveSheet = useMobileOverlayBack(sheet, onClose, false);

  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const submit = async () => {
    if (!alias || busy) return;
    setBusy(true);
    setFailed(false);
    setCreateReason(null);
    // 고른 머신에 만들고, 아바타와 대화도 그 머신에서 잇는다.
    const server = target;
    try {
      const commodoreId = created?.server === server && created ? created.id : (await createCommodore({ alias }, undefined, server)).commodoreId;
      setCreated({ id: commodoreId, server });
      if (!await setMongleLook(commodoreAvatarKey(commodoreId), base, tone, server)) { setFailed(true); return; }
      await refreshCommodoreList(server);
      if (server) refreshServerAttentionRoster(server);
      if (!mounted.current) return;
      leaveSheet(() => {
        if (onCreated) {
          onCreated(commodoreId);
          onClose();
          return;
        }
        setZoneCommodore(commodoreId);
        // 폰에는 가운데 대화 칸이 없다. 만든 사령관의 화면으로 옮긴다(첫 사령관은 대화, 그 뒤로는 설정).
        if (sheet) {
          selectMobileCommodore(commodoreId);
          if (first) setMobileDestination({ kind: "plugin", entryId: "commodore", params: { commodoreId } });
          else openCommodoreMobile("settings", commodoreId, true);
          onClose();
          return;
        }
        openCommodoreConversation(commodoreId, {}, server);
        // 첫 사령관은 설정을 거치지 않고 바로 대화를 시작한다.
        if (!first) openTheaterInbox({ theaterId: commodoreId, sectionId: "commodore:commodore", pageId: "settings" });
        onClose();
      });
    } catch (error) {
      const reason = createFailure(error, machines.length > 1);
      if (reason) setCreateReason(reason);
      else setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const tones = { cerulean: t("avatar.tone.cerulean"), teal: t("avatar.tone.teal"), amber: t("avatar.tone.amber"), plum: t("avatar.tone.plum"), rose: t("avatar.tone.rose"), moss: t("avatar.tone.moss"), indigo: t("avatar.tone.indigo"), crimson: t("avatar.tone.crimson") };
  const states = { running: t("avatar.state.running"), awaiting: t("avatar.state.awaiting"), unseen: t("avatar.state.unseen"), idle: t("avatar.state.idle"), ended: t("avatar.state.ended") };

  usePopupDismiss({
    open: !sheet,
    layerId,
    surfaceRef: dialogRef,
    dismissOnOutsidePointer: true,
    outsidePolicy: "topmost",
    onDismiss: onClose,
  });

  usePopupFocus({
    open: !sheet,
    layerId,
    containerRef: dialogRef,
    initialFocusRef: nameInputRef,
    autoFocus: true,
    trapTab: true,
    restoreFocus: true,
  });

  const previewStates = !first || customizing
    ? <MonglePreviewStates previewState={preview} label={t("avatar.editor.preview")} states={states} onPreviewState={setPreview} showLabel={false} />
    : null;

  const machineSelect = machines.length > 1 && target ? (
    <CommodoreCreateMachineSelect
      value={target.id}
      machines={machines.map((server) => {
        const reason = blockedReason(server);
        return { value: server.id, label: labelOf(server), note: reason && blockedNote(labelOf(server), reason), disabled: reason !== null };
      })}
      label={t("sidebar.commodore.createMachine")}
      onChange={(id) => { setTarget(machines.find((server) => server.id === id) ?? target); setFailed(false); setCreateReason(null); }}
    />
  ) : null;

  const bodyFields = (
    <>
      <div className="commodore-create-hero">
        <MongleAvatar base={base} tone={tone} role="commodore" state={preview} size={sheet ? 88 : 112} label={alias || t("sidebar.commodore.createTitle")} decorative />
      </div>
      {sheet ? previewStates : null}
      <div className="commodore-create-name-group">
        <input
          ref={nameInputRef}
          className={sheet ? "mobile-field commodore-create-name" : "commodore-create-name"}
          value={name}
          autoFocus={!sheet}
          placeholder={t("sidebar.commodore.namePlaceholder")}
          aria-label={t("sidebar.commodore.name")}
          onChange={(event) => {
            setName(composingRef.current ? event.target.value : clampCommodoreAlias(event.target.value));
            setFailed(false);
            setCreateReason(null);
          }}
          onCompositionStart={() => { composingRef.current = true; }}
          onCompositionEnd={(event) => {
            composingRef.current = false;
            setName(clampCommodoreAlias(event.currentTarget.value));
            setFailed(false);
            setCreateReason(null);
          }}
          onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void submit(); } }}
        />
        {nameLimitReached ? <p className="commodore-create-limit" role="status">{t("sidebar.commodore.nameLimit", { max: COMMODORE_ALIAS_MAX_LENGTH })}</p> : null}
      </div>
      {first ? (
        <button
          type="button"
          className="fc-btn fc-btn--secondary commodore-create-customize"
          aria-expanded={customizing}
          onClick={() => {
            setCustomizing(!customizing);
            if (customizing) nameInputRef.current?.focus();
          }}
        >
          {t(customizing ? "sidebar.starter.done" : "sidebar.starter.customize")}
        </button>
      ) : null}
      {!first || customizing ? <>
        {sheet ? null : previewStates}
        <MongleBaseGrid role="commodore" base={base} tone={tone} locale={locale} label={t("avatar.editor.baseGroup")} promotedLabel={t("avatar.editor.promotedGroup")} size={sheet ? 40 : 44} onBase={(next) => { setBase(next); if (isPromotedBaseId(next)) setTone(null); }} />
        <MongleToneDots base={base} tone={tone} label={t("avatar.editor.toneGroup")} names={tones} lockedLabel={t("avatar.editor.toneLocked")} onTone={setTone} />
      </> : null}
      {target && target !== machines[0] && blockedReason(target) === null
        ? <p className="commodore-create-machine-note" role="status">{t("sidebar.commodore.createRemoteNote", { machine: labelOf(target) })}</p> : null}
    </>
  );

  const errorBanner = createReason
    ? <p className="commodore-create-failed" role="alert">{failedNote(createReason)}</p>
    : failed ? <p className="commodore-create-failed" role="alert">{t("sidebar.commodore.failed")}</p> : null;

  if (sheet) {
    return (
      <MobileSheet
        title={t("sidebar.commodore.createTitle")}
        className="commodore-create-sheet"
        focusInputOnTouch={false}
        onClose={onClose}
        footer={(
          <>
            <button type="button" className="mobile-pill-secondary" disabled={busy} onClick={onClose}>{t("sidebar.commodore.cancel")}</button>
            <button type="button" className="mobile-pill-secondary is-inverse" disabled={!alias || busy} onClick={() => { void submit(); }}>{t("sidebar.commodore.create")}</button>
          </>
        )}
      >
        <div className="commodore-create-body">
          {machineSelect}
          {bodyFields}
          {errorBanner}
        </div>
      </MobileSheet>
    );
  }

  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div className="commodore-create-scrim" role="presentation">
        <div
          ref={dialogRef}
          className="commodore-create"
          role="dialog"
          aria-modal="true"
          aria-labelledby="commodore-create-title"
        >
        <header className="commodore-create-head">
          <div className="commodore-create-head-start">
            <h2 id="commodore-create-title">{t("sidebar.commodore.createTitle")}</h2>
            {machineSelect}
          </div>
          <button type="button" className="commodore-create-close" aria-label={t("common.close")} title={t("common.close")} onClick={onClose}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" /></svg>
          </button>
        </header>
        <div className="commodore-create-body">
          {bodyFields}
        </div>
        {errorBanner}
        <footer className="commodore-create-foot">
          <button type="button" className="fc-btn fc-btn--secondary commodore-create-button" onClick={onClose}>{t("sidebar.commodore.cancel")}</button>
          <button type="button" className="fc-btn fc-btn--primary commodore-create-button" disabled={!alias || busy} onClick={() => { void submit(); }}>{t("sidebar.commodore.create")}</button>
        </footer>
        </div>
      </div>
    </PopupPortal>
  );
}

/** 만들지 못한 까닭. 머신이 하나뿐이면 머신 이야기를 하지 않는다(`null`은 다시 시도하라는 안내다). */
function createFailure(error: unknown, many: boolean): UnifiedCreateReason | null {
  if (isMonitoringReadOnlyError(error)) return "access";
  const status = (error as { readonly status?: unknown } | null)?.status;
  if (status === 400 || (error instanceof Error && error.message === "invalid_request")) return "invalid";
  if (!many) return null;
  if (typeof status !== "number") return "unreachable";
  return status === 401 || status === 403 ? "access" : status === 404 ? "unsupported" : "unavailable";
}

/** 헤더 제목 오른쪽에 서는 은은한 머신 선택기. 열기 전에는 고른 머신 이름 한 줄만 보이고, 눌러야 목록이 열린다. */
function CommodoreCreateMachineSelect({ value, machines, label, onChange }: {
  readonly value: string;
  readonly machines: readonly { readonly value: string; readonly label: string; readonly note: string | null; readonly disabled: boolean }[];
  readonly label: string;
  readonly onChange: (nextId: string) => void;
}) {
  const select = useSelect({ value, options: machines, onChange });
  const current = machines.find((option) => option.value === value);

  return (
    <div {...select.rootProps} className={`${select.rootProps.className} commodore-create-machine`}>
      <button {...select.triggerProps} aria-label={label} title={label}>
        <span className="fc-select__value">{current?.label}</span>
        <ChevronGlyph direction="down" className="fc-select__caret" />
      </button>
      <PopupPortal open={select.isOpen} mode="modal">
        <ul {...select.listboxProps} className={`${select.listboxProps.className} commodore-create-machine-popup`} aria-label={label}>
          {machines.map((option, index) => (
            <li key={option.value} {...select.getOptionProps(index)} title={option.note ?? undefined}>
              <span className="commodore-create-machine-option">
                <span className="commodore-create-machine-option-label">{option.label}</span>
                {option.note ? <span className="commodore-create-machine-option-note">{option.note}</span> : null}
              </span>
              <MenuCheckGlyph className="fc-select__check" size={14} />
            </li>
          ))}
        </ul>
      </PopupPortal>
    </div>
  );
}
