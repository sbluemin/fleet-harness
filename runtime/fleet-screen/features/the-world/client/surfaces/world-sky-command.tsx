import type { ConsoleLocale } from "@fleet-console/i18n";
import { getConsoleAreaRect } from "@fleet-console/ui/console-area";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useEffect, useRef, useState, type KeyboardEvent } from "react";

import { MongleAvatar } from "../../../character/portrait/mongle-avatar.js";
import { formatCommodoreStatusLabel, resolveCommodoreStatusFromActor, type CommodoreStatusKind } from "../../shared/commodore-status-projection.js";
import type { WorldActorSpec, WorldDistrictSpec, WorldVillageSpec } from "../../shared/world-types.js";
import type { TheWorldClientDeps } from "../deps.js";
import { playDistrictSelect, playFlagPlant, playSend } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
import {
  pushActorSpeech,
  resolveWorldActorEffectiveHat,
  setOperationFlag,
  useOperationFlag,
  type WorldOperationFlag,
  type WorldOperationFlagDeployInput,
  type WorldSkyQuickMenu,
} from "../world-store.js";
import { KitButton, KitCount, KitField, KitStatus, type KitStatusKind } from "./kit/world-kit.js";
import "./moves/moves.css";
import { WorldIcon } from "./world-icons.js";

export type { WorldOperationFlagDeployInput };

export interface WorldSkyHoverTarget {
  readonly village: WorldVillageSpec;
  readonly district: WorldDistrictSpec | null;
  readonly actor: WorldActorSpec | null;
  readonly x: number;
  readonly y: number;
}

export interface WorldSkyCommandProps {
  readonly overviewMode: boolean;
  readonly hoverTarget: WorldSkyHoverTarget | null;
  readonly quickMenu: WorldSkyQuickMenu | null;
  readonly villages: readonly WorldVillageSpec[];
  readonly actors: readonly WorldActorSpec[];
  readonly deps: TheWorldClientDeps;
  readonly locale: ConsoleLocale | undefined;
  readonly onCloseQuickMenu: () => void;
  readonly onAnswerAsk: (actorId: string) => void;
  readonly onDiveToTarget: (x: number, z: number, label: string) => void;
  readonly onOpenNotebook: (actorId: string) => void;
  readonly onStatusBanner: (msg: string) => void;
  readonly operationFlag?: WorldOperationFlag | null | undefined;
  readonly onDeployOperationFlag?: ((input: WorldOperationFlagDeployInput) => void) | undefined;
  readonly onClearOperationFlag?: (() => void) | undefined;
}

function clampPosition(x: number, y: number, width: number, height: number): { readonly left: number; readonly top: number } {
  if (typeof window === "undefined") return { left: x, top: y };
  const stageEl = typeof document !== "undefined" ? document.querySelector<HTMLElement>(".the-world-root") : null;
  const area = getConsoleAreaRect();
  const stageW = stageEl?.clientWidth || area.width;
  const stageH = stageEl?.clientHeight || area.height;
  const pad = 12;
  const left = Math.max(pad, Math.min(x, stageW - width - pad));
  const top = Math.max(pad, Math.min(y, stageH - height - pad));
  return { left, top };
}

const STATUS_KIND: Readonly<Record<CommodoreStatusKind, KitStatusKind>> = { error: "err", decision: "ask", running: "work", queued: "idle", idle: "idle" };

/** 마을 주인의 얼굴, 이름, 가리킨 구역, 지금 하는 일. */
function SkyHead({ village, district, actor, locale }: {
  readonly village: WorldVillageSpec;
  readonly district: WorldDistrictSpec | null;
  readonly actor: WorldActorSpec | null;
  readonly locale: ConsoleLocale | undefined;
}) {
  const status = actor ? resolveCommodoreStatusFromActor(actor) : null;
  return (
    <>
      {actor ? (
        <MongleAvatar
          base={actor.baseId}
          tone={actor.tone}
          role={actor.role}
          state={actor.state}
          activity={actor.activity}
          hat={resolveWorldActorEffectiveHat(actor, null)}
          size={36}
          label={actor.name}
          decorative
        />
      ) : null}
      <div className="twk-main">
        <div className="twk-one"><b>{actor?.name ?? village.label}</b>{district ? <span className="twk-sub"> {district.label}</span> : null}</div>
        {status ? <KitStatus kind={STATUS_KIND[status.kind]}>{formatCommodoreStatusLabel(status, locale, { includeStep: false })}</KitStatus> : null}
      </div>
    </>
  );
}

