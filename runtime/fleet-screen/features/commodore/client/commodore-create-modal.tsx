import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { PopupPortal, usePopupDismiss, usePopupFocus, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import { ChevronGlyph, MenuCheckGlyph, useSelect } from "@fleet-console/ui/react";

import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import { COMMODORE_ALIAS_MAX_LENGTH, clampCommodoreAlias } from "@fleet-console/protocol/features/commodore/shared/alias";
import { commodoreAvatarKey, isPromotedBaseId, pickMongleBase } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { setMongleLook } from "../../workspace/client/avatar-events.js";
import { MongleBaseGrid, MonglePreviewStates, MongleToneDots, type MongleAvatarPreviewState } from "../../workspace/client/components/mongle-avatar-picker.js";
import { MongleAvatar } from "../../workspace/client/components/mongle-avatar.js";
import { useT, useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { UNIFIED_SIDEBAR_HOME, type UnifiedCreateReason, type UnifiedSidebarMachine } from "@fleet-console/protocol/desktop/console-section";
import { useConsoleSections } from "../../remote-access/client/console-sections.js";
import { useUnifiedSidebar } from "../../workspace/client/sidebar/unified-sidebar.js";
import { useViewMode } from "../../../core/client/src/integration/view-mode-store.js";
import { pushBackLayer } from "../../../core/client/src/chrome/mobile/mobile-back.js";
import { pushOverlayHistory, releaseOverlayHistory, runAfterOverlayRelease } from "../../../core/client/src/chrome/mobile/mobile-overlay-history.js";
import { setMobileDestination } from "../../../core/client/src/chrome/mobile/mobile-store.js";
import { useOptionalActiveServerStore, useOptionalScreenSlots } from "../../../core/client/src/runtime/screen-context.js";
import { refreshServerAttentionRoster } from "../../../core/client/src/runtime/server-attention.js";
import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { openTheaterInbox } from "../../workspace/client/theater-inbox/store.js";
import { openCommodoreConversation } from "./commodore-conversation.js";
import { createCommodore } from "./theaters-api.js";
import { refreshCommodoreList, selectMobileCommodore, setZoneCommodore } from "./commodore-list.js";

let open = false;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

export function requestCommodoreCreate(): void {
  open = true;
  emit();
}

export function CommodoreCreateModal() {
  const shown = useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => open, () => false);
  if (!shown) return null;
  return <CommodoreCreateDialog onClose={() => { open = false; emit(); }} />;
}

export function CommodoreCreateDialog({ onClose }: { readonly onClose: () => void }) {
  const t = useT();
  const locale = useConsoleLocale() === "ko" ? "ko" : "en";
  const layerId = usePopupLayerId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const composingRef = useRef(false);
  const [base, setBase] = useState(() => pickMongleBase(new Set()));
  const [tone, setTone] = useState<IdentityTone | null>(null);
  const [preview, setPreview] = useState<MongleAvatarPreviewState>("idle");
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [createReason, setCreateReason] = useState<UnifiedCreateReason | null>(null);
  const [targetId, setTargetId] = useState<string>(UNIFIED_SIDEBAR_HOME);
  const unified = useUnifiedSidebar();
  const consoles = useConsoleSections();
  const activeServer = useOptionalActiveServerStore();
  const slots = useOptionalScreenSlots();
  const standingOnOther = activeServer !== null && slots?.connections.home !== null && slots !== null
    ? activeServer.id !== slots.connections.home.id
    : consoles.active?.home === false;
  // 페어링된 다른 머신이 있을 때만 맨 위에 「만들 머신」이 선다. 없으면 아래 기존 흐름과 완전히 같다.
  const otherMachines = unified.active ? unified.machines.filter((machine) => !machine.home) : [];
  const blockedReason = (consoleId: string): UnifiedCreateReason | null => {
    const machine = otherMachines.find((item) => item.consoleId === consoleId);
    if (!machine || machine.creatable) return null;
    return machine.createBlock ?? (machine.status === "unreachable" ? "unreachable"
      : machine.status === "untrusted" ? "untrusted" : "unavailable");
  };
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
  const targetMachine = otherMachines.find((machine) => machine.consoleId === targetId) ?? null;
  const alias = name.trim();
  const nameLimitReached = [...name].length >= COMMODORE_ALIAS_MAX_LENGTH;
  // 폰에서는 화면 전체를 덮는 시트다 — 하드웨어·브라우저 뒤로가 시트를 먼저 닫도록 겹침 레지스트리와 history 항목을 함께 든다.
  const sheet = useViewMode().effective === "mobile";
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const historyRef = useRef<number | null>(null);
  useEffect(() => {
    if (!sheet) return;
    const id = pushOverlayHistory(() => { historyRef.current = null; closeRef.current(); });
    historyRef.current = id;
    const releaseLayer = pushBackLayer(() => closeRef.current());
    return () => {
      releaseLayer();
      if (historyRef.current === id) { historyRef.current = null; releaseOverlayHistory(id); }
    };
  }, [sheet]);

  const submit = async () => {
    if (!alias || busy) return;
    setBusy(true);
    setFailed(false);
    setCreateReason(null);
    // 다른 머신 — 창을 넘기지 않고 셸에 만든다. 고른 아바타도 함께 보낸다.
    // 집을 골랐어도 지금 다른 머신 콘솔에 서 있으면 셸에 만든다. 집에 서 있을 때의 집 만들기는 아래 기존 흐름 그대로다.
    if (otherMachines.length > 0 && (targetId !== UNIFIED_SIDEBAR_HOME || standingOnOther)) {
      if (blockedReason(targetId) !== null) { setBusy(false); return; }
      try {
        const result = await unified.createCommodore({ consoleId: targetId, alias, look: { base, tone } });
        if (!result.ok) {
          if (result.consoleId === targetId) setCreateReason(result.reason);
          else setFailed(true);
          return;
        }
      } catch {
        setFailed(true);
        return;
      } finally {
        setBusy(false);
      }
      // 만든 사령관은 셸이 통합 배치에 얹는다 — 창은 넘어가지 않고 닫는다.
      const id = historyRef.current;
      historyRef.current = null;
      runAfterOverlayRelease(id, () => {
        onClose();
      });
      return;
    }
    const originServer = getActiveServer();
    try {
      const commodoreId = createdId ?? (await createCommodore({ alias }, undefined, originServer)).commodoreId;
      if (originServer !== null && getActiveServer() !== originServer) return;
      setCreatedId(commodoreId);
      const saved = await setMongleLook(commodoreAvatarKey(commodoreId), base, tone);
      if (originServer !== null && getActiveServer() !== originServer) return;
      if (!saved) { setFailed(true); return; }
      await refreshCommodoreList(originServer);
      if (originServer !== null) refreshServerAttentionRoster(originServer);
      if (originServer !== null && getActiveServer() !== originServer) return;
      // 시트의 history 항목을 먼저 걷고 나서 이동한다 — 걷기 전에 이동하면 새 위치가 걷히는 항목에 쓰여 사라진다.
      const id = historyRef.current;
      historyRef.current = null;
      runAfterOverlayRelease(id, () => {
        if (originServer !== null && getActiveServer() !== originServer) return;
        setZoneCommodore(commodoreId);
        selectMobileCommodore(commodoreId);
        // 주소(`?dest=`)도 만든 사령관을 가리키게 한다 — 그대로 두면 새로고침·공유·폰 전환이 이전 사령관을 연다.
        setMobileDestination({ kind: "plugin", entryId: "commodore", params: { commodoreId } });
        openCommodoreConversation(commodoreId);
        // 만든 사령관의 「설정」으로 착지한다 — 맨 위가 그 사령관의 Theater 목록이다.
        openTheaterInbox({ theaterId: commodoreId, sectionId: "commodore:commodore", pageId: "settings" });
        onClose();
      });
    } catch (error) {
      if (originServer !== null && getActiveServer() !== originServer) return;
      const status = typeof error === "object" && error !== null && "status" in error ? (error as { readonly status?: unknown }).status : undefined;
      if (status === 400 || (error instanceof Error && error.message === "invalid_request")) setCreateReason("invalid");
      else setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const tones = { cerulean: t("avatar.tone.cerulean"), teal: t("avatar.tone.teal"), amber: t("avatar.tone.amber"), plum: t("avatar.tone.plum"), rose: t("avatar.tone.rose"), moss: t("avatar.tone.moss"), indigo: t("avatar.tone.indigo"), crimson: t("avatar.tone.crimson") };
  const states = { running: t("avatar.state.running"), awaiting: t("avatar.state.awaiting"), unseen: t("avatar.state.unseen"), idle: t("avatar.state.idle"), ended: t("avatar.state.ended") };

  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: dialogRef,
    dismissOnOutsidePointer: !sheet,
    outsidePolicy: "topmost",
    onDismiss: onClose,
  });

  usePopupFocus({
    open: true,
    layerId,
    containerRef: dialogRef,
    initialFocusRef: sheet ? undefined : nameInputRef,
    autoFocus: !sheet,
    trapTab: true,
    restoreFocus: true,
  });

  // 머리(제목·머신 선택·닫기) · 본문(큰 미리보기와 상태 줄 · 이름 · 모양 · 색) · 발(취소·만들기)이 구분선으로 나뉜다. 큰 아바타가 고른 상태를 연기한다.
  // 폰 시트는 왼쪽 위 둥근 닫기와 제목(·머신 선택), 폭 전체 「만들기」 하나다 — 닫기가 취소를 겸한다.
  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div className={sheet ? "commodore-create-scrim is-sheet" : "commodore-create-scrim"} role="presentation">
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
            {otherMachines.length > 0 ? <CommodoreCreateMachineSelect
              value={targetId}
              homeLabel={t("chrome.consoles.thisComputer")}
              machines={otherMachines}
              label={t("sidebar.commodore.createMachine")}
              blockedReason={blockedReason}
              blockedNote={blockedNote}
              onChange={(nextId) => { setTargetId(nextId); setCreateReason(null); }}
            /> : null}
          </div>
          <button type="button" className="commodore-create-close" aria-label={t("common.close")} title={t("common.close")} onClick={onClose}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" /></svg>
          </button>
        </header>
        <div className="commodore-create-body">
          <div className="commodore-create-hero">
            <MongleAvatar base={base} tone={tone} role="commodore" state={preview} size={sheet ? 124 : 112} label={alias || t("sidebar.commodore.createTitle")} decorative />
          </div>
          <MonglePreviewStates previewState={preview} label={t("avatar.editor.preview")} states={states} onPreviewState={setPreview} showLabel={false} />
          <div className="commodore-create-name-group">
            <input
              ref={nameInputRef}
              className="commodore-create-name"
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
          <MongleBaseGrid role="commodore" base={base} tone={tone} locale={locale} label={t("avatar.editor.baseGroup")} promotedLabel={t("avatar.editor.promotedGroup")} size={sheet ? 46 : 44} onBase={(next) => { setBase(next); if (isPromotedBaseId(next)) setTone(null); }} />
          <MongleToneDots base={base} tone={tone} label={t("avatar.editor.toneGroup")} names={tones} lockedLabel={t("avatar.editor.toneLocked")} onTone={setTone} />
          {targetMachine && blockedReason(targetMachine.consoleId) === null
            ? <p className="commodore-create-machine-note" role="status">{t("sidebar.commodore.createRemoteNote", { machine: targetMachine.label })}</p> : null}
        </div>
        {createReason ? <p className="commodore-create-failed" role="alert">{failedNote(createReason)}</p>
          : failed ? <p className="commodore-create-failed" role="alert">{t("sidebar.commodore.failed")}</p> : null}
        <footer className="commodore-create-foot">
          {sheet ? null : <button type="button" className="fc-btn fc-btn--secondary commodore-create-button" onClick={onClose}>{t("sidebar.commodore.cancel")}</button>}
          <button type="button" className="fc-btn fc-btn--primary commodore-create-button" disabled={!alias || busy} onClick={() => { void submit(); }}>{t("sidebar.commodore.create")}</button>
        </footer>
        </div>
      </div>
    </PopupPortal>
  );
}

