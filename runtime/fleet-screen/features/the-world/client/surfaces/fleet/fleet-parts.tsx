import { PopupPortal, usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { MongleAvatar } from "../../../../character/portrait/mongle-avatar.js";
import type { WorldActorSpec } from "../../../shared/world-types.js";
import { playDistrictHover } from "../../engine/world-audio.js";
import { resolveWorldActorEffectiveHat, useWorldWeatherMode } from "../../world-store.js";
import { KitButton, KitField } from "../kit/world-kit.js";
import { WorldIcon, type WorldIconName } from "../world-icons.js";
import "./fleet.css";

/** 콘솔로 넘어갔다 돌아왔는데 그 줄이 사라졌으면 창의 닫기 버튼이 초점을 받는다. */
export const FLEET_RETURN_SELECTOR = ".twk-window .twk-title > button:last-child";

export function splitSearch(query: string): readonly string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

export function matchesSearch(fields: readonly (string | number | null | undefined)[], tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const hay = fields.filter((field) => field !== null && field !== undefined && field !== "").join(" ").toLowerCase();
  return tokens.every((token) => hay.includes(token));
}

/** 줄 앞의 얼굴. 목록에 여럿 서므로 `still`이면 쉬는 얼굴로 멈춰 선다. */
export const FleetFace = memo(function FleetFace({ actor, tone, size, still = false }: {
  readonly actor: WorldActorSpec | null | undefined;
  readonly tone: WorldActorSpec["tone"];
  readonly size: number;
  readonly still?: boolean | undefined;
}) {
  const weatherMode = useWorldWeatherMode();
  return (
    <span className="twk-fleet-face" style={{ width: size, height: size }}>
      {actor ? (
        <MongleAvatar
          base={actor.baseId}
          tone={actor.tone}
          role={actor.role}
          state={still ? "idle" : actor.state}
          activity={still ? null : actor.activity}
          hat={resolveWorldActorEffectiveHat(actor, weatherMode)}
          size={size}
          label={actor.name}
          decorative
          placement={still ? "transcript" : "live"}
        />
      ) : <span className="the-world-tone-dot" data-tone={tone} aria-hidden="true" />}
    </span>
  );
});

/** 창 머리의 찾기 칸. 쓴 것이 있으면 Esc는 창을 닫기 전에 먼저 지운다. */
export function FleetSearch({ value, onChange, label, clearLabel, count, testId }: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly label: string;
  readonly clearLabel: string;
  /** 찾은 수. 쓴 것이 있을 때만 보인다. */
  readonly count: number;
  readonly testId: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const filled = value.length > 0;
  useEffect(() => {
    if (!filled) return;
    // 창의 닫기(document 캡처)보다 먼저 받아야 하므로 window에서 잡는다.
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.target !== inputRef.current || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onChange("");
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [filled, onChange]);
  return (
    <div className={`twk-field-wrap twk-fleet-search${filled ? " is-filled" : ""}`}>
      <KitField ref={inputRef} role="searchbox" value={value} onChange={onChange} label={label} data-testid={testId} onKeyDown={(event) => event.stopPropagation()} />
      <span className="twk-dim" role="status">{value.trim() ? count : null}</span>
      {filled ? (
        <KitButton icon="close" iconSize={12} size="sm" label={clearLabel} data-testid={`${testId}-clear`} onClick={() => { onChange(""); inputRef.current?.focus(); }} />
      ) : null}
    </div>
  );
}

export interface FleetMenuItem {
  readonly id: string;
  readonly label: string;
  readonly ariaLabel?: string | undefined;
  readonly title?: string | undefined;
  readonly icon?: WorldIconName | undefined;
  readonly count?: number | undefined;
  /** 값이 있으면 여럿 가운데 하나를 고르는 줄이다. */
  readonly checked?: boolean | undefined;
  readonly testId?: string | undefined;
  readonly onSelect: () => void;
}

export interface FleetMenuGroup {
  readonly id: string;
  readonly label?: string | undefined;
  readonly items: readonly FleetMenuItem[];
}

/** 줄의 「더 보기」와 머리의 「거르기」. 창 안에서 뜨고 창 밖으로 나가지 않는다. */
export function FleetMenu({ label, icon, groups, on = false, size = "md", testId }: {
  readonly label: string;
  readonly icon: WorldIconName;
  readonly groups: readonly FleetMenuGroup[];
  /** 기본과 다르게 고른 것이 있다. */
  readonly on?: boolean | undefined;
  readonly size?: "sm" | "md" | undefined;
  readonly testId: string;
}) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const open = host !== null;
  const close = useCallback((refocus: boolean) => {
    setHost(null);
    if (refocus) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  usePopupDismiss({
    open,
    surfaceRef: menuRef,
    anchorRefs: [triggerRef],
    outsidePolicy: "topmost",
    dismissOnScroll: (event) => !(event.target instanceof Node && menuRef.current?.contains(event.target)),
    onDismiss: (reason) => close(reason === "escape"),
  });

  useLayoutEffect(() => {
    const menu = menuRef.current;
    const trigger = triggerRef.current;
    if (!host || !menu || !trigger) return;
    // 떠 있는 층에 서지만 창 밖으로는 나가지 않는다.
    const area = host.getBoundingClientRect();
    const from = trigger.getBoundingClientRect();
    const below = area.bottom - from.bottom - 12;
    const above = from.top - area.top - 12;
    const up = menu.offsetHeight > below && above > below;
    menu.style.maxHeight = `${Math.max(120, up ? above : below)}px`;
    menu.style.left = `${area.left + Math.max(8, Math.min(from.right - area.left - menu.offsetWidth, area.width - menu.offsetWidth - 8))}px`;
    menu.style.top = `${up ? from.top - menu.offsetHeight - 4 : from.bottom + 4}px`;
    (menu.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu.querySelector<HTMLElement>("button"))?.focus({ preventScroll: true });
  }, [host]);

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (event.key === "Tab") { close(true); event.preventDefault(); return; }
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>("button")];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "ArrowDown" ? (at + 1) % items.length
      : event.key === "ArrowUp" ? (at - 1 + items.length) % items.length
        : event.key === "Home" ? 0
          : event.key === "End" ? items.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    items[next]?.focus();
  };

  return (
    <>
      <KitButton
        ref={triggerRef}
        icon={icon}
        size={size}
        label={label}
        on={on || open}
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid={testId}
        onClick={() => {
          playDistrictHover();
          setHost(open ? null : triggerRef.current?.closest<HTMLElement>(".twk-win") ?? document.body);
        }}
      />
      <PopupPortal open={open} mode="modal">
        <div ref={menuRef} className="twk twk-pop twk-scroll twk-fleet-menu" role="menu" aria-label={label} onKeyDown={move} onPointerDown={(event) => event.stopPropagation()}>
          {groups.map((group) => (
            <div key={group.id} role="group" aria-label={group.label}>
              {group.label ? <div className="twk-cap" aria-hidden="true">{group.label}</div> : null}
              {group.items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role={item.checked === undefined ? "menuitem" : "menuitemradio"}
                  aria-checked={item.checked}
                  aria-label={item.ariaLabel}
                  title={item.title}
                  data-testid={item.testId}
                  className="twk-row"
                  onClick={() => { close(true); item.onSelect(); }}
                >
                  {item.icon ? <WorldIcon name={item.icon} size={16} /> : null}
                  <span className="twk-main twk-one">{item.label}</span>
                  {item.count !== undefined ? <span className="twk-dim">{item.count}</span> : null}
                  {item.checked !== undefined ? <span className="twk-fleet-check">{item.checked ? <WorldIcon name="check" size={14} /> : null}</span> : null}
                </button>
              ))}
            </div>
          ))}
        </div>
      </PopupPortal>
    </>
  );
}

/** 빈 목록. 상자 없이 한 문장과, 있으면 되돌리는 버튼 하나. */
export function FleetEmpty({ children, action, onAction, testId }: {
  readonly children: string;
  readonly action?: string | undefined;
  readonly onAction?: (() => void) | undefined;
  readonly testId?: string | undefined;
}) {
  return (
    <div className="twk-fleet-empty" role="status" data-testid={testId}>
      <p>{children}</p>
      {action && onAction ? <KitButton tone="soft" size="sm" data-testid={testId ? `${testId}-reset` : undefined} onClick={onAction}>{action}</KitButton> : null}
    </div>
  );
}
