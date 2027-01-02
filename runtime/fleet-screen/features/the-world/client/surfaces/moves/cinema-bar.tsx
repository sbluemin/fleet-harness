import type { ConsoleLocale } from "@fleet-console/i18n";
import { memo, useEffect, useRef } from "react";

import { MongleAvatar } from "../../../../character/portrait/mongle-avatar.js";
import type { WorldActorSpec } from "../../../shared/world-types.js";
import { playDistrictHover, playDistrictSelect } from "../../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../../i18n/index.js";
import {
  resolveWorldActorEffectiveHat,
  setCinemaPickerOpen,
  toggleCinemaPickerOpen,
  toggleFocusTimer,
  useWorldStore,
  type WorldCinemaStopStatus,
} from "../../world-store.js";
import { KitButton, KitStatus, KitSwitch, type KitStatusKind } from "../kit/world-kit.js";
import { WorldIcon } from "../world-icons.js";
import { MoveBar } from "./move-bar.js";

const STATUS: Readonly<Record<WorldCinemaStopStatus, { readonly kind: KitStatusKind; readonly label: TheWorldMessageKey }>> = {
  attention: { kind: "ask", label: "theWorld.cinema.statusAttention" },
  working: { kind: "work", label: "theWorld.cinema.statusWorking" },
  idle: { kind: "idle", label: "theWorld.cinema.statusIdle" },
  landmark: { kind: "idle", label: "theWorld.cinema.statusLandmark" },
};

/** 관전의 막대 하나. 지금 보는 얼굴을 가운데 두고 좌우로 넘긴다. 얼굴을 누르면 바로 고른다. */
export const WorldCinemaBar = memo(function WorldCinemaBar({ actors, locale, onStep, onSelect, onTogglePaused, onToggleActiveOnly, onChat, onToggleBgm, onExit }: {
  readonly actors: readonly WorldActorSpec[];
  readonly locale: ConsoleLocale | undefined;
  readonly onStep: (delta: -1 | 1) => void;
  readonly onSelect: (key: string) => void;
  readonly onTogglePaused: () => void;
  readonly onToggleActiveOnly: () => void;
  readonly onChat: (actorId: string) => void;
  readonly onToggleBgm: () => void;
  readonly onExit: () => void;
}) {
  const store = useWorldStore();
  const t = getWorldT(locale);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!store.cinemaPickerOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target)) return;
      setCinemaPickerOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [store.cinemaPickerOpen]);

  const face = (actorId: string | null, size: number) => {
    const actor = actorId ? actors.find((item) => item.id === actorId) : undefined;
    return actor ? (
      <MongleAvatar
        base={actor.baseId}
        tone={actor.tone}
        role={actor.role}
        state={actor.state}
        activity={actor.activity}
        hat={resolveWorldActorEffectiveHat(actor, store.weatherMode)}
        size={size}
        label={actor.name}
        decorative
      />
    ) : <span className="twk-moves-noface" style={{ width: size }}><WorldIcon name="cinema" size={18} /></span>;
  };

  const stop = store.cinemaStops[store.cinemaSpotlightIndex];
  const status = stop ? STATUS[stop.status] : null;
  const label = store.cinemaSpotlight || t("theWorld.cinema.defaultSpotlight");
  const many = store.cinemaSpotlightTotal > 1;
  const noBusy = store.cinemaActiveCount === 0 && !store.cinemaActiveOnly;
  const talkTo = store.cinemaSpotlightActorId;

  const picker = store.cinemaPickerOpen && store.cinemaStops.length > 0 ? (
    <div className="twk-pop twk-moves-picker twk-in" role="listbox" aria-label={t("theWorld.cinema.pickerAria")}>
      <div className="twk-cap">{t("theWorld.cinema.pickerTitle")}</div>
      <div className="twk-scroll">
        {store.cinemaStops.map((item, index) => (
          <button
            key={item.key}
            type="button"
            role="option"
            aria-selected={index === store.cinemaSpotlightIndex}
            className={`twk-row${index === store.cinemaSpotlightIndex ? " is-at" : ""}`}
            onClick={() => onSelect(item.key)}
          >
            {face(item.actorId, 28)}
            <b className="twk-main twk-one">{item.label}</b>
            <KitStatus kind={STATUS[item.status].kind}>{t(STATUS[item.status].label)}</KitStatus>
          </button>
        ))}
      </div>
    </div>
  ) : null;

  return (
    <div ref={rootRef} style={{ display: "contents" }}>
      <MoveBar label={t("theWorld.cinema.badge")} testId="world-cinema-bar" above={picker}>
        {many ? <KitButton icon="chevronLeft" label={t("theWorld.cinema.prevAria")} onClick={() => onStep(-1)} /> : null}
        <button
          type="button"
          className="twk-btn twk-moves-who"
          title={t("theWorld.cinema.pickerAria")}
          aria-haspopup="listbox"
          aria-expanded={store.cinemaPickerOpen}
          disabled={store.cinemaStops.length === 0}
          onClick={() => {
            playDistrictHover();
            toggleCinemaPickerOpen();
          }}
        >
          {face(talkTo, 32)}
          <span className="twk-main" aria-live="polite">
            <span className="twk-one">{label}</span>
            {status ? <small>{t(status.label)}</small> : null}
          </span>
          {many ? <span className="twk-dim">{store.cinemaSpotlightIndex + 1}/{store.cinemaSpotlightTotal}</span> : null}
        </button>
        {many ? <KitButton icon="chevronRight" label={t("theWorld.cinema.nextAria")} onClick={() => onStep(1)} /> : null}
        <KitButton
          icon={store.cinemaPaused ? "play" : "pause"}
          label={t(store.cinemaPaused ? "theWorld.cinema.resumeAria" : "theWorld.cinema.pauseAria")}
          aria-pressed={store.cinemaPaused}
          onClick={onTogglePaused}
        />
        <i className="twk-sep" />
        <KitSwitch
          className="twk-btn"
          on={store.cinemaActiveOnly}
          disabled={noBusy}
          title={t(noBusy ? "theWorld.cinema.activeOnlyEmptyAria" : "theWorld.cinema.activeOnlyAria")}
          onChange={onToggleActiveOnly}
        >
          {t("theWorld.cinema.activeOnly")}
        </KitSwitch>
        {talkTo ? (
          <KitButton icon="chat" title={t("theWorld.cinema.talkAria", { name: label })} aria-label={t("theWorld.cinema.talkBtn")} onClick={() => onChat(talkTo)}>
            <span className="twk-moves-wide">{t("theWorld.cinema.talkBtn")}</span>
          </KitButton>
        ) : null}
        <KitButton icon="music" label={t("theWorld.cinema.bgmAria")} on={store.bgmEnabled} aria-pressed={store.bgmEnabled} onClick={onToggleBgm} />
        <KitButton icon="clock" label={t("theWorld.focusTimer.label")} on={store.focusTimerOpen} aria-pressed={store.focusTimerOpen} onClick={toggleFocusTimer} />
        <KitButton
          keyHint="Esc"
          onClick={() => {
            playDistrictSelect();
            onExit();
          }}
        >
          {t("theWorld.cinema.exit")}
        </KitButton>
      </MoveBar>
    </div>
  );
});
