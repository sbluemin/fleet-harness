import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { getConsoleAreaRect, getFixedOrigin } from "@fleet-console/ui/console-area";
import { getOwnerDocument, getOwnerWindow, PopupPortal, usePopupDismiss, usePopupFocus, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import { SettingsToggle } from "../../settings/client/preferences-context.js";
import type { CommodoreRoutine } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { messageCommodore, removeCommodoreRoutine, toggleCommodoreRoutine, useCommodore, useCommodoreOnline } from "./commodore-state.js";
import { getT } from "./i18n/index.js";
import { TrashIcon } from "../../workspace/client/sidebar/sidebar-menu-icons.js";
import "./commodore-routines.css";

type T = ReturnType<typeof getT>;
const localeOf = (language: "en" | "ko") => language === "ko" ? "ko-KR" : "en-US";

function scheduleWord(routine: CommodoreRoutine, language: "en" | "ko", t: T, timeZone?: string): string {
  const { schedule } = routine;
  const locale = localeOf(language);
  if (schedule.kind === "every") return t(schedule.minutes % 60 === 0 ? "commodore.routines.hours" : "commodore.routines.minutes", { n: schedule.minutes % 60 === 0 ? schedule.minutes / 60 : schedule.minutes });
  if (schedule.kind === "once") return t("commodore.routines.around", { time: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone }).format(schedule.at) });
  const [hour, minute] = schedule.time.split(":").map(Number);
  const date = new Date(2024, 0, 7, hour, minute);
  const time = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(date);
  const days = [...schedule.days].sort((a, b) => a - b);
  const label = days.length === 7 ? t("commodore.routines.daily") : days.join() === "1,2,3,4,5" ? t("commodore.routines.weekdays") : days.map((day) => new Intl.DateTimeFormat(locale, { weekday: "short" }).format(new Date(2024, 0, 7 + day))).join(" · ");
  return t("commodore.routines.dailyAt", { days: label, time });
}

// 끄기·켜기 글리프 — 사이드바 메뉴 글리프(sidebar-menu-icons)와 같은 16칸·1.3 선이다. 삭제는 그쪽 휴지통을 그대로 쓴다.
const PauseIcon = () => <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 3.2v9.6M10.5 3.2v9.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg>;
const PlayIcon = () => <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 3.8v8.4L12 8z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" /></svg>;

