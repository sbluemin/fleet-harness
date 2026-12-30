import { useId, useLayoutEffect, useState, type CSSProperties, type ReactNode } from "react";
import { useAnchoredPopover } from "@fleet-console/ui/anchored-popover";
import { ChevronGlyph } from "../../../../../foundation/ui/react.js";
import { useT } from "../../../../../core/client/src/i18n/index.js";
import type { ContextRailSession } from "../../../shared/context-rail.js";
import { useAvatarAccent } from "../../../../commodore/client/avatars/avatar-accent.js";
import { ContextArc, ContextCard, UnifiedContextList, chipLabel, percentOf, ratioOf, toneOf } from "./rail.js";
import { useContextFlyout, useContextRailState } from "./store.js";
import "./avatar-context-pill.css";

/** 이름표가 앵커다. 아바타의 실제 캔버스와 상단 도구는 열고 닫을 때도 옮기지 않는다. */
export function AvatarContextPill({
  session,
  avatarKey = null,
  section = null,
  titleTone = false,
  titleMark,
  titleEnd,
  members,
  tone,
}: {
  readonly session: ContextRailSession;
  /** 여럿이 함께 있는 대화면 저마다의 세션. `session`은 이름과 가장 많이 쓴 값을 보인다. */
  readonly members?: readonly ContextRailSession[] | undefined;
  /** 아바타 하나의 색을 따르지 않는 대화의 색. */
  readonly tone?: CSSProperties | undefined;
  readonly avatarKey?: string | null;
  readonly section?: string | null;
  readonly titleTone?: boolean;
  /** 이름 앞의 표시. */
  readonly titleMark?: ReactNode;
  /** 이름 뒤의 표시. */
  readonly titleEnd?: ReactNode;
}) {
  const avatarTone = useAvatarAccent(avatarKey);
  const accent = tone ?? avatarTone;
  const t = useT();
  const state = useContextRailState();
  const { flyout, read: readFlyout, set: setContextFlyout } = useContextFlyout();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [hintDismissed, setHintDismissed] = useState(false);
  const id = useId();
  const member = members?.find((candidate) => candidate.id === flyout);
  const open = flyout === session.id || member !== undefined;
  const { present, surfaceRef } = useAnchoredPopover({
    side: "top",
    active: open && anchor ? { id: session.id, anchor, value: session } : null,
    onSuperseded: () => {
      const current = readFlyout();
      if (current === session.id || members?.some((candidate) => candidate.id === current)) setContextFlyout(null);
    },
  });
  const visible = present !== null;
  // 분할로 좁아진 대화 칸과 창의 양쪽 경계를 모두 지킨다. 이름표가 중앙에서 밀렸을 때만 면을 옮긴다.
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    const column = anchor?.closest(".conversation-column");
    const win = anchor?.ownerDocument.defaultView;
    const header = surface?.parentElement;
    if (!visible || !anchor || !surface || !header || !column || !win) return;
    const place = () => {
      const area = column.getBoundingClientRect();
      const pill = anchor.getBoundingClientRect();
      const left = Math.max(0, area.left) + 12;
      const right = Math.min(win.innerWidth, area.right) - 12;
      const width = Math.min(334, Math.max(0, right - left));
      const x = Math.min(right - width, Math.max(left, (pill.left + pill.right - width) / 2));
      surface.style.width = `${width}px`;
      surface.style.left = `${x - header.getBoundingClientRect().left}px`;
      surface.style.maxHeight = `${Math.max(0, Math.min(area.bottom, win.innerHeight) - pill.top - 12)}px`;
    };
    place();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(column);
    observer?.observe(anchor);
    win.addEventListener("resize", place);
    return () => {
      observer?.disconnect();
      win.removeEventListener("resize", place);
    };
  }, [anchor, visible, surfaceRef]);

  const measure = session.measure;
  const label = !members ? chipLabel(session, t) : `${session.name} · ${measure
    ? t("conversation.rail.unifiedAria", { count: String(members.length), percent: String(percentOf(measure)) })
    : t("conversation.rail.unifiedUnmeasuredAria", { count: String(members.length) })}`;
  const close = () => {
    setContextFlyout(null);
    anchor?.focus({ preventScroll: true });
  };
  return (
    <>
      <button
        type="button"
        className={`conversation-pill conversation-avatar-pill avatar-context-trigger${toneOf(measure)}`}
        ref={setAnchor}
        style={accent}
        data-context-rail-keep=""
        data-context-header-trigger=""
        data-present={visible || undefined}
        aria-label={`${t("conversation.rail.title")} · ${label}`}
        aria-controls={visible ? id : undefined}
        aria-expanded={open}
        onClick={() => { setHintDismissed(true); setContextFlyout(open ? null : session.id); }}
        onBlur={() => setHintDismissed(false)}
        onPointerLeave={() => setHintDismissed(false)}
        onKeyDown={(event) => { if (event.key === "Escape") setHintDismissed(true); }}
      >
        <span className="conversation-pill-details">
          {section ? (
            <span className="group-chat-section-tag conversation-avatar-section-tag" title={section}>
              {section}
            </span>
          ) : null}
          <span className={`conversation-pill-title${titleTone ? " is-avatar-tone" : ""}`}>{titleMark}{session.name}</span>
          {titleEnd}
          {members ? <span className="conversation-pill-sub avatar-context-count">· {t(members.length === 1 ? "conversation.pill.rosterCount_one" : "conversation.pill.rosterCount_other", { count: members.length })}</span> : null}
          <span className="avatar-context-mode" aria-hidden="true">
            <span className="avatar-context-meter">
              <ContextArc ratio={ratioOf(measure)} size={14} />
              {measure ? `${percentOf(measure)}%` : "—"}
            </span>
            <span className="avatar-context-title">{t("conversation.rail.shortTitle")}</span>
          </span>
          <ChevronGlyph direction="down" className="avatar-context-chevron" />
        </span>
      </button>
      {!visible && !hintDismissed ? <span className="avatar-context-hint" aria-hidden="true">{label}</span> : null}
      {present ? (
        <div id={id} ref={surfaceRef} className="anchored-popover avatar-context-surface" data-context-rail-keep="" inert={!open} aria-hidden={!open}>
          <div className="anchored-popover-window">
            <div className="anchored-popover-content">
              <button type="button" className="avatar-context-close" aria-label={t("conversation.rail.closePanel")} onClick={close}>✕</button>
              <div className="avatar-context-scroll" tabIndex={0} role="region" aria-label={t("conversation.rail.title")}>
                {members
                  ? <UnifiedContextList sessions={members} initialSessionId={member?.id ?? null} state={state} t={t} />
                  : <ContextCard session={present.value} open forced state={state} t={t} />}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
