import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactElement, type RefObject } from "react";
import "./panel-fade.css";

const TITLE_MOTION_ID = "panel-title";

const PanelFadeLeavingContext = createContext<boolean | null>(null);

/** 사라지는 중인 화면이면 true, 보이는 화면이면 false, `PanelFadeSwitch` 밖이면 null. */
export function usePanelFadeLeaving(): boolean | null {
  return useContext(PanelFadeLeavingContext);
}

/** 이 요소의 페이드가 끝나면(전환이 없으면 바로) 부른다. 시간은 CSS만 안다. */
export function afterPanelFade(element: HTMLElement | null, done: () => void): () => void {
  const fades = element && typeof element.getAnimations === "function"
    ? element.getAnimations().filter((motion) => (motion as CSSTransition).transitionProperty === "opacity")
    : [];
  if (fades.length === 0) {
    done();
    return () => {};
  }
  let live = true;
  void Promise.allSettled(fades.map((fade) => fade.finished)).then(() => { if (live) done(); });
  return () => { live = false; };
}

/** 누른 줄의 제목과 상세의 제목을 같은 높이로 겹쳐 함께 옮긴다. */
export function movePanelTitle(from: HTMLElement | null | undefined, to: HTMLElement | null | undefined): void {
  if (!from?.isConnected || !to?.isConnected || typeof from.animate !== "function" || typeof from.getAnimations !== "function") return;
  if (document.documentElement.dataset.reduceMotion === "on" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const middle = (element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    return rect.top + rect.height / 2;
  };
  const start = middle(from);
  for (const element of [from, to]) {
    for (const motion of element.getAnimations()) {
      if (motion.id === TITLE_MOTION_ID) motion.cancel();
    }
  }
  const end = middle(to);
  for (const element of [from, to]) {
    const rest = middle(element);
    element.animate([start, end].map((y) => ({ transform: `translateY(${y - rest}px)` })), {
      id: TITLE_MOTION_ID, duration: 440, easing: "cubic-bezier(.35,0,.15,1)",
    });
  }
}

/** 전환 안에서 보이는(또는 떠나는) 목표 상세의 제목. */
export function panelSheetTitle(host: HTMLElement | null, leaving: boolean): HTMLElement | null {
  return host?.querySelector<HTMLElement>(
    `.panel-fade-layer[data-hidden="${leaving}"] .command-board-sheet-title`,
  ) ?? null;
}

/** 상세가 덮은 목록 본문은 페이드가 끝나면 내리고, 돌아올 때는 같은 커밋에서 되살린다. */
export function usePanelListBody(owner: string, detailOpen: boolean, listRef: RefObject<HTMLElement | null>): boolean {
  const [listOwner, setListOwner] = useState(detailOpen ? null : owner);
  useLayoutEffect(() => {
    if (!detailOpen) {
      setListOwner(owner);
      return;
    }
    return afterPanelFade(listRef.current, () => setListOwner(null));
  }, [detailOpen, listRef, owner]);
  return !detailOpen || listOwner === owner;
}

interface PanelFadeEntry {
  readonly key: string;
  readonly initial: boolean;
}

/**
 * 하나뿐인 자식의 key가 바뀌면 이전 화면을 비활성으로 남겨 새 화면과 교차시킨다.
 * 처음부터 있던 화면은 페이드하지 않는다. 자식이 null이면 이전 화면만 사라진다.
 */
export function PanelFadeSwitch({ children, className }: {
  readonly children: ReactElement | null;
  readonly className?: string;
}) {
  const active = children?.key ?? null;
  const [{ shown, entries }, setState] = useState<{ readonly shown: string | null; readonly entries: readonly PanelFadeEntry[] }>(() => ({
    shown: active,
    entries: active === null ? [] : [{ key: active, initial: true }],
  }));
  const nodes = useRef(new Map<string, ReactElement>());
  if (children && active !== null) nodes.current.set(active, children);
  if (shown !== active) {
    setState({
      shown: active,
      // 새 화면을 앞에 둬 DOM 조회가 보이는 화면을 먼저 찾게 한다. 남은 화면은 옮기지 않아야 전환이 끊기지 않는다.
      entries: active === null || entries.some((entry) => entry.key === active)
        ? entries
        : [{ key: active, initial: false }, ...entries],
    });
  }
  const remove = useCallback((key: string) => {
    setState((current) => {
      if (current.shown === key) return current;
      nodes.current.delete(key);
      return { ...current, entries: current.entries.filter((entry) => entry.key !== key) };
    });
  }, []);
  return (
    <div className={`panel-fade-switch${className ? ` ${className}` : ""}`} inert={active === null}>
      {entries.map((entry) => (
        <PanelFadeLayer key={entry.key} entry={entry} leaving={entry.key !== active} onLeft={remove}>
          {nodes.current.get(entry.key) ?? null}
        </PanelFadeLayer>
      ))}
    </div>
  );
}

function PanelFadeLayer({ entry, leaving, onLeft, children }: {
  readonly entry: PanelFadeEntry;
  readonly leaving: boolean;
  readonly onLeft: (key: string) => void;
  readonly children: ReactElement | null;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (leaving) return afterPanelFade(ref.current, () => onLeft(entry.key));
  }, [entry.key, leaving, onLeft]);
  return (
    <div
      ref={ref}
      className="panel-fade panel-fade-layer"
      data-hidden={leaving}
      data-initial={entry.initial ? "" : undefined}
      data-enter={entry.initial ? undefined : ""}
      inert={leaving}
    >
      <PanelFadeLeavingContext.Provider value={leaving}>{children}</PanelFadeLeavingContext.Provider>
    </div>
  );
}