/** 헤더 제목 오른쪽에 서는 은은한 머신 선택기. 열기 전에는 고른 머신 이름 한 줄만 보이고, 눌러야 목록이 열린다. */
function CommodoreCreateMachineSelect({ value, homeLabel, machines, label, blockedReason, blockedNote, onChange }: {
  readonly value: string;
  readonly homeLabel: string;
  readonly machines: readonly UnifiedSidebarMachine[];
  readonly label: string;
  readonly blockedReason: (consoleId: string) => UnifiedCreateReason | null;
  readonly blockedNote: (machineLabel: string, reason: UnifiedCreateReason) => string;
  readonly onChange: (nextId: string) => void;
}) {
  const options = useMemo(() => [
    { value: UNIFIED_SIDEBAR_HOME, label: homeLabel, note: null as string | null, address: null as string | null, disabled: false },
    ...machines.map((machine) => {
      const reason = blockedReason(machine.consoleId);
      return {
        value: machine.consoleId,
        label: machine.label,
        note: reason !== null ? blockedNote(machine.label, reason) : null,
        address: machine.address,
        disabled: reason !== null,
      };
    }),
  ], [blockedNote, blockedReason, homeLabel, machines]);
  const select = useSelect({ value, options, onChange });
  const current = options.find((option) => option.value === value) ?? options[0];

  return (
    <div {...select.rootProps} className={`${select.rootProps.className} commodore-create-machine`}>
      <button {...select.triggerProps} aria-label={label} title={current?.address ?? label}>
        <span className="fc-select__value">{current?.label ?? homeLabel}</span>
        <ChevronGlyph direction="down" className="fc-select__caret" />
      </button>
      <PopupPortal open={select.isOpen} mode="modal">
        <ul {...select.listboxProps} className={`${select.listboxProps.className} commodore-create-machine-popup`} aria-label={label}>
          {options.map((option, index) => (
            <li key={option.value} {...select.getOptionProps(index)} title={option.note ?? option.address ?? undefined}>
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