/** 별빛 비행 중 마을에 커서를 올리면 나오는 카드와, 오른쪽 버튼으로 여는 명령. */
export const WorldSkyCommand = memo(function WorldSkyCommand({
  overviewMode,
  hoverTarget,
  quickMenu,
  villages,
  actors,
  deps,
  locale,
  onCloseQuickMenu,
  onAnswerAsk,
  onDiveToTarget,
  onOpenNotebook,
  onStatusBanner,
  operationFlag: operationFlagProp,
  onDeployOperationFlag,
  onClearOperationFlag,
}: WorldSkyCommandProps) {
  const t = getWorldT(locale);
  const storeOperationFlag = useOperationFlag();
  const activeOperationFlag = operationFlagProp !== undefined ? operationFlagProp : storeOperationFlag;
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [flagFormOpen, setFlagFormOpen] = useState(false);
  const [flagDirective, setFlagDirective] = useState("");
  const popoverRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const flagInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDraft("");
    setSending(false);
    setFlagFormOpen(false);
    setFlagDirective("");
    if (!quickMenu) return;
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [quickMenu]);

  useEffect(() => {
    if (!flagFormOpen) return;
    const raf = window.requestAnimationFrame(() => {
      flagInputRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [flagFormOpen]);

  usePopupDismiss({
    open: Boolean(overviewMode && quickMenu),
    surfaceRef: popoverRef,
    outsidePolicy: "topmost",
    onDismiss: (reason) => {
      if (reason === "escape" && flagFormOpen) {
        setFlagFormOpen(false);
        return;
      }
      onCloseQuickMenu();
    },
  });

  if (!overviewMode) return null;

  const menuVillage = quickMenu
    ? villages.find((v) => v.commodoreId === quickMenu.commodoreId) ?? null
    : null;
  const menuDistrict = quickMenu && menuVillage
    ? menuVillage.districts.find((d) => d.id === quickMenu.districtId) ?? null
    : null;
  const menuActor = quickMenu
    ? actors.find((a) => a.id === quickMenu.actorId || (a.role === "commodore" && a.commodoreId === quickMenu.commodoreId)) ?? null
    : null;

  const hoverPos = hoverTarget && !quickMenu
    ? clampPosition(hoverTarget.x + 18, hoverTarget.y + 18, 280, 132)
    : null;

  const menuPos = quickMenu && menuVillage
    ? clampPosition(quickMenu.x + 8, quickMenu.y + 8, 320, 290)
    : null;

  const handleSubmitOrder = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!quickMenu || !menuVillage || sending) return;
    const trimmed = draft.trim();
    if (!trimmed) return;
    setSending(true);
    try {
      const commodoreName = menuActor?.name ?? menuVillage.label;
      const result = await deps.sendMessageToCommodore(quickMenu.commodoreId, trimmed);
      if (result.ok) {
        playSend();
        pushActorSpeech(menuActor?.id ?? quickMenu.actorId, t("theWorld.chat.receivedSpeech", { text: trimmed.slice(0, 24) }));
        onStatusBanner(t("theWorld.rpg.sentToast", { name: commodoreName }));
        setDraft("");
        onCloseQuickMenu();
      } else {
        const reason = result.error === "mention_target_gone"
          ? t("theWorld.rpg.boardNotReady")
          : t("theWorld.rpg.sendFailed", { error: result.error ?? "unknown" });
        onStatusBanner(t("theWorld.rpg.sendFailedBanner", { name: commodoreName, reason }));
      }
    } finally {
      setSending(false);
    }
  };

  // 글칸에서는 월드 단축키가 돌지 않게 막고, 조합 중인 Enter와 Esc는 글자판에 맡긴다.
  const holdKeys = (onEscape: () => void) => (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    const composing = event.nativeEvent.isComposing || event.keyCode === 229;
    if (event.key === "Enter" && composing) event.preventDefault();
    if (event.key === "Escape" && !composing) {
      event.preventDefault();
      onEscape();
    }
  };
  const menuActorId = menuActor?.id ?? quickMenu?.actorId ?? "";
  const menuName = menuActor?.name ?? menuVillage?.label ?? "";
  const flagHere = activeOperationFlag && menuVillage
    ? menuDistrict ? activeOperationFlag.districtId === menuDistrict.id : activeOperationFlag.villageId === menuVillage.id
    : false;

  const handleDeployFlag = (event: React.FormEvent) => {
    event.preventDefault();
    if (!quickMenu || !menuVillage || sending) return;
    const directive = flagDirective.trim();
    if (!directive) return;
    const payload: WorldOperationFlagDeployInput = {
      villageId: menuVillage.id,
      districtId: menuDistrict?.id,
      commodoreId: quickMenu.commodoreId,
      commodoreName: menuName,
      label: menuDistrict?.label ?? menuVillage.label,
      directive,
      x: menuDistrict ? menuDistrict.x : menuVillage.x,
      z: menuDistrict ? menuDistrict.z : menuVillage.z,
    };
    playFlagPlant();
    if (onDeployOperationFlag) {
      onDeployOperationFlag(payload);
    } else {
      setOperationFlag({ ...payload, id: `opflag:${Date.now()}`, createdAt: Date.now() });
      void deps.sendMessageToCommodore(quickMenu.commodoreId, directive);
    }
    setFlagDirective("");
    setFlagFormOpen(false);
    onCloseQuickMenu();
  };

  return (
    <>
      {hoverTarget && hoverPos ? (
        <div className="twk twk-pop twk-moves-sky is-hover twk-in" style={hoverPos} data-testid="world-sky-hover" aria-hidden="true">
          <div className="twk-moves-sky-head">
            <SkyHead village={hoverTarget.village} district={hoverTarget.district} actor={hoverTarget.actor} locale={locale} />
          </div>
          <div className="twk-moves-sky-facts">
            <span>{t("theWorld.skyCmd.openGoals", { count: hoverTarget.village.activeObjectiveCount })}</span>
            {hoverTarget.village.openAsksCount > 0 ? <span>{t("theWorld.skyCmd.pendingAsks", { count: hoverTarget.village.openAsksCount })}</span> : null}
          </div>
          <span className="twk-dim">{t("theWorld.skyCmd.rightClickHint")}</span>
        </div>
      ) : null}

      {quickMenu && menuVillage && menuPos ? (
        <section
          ref={popoverRef}
          className="twk twk-pop twk-moves-sky is-menu twk-in"
          style={menuPos}
          role="dialog"
          aria-label={t("theWorld.skyCmd.title")}
          data-testid="world-sky-command"
          onPointerDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
        >
          <header className="twk-moves-sky-head">
            <SkyHead village={menuVillage} district={menuDistrict} actor={menuActor} locale={locale} />
            <KitButton icon="close" label={t("theWorld.panel.closeAria")} onClick={onCloseQuickMenu} />
          </header>

          <form className="twk-moves-sky-form" onSubmit={(e) => void handleSubmitOrder(e)}>
            <KitField
              ref={inputRef}
              icon={null}
              value={draft}
              disabled={sending}
              label={t("theWorld.skyCmd.quickOrderPlaceholder", { name: menuName })}
              onKeyDown={holdKeys(onCloseQuickMenu)}
              onChange={setDraft}
            />
            <KitButton type="submit" tone="pri" style={{ height: 36 }} disabled={sending || draft.trim().length === 0}>{t("theWorld.skyCmd.sendOrder")}</KitButton>
          </form>

          <div className="twk-moves-sky-rows">
            {menuVillage.openAsksCount > 0 ? (
              <button
                type="button"
                className="twk-row"
                onClick={() => {
                  playDistrictSelect();
                  onCloseQuickMenu();
                  onAnswerAsk(menuActorId);
                }}
              >
                <WorldIcon name="question" size={16} />
                <span className="twk-main">{t("theWorld.skyCmd.answerAsk")}</span>
                <KitCount>{menuVillage.openAsksCount}</KitCount>
              </button>
            ) : null}
            <button
              type="button"
              className="twk-row"
              onClick={() => {
                const gate = Math.max(2.0, menuVillage.radius * 0.45);
                const landX = menuDistrict ? menuDistrict.x : menuVillage.x + Math.cos(menuVillage.gateAngle) * gate;
                const landZ = menuDistrict ? menuDistrict.z : menuVillage.z + Math.sin(menuVillage.gateAngle) * gate;
                onCloseQuickMenu();
                onDiveToTarget(landX, landZ, menuDistrict?.label ?? menuVillage.label);
              }}
            >
              <WorldIcon name="sparkle" size={16} />
              <span className="twk-main">{t("theWorld.skyCmd.diveHere")}</span>
            </button>
            <button
              type="button"
              className="twk-row"
              onClick={() => {
                playDistrictSelect();
                onCloseQuickMenu();
                onOpenNotebook(menuActorId);
              }}
            >
              <WorldIcon name="chat" size={16} />
              <span className="twk-main">{t("theWorld.skyCmd.openNotebook")}</span>
            </button>
            {flagHere ? (
              <button
                type="button"
                className="twk-row"
                onClick={() => {
                  playDistrictSelect();
                  if (onClearOperationFlag) onClearOperationFlag();
                  else setOperationFlag(null);
                  onCloseQuickMenu();
                }}
              >
                <WorldIcon name="flag" size={16} />
                <span className="twk-main">{t("theWorld.skyCmd.clearFlag")}</span>
              </button>
            ) : (
              <button
                type="button"
                className={`twk-row${flagFormOpen ? " is-open" : ""}`}
                aria-expanded={flagFormOpen}
                data-testid="world-sky-flag"
                onClick={() => {
                  playDistrictSelect();
                  if (!flagFormOpen && !flagDirective && draft.trim()) setFlagDirective(draft.trim());
                  setFlagFormOpen((prev) => !prev);
                }}
              >
                <WorldIcon name="flag" size={16} />
                <span className="twk-main">{t("theWorld.skyCmd.plantFlagOrder")}</span>
                <WorldIcon name={flagFormOpen ? "chevronUp" : "chevronDown"} size={14} />
              </button>
            )}
          </div>

          {flagFormOpen ? (
            <form className="twk-moves-sky-form" data-testid="world-sky-flag-form" onSubmit={handleDeployFlag}>
              <KitField
                ref={flagInputRef}
                icon={null}
                value={flagDirective}
                maxLength={240}
                label={t("theWorld.skyCmd.flagPlaceholder")}
                onKeyDown={holdKeys(() => setFlagFormOpen(false))}
                onChange={setFlagDirective}
              />
              <KitButton type="submit" tone="soft" style={{ height: 36 }} disabled={flagDirective.trim().length === 0}>{t("theWorld.skyCmd.flagDeploy")}</KitButton>
            </form>
          ) : null}
        </section>
      ) : null}
    </>
  );
});