/** 메뉴와 길게 누르기는 이 feature 내부에서 소유한다. 글리프만 사이드바 메뉴의 그림을 함께 쓴다. */
export function CommodoreRoutines({ commodoreId, language, phone = false }: { readonly commodoreId: string; readonly language: "en" | "ko"; readonly phone?: boolean }) {
  const t = getT(language);
  const { view } = useCommodore(commodoreId);
  const online = useCommodoreOnline();
  const routines = view?.state.routines ?? [];
  const [menu, setMenu] = useState<{ id: string; x: number; y: number; trigger: HTMLElement; anchored: boolean } | null>(null);
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const layerId = usePopupLayerId();
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  triggerRef.current = menu?.trigger ?? null;
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const selected = routines.find((routine) => routine.id === menu?.id);
  const isOpen = Boolean(menu && selected);
  const cancelPress = () => { if (press.current) clearTimeout(press.current.timer); press.current = null; };
  const close = () => {
    const trigger = menu?.trigger;
    setMenu(null);
    setArmed(false);
    if (trigger?.isConnected) {
      getOwnerWindow(trigger)?.focus?.();
      trigger.focus({ preventScroll: true });
    }
  };
  const open = (routine: CommodoreRoutine, trigger: HTMLElement, x: number, y: number, anchored = false) => { cancelPress(); setArmed(false); setMenu({ id: routine.id, trigger, x, y, anchored }); };
  const toggleMenu = (routine: CommodoreRoutine, trigger: HTMLElement) => {
    if (menu?.id === routine.id) { close(); return; }
    const rect = trigger.getBoundingClientRect();
    open(routine, trigger, rect.left, rect.bottom + 4, true);
  };
  useEffect(() => () => cancelPress(), []);
  const anchorRefs = useMemo(() => [triggerRef] as const, []);
  usePopupDismiss({
    open: isOpen,
    layerId,
    surfaceRef: menuRef,
    anchorRefs,
    outsidePolicy: "topmost",
    onDismiss: () => close(),
  });
  usePopupFocus({
    open: isOpen,
    layerId,
    containerRef: menuRef,
    autoFocus: true,
    trapTab: false,
    restoreFocus: false,
  });
  useLayoutEffect(() => {
    const node = menuRef.current;
    if (!node || !menu) return;
    if (!phone) {
      const area = getConsoleAreaRect(getOwnerWindow(menu.trigger));
      const origin = getFixedOrigin(node);
      const rect = node.getBoundingClientRect();
      node.style.left = `${Math.max(16, Math.min(menu.x - origin.x, area.width - rect.width - 16))}px`;
      const localY = menu.y - origin.y;
      const top = menu.anchored && localY + rect.height > area.height - 16 ? (menu.trigger.getBoundingClientRect().top - origin.y) - rect.height - 4 : localY;
      node.style.top = `${Math.max(16, Math.min(top, area.height - rect.height - 16))}px`;
    }
  }, [menu, phone]);
  const act = async (work: () => Promise<void>, message: string) => {
    if (busy || !online) return;
    setBusy(true); setFailure("");
    try { await work(); setNotice(message); close(); }
    catch (error) { setFailure(t("commodore.failed", { code: error instanceof Error ? error.message : "failed" })); }
    finally { setBusy(false); }
  };
  const toggle = (routine: CommodoreRoutine, enabled = !routine.enabled) => void act(() => toggleCommodoreRoutine(commodoreId, routine.id, enabled), t(enabled ? "commodore.routines.enabled" : "commodore.routines.paused"));
  const runNow = (routine: CommodoreRoutine) => {
    if (!routine.enabled) return;
    const prompt = language === "ko"
      ? `루틴 "${routine.name}" 작업을 지금 즉시 실행해 주세요:\n${routine.task}`
      : `Please run routine "${routine.name}" right now:\n${routine.task}`;
    void act(async () => { await messageCommodore(commodoreId, prompt); }, t("commodore.routines.ranNow"));
  };
  const onMenuKey = (event: KeyboardEvent) => {
    const buttons = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    const doc = getOwnerDocument(menuRef.current);
    const index = buttons.indexOf(doc?.activeElement as HTMLButtonElement);
    if (["ArrowDown", "ArrowUp", "Home", "End", "Tab"].includes(event.key)) {
      event.preventDefault(); event.stopPropagation();
      const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : index + (event.key === "ArrowUp" || (event.key === "Tab" && event.shiftKey) ? -1 : 1);
      buttons[(next + buttons.length) % buttons.length]?.focus();
    }
  };
  const timeWord = (at: number | undefined) => at ? new Intl.DateTimeFormat(localeOf(language), { dateStyle: "medium", timeStyle: "short", timeZone: view?.run.routineTimeZone }).format(at) : "—";
  return <div className={`commodore-routines${phone ? " is-phone" : ""}`}>
    {!view ? <p>{t("commodore.board.launch.loading")}</p> : !routines.length ? <div className="commodore-routines-empty">
      <p>{t("commodore.routines.empty")}</p><p>{t("commodore.routines.example")}</p>
    </div> : <>
      <p className="commodore-routines-hint">{t("commodore.routines.count", { n: routines.filter((r) => r.enabled).length, total: routines.length })}</p>
      <div className="commodore-routines-list">{routines.map((routine) => <div key={routine.id} className={`commodore-routines-row${routine.enabled ? "" : " is-off"}${menu?.id === routine.id ? " is-target" : ""}`} tabIndex={0} aria-label={routine.name} aria-haspopup={phone ? "dialog" : "menu"} aria-expanded={menu?.id === routine.id}
        onContextMenu={(event) => { event.preventDefault(); open(routine, event.currentTarget, event.clientX, event.clientY); }}
        onClick={(event) => toggleMenu(routine, event.currentTarget)}
        onKeyDown={(event) => { if (event.target === event.currentTarget && (["Enter", " ", "ContextMenu"].includes(event.key) || (event.shiftKey && event.key === "F10"))) { event.preventDefault(); toggleMenu(routine, event.currentTarget); } }}
        onPointerDown={(event) => {
          if (!phone || event.button !== 0 || (event.target as HTMLElement).closest("[data-routine-toggle]")) return;
          cancelPress(); suppressClick.current = false;
          const trigger = event.currentTarget; const { clientX: x, clientY: y } = event;
          press.current = { x, y, timer: setTimeout(() => { suppressClick.current = true; open(routine, trigger, x, y); }, 500) };
        }}
        onPointerMove={(event) => { if (press.current && Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > 6) cancelPress(); }}
        onPointerUp={cancelPress} onPointerCancel={cancelPress} onPointerLeave={cancelPress}
        onClickCapture={(event) => {
          if ((event.target as HTMLElement).closest("[data-routine-toggle]")) { suppressClick.current = false; return; }
          if (suppressClick.current) { suppressClick.current = false; event.preventDefault(); event.stopPropagation(); }
        }}>
        <div className="commodore-routines-main">
          <span className="commodore-routines-name">{routine.name}</span><span className="commodore-routines-when">{scheduleWord(routine, language, t, view?.run.routineTimeZone)}</span>
        </div>
        <span data-routine-toggle onPointerDown={(event) => { cancelPress(); suppressClick.current = false; event.stopPropagation(); }} onClick={(event) => event.stopPropagation()} onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); }} onKeyDown={(event) => event.stopPropagation()}>
          <SettingsToggle checked={routine.enabled} ariaLabel={`${routine.name} · ${t(routine.enabled ? "commodore.routines.turnOff" : "commodore.routines.turnOn")}`} disabled={!online} busy={busy} onChange={(enabled) => toggle(routine, enabled)} />
        </span>
      </div>)}</div>
    </>}
    {notice ? <p role="status" className="commodore-routines-hint">{notice}</p> : null}
    {failure ? <p role="alert" className="commodore-routines-error">{failure}</p> : null}
    <PopupPortal open={isOpen} layerId={layerId} mode="modal" blocking={phone}>
      {menu && selected ? (
        <div data-context-rail-keep="" className={phone ? "commodore-routines-scrim" : "commodore-routines-menu-host"}>
          <div ref={menuRef} className={`commodore-routines-menu${phone ? " is-sheet" : ""}`} role={phone ? "dialog" : "menu"} aria-modal={phone ? true : undefined} aria-label={selected.name} onKeyDown={onMenuKey}>
            {/* 데스크톱 우클릭 메뉴는 사령관 메뉴처럼 머리 없이 항목만 선다. 휴대폰 시트는 줄이 가려지므로 대상 머리를 남긴다. */}
            {phone ? <div className="commodore-routines-menu-head">
              <div className="commodore-routines-menu-title">{selected.name}</div>
              <div className="commodore-routines-menu-meta">{scheduleWord(selected, language, t, view?.run.routineTimeZone)} · {t("commodore.routines.next")} {selected.enabled ? timeWord(view?.run.routineNextRuns?.[selected.id]) : t("commodore.routines.off")}</div>
              <p className="commodore-routines-menu-task">{selected.task}</p>
              {selected.lastRunAt ? <div className="commodore-routines-menu-meta">{t("commodore.routines.last")} {timeWord(selected.lastRunAt)}</div> : null}
            </div> : null}
            <button type="button" role={phone ? undefined : "menuitem"} disabled={!online || busy} onClick={() => toggle(selected)}><span className="commodore-routines-menu-glyph" aria-hidden="true">{selected.enabled ? <PauseIcon /> : <PlayIcon />}</span><span>{t(selected.enabled ? "commodore.routines.turnOff" : "commodore.routines.turnOn")}</span></button>
            <button type="button" role={phone ? undefined : "menuitem"} disabled={!online || busy || !selected.enabled} onClick={() => runNow(selected)}><span className="commodore-routines-menu-glyph" aria-hidden="true"><PlayIcon /></span><span>{t("commodore.routines.runNow")}</span></button>
            <div className="commodore-routines-separator" role="separator" />
            <button type="button" role={phone ? undefined : "menuitem"} className={`is-danger${armed ? " is-armed" : ""}`} disabled={!online || busy} onClick={() => {
              if (!armed) { setArmed(true); return; }
              void act(() => removeCommodoreRoutine(commodoreId, selected.id), t("commodore.routines.removed"));
            }}><span className="commodore-routines-menu-glyph" aria-hidden="true"><TrashIcon /></span><span>{t(armed ? "commodore.routines.confirmRemove" : "commodore.routines.remove")}</span></button>
          </div>
        </div>
      ) : null}
    </PopupPortal>
  </div>;
}
