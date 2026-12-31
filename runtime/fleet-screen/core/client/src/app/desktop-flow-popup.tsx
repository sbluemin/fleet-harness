import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { openConsoleArchive } from "../../../../features/settings/client/settings-door.js";
import { closeCommandBoard, openCommandBoard, openWholeCommandBoard } from "../../../../features/flow/client/command-board-store.js";
import type { FlowNavigation } from "../../../../features/flow/client/flow-navigation.js";
import { waitPresentedThen } from "../../../../features/admiral/client/admiral-avatar-paint.js";
import { closeUnifiedViewer, useViewerSeat } from "../chrome/media-viewer/unified-media-viewer-store.js";
import type { ScreenWindowHost } from "../../../../slots/index.js";
import { useConsoleLocale } from "../i18n/index.js";
import { serverOfCommodore } from "../../../../features/commodore/client/commodore-list.js";
import { ConversationPresenceSurface, useOptionalScreenStorage } from "../runtime/screen-context.js";
import { DESKTOP_FLOW_WIDTH_KEY } from "../runtime/screen-storage.js";
import { CompanionFlow } from "./companion-flow.js";
import { createGlide } from "./desktop-glide.js";
import { openInConsole, requestDesktopSide } from "./desktop-side-requests.js";
import { WindowChatContext } from "./window-chat-context.js";
import "./desktop-flow-popup.css";

/** 어느 크기에서나 지키는 가로세로 비율. */
const RATIO = 1160 / 680;
/** 처음 여는 크기와, 그때 화면 가장자리에 남기는 자리. */
const WIDTH = 1440;
const REST = { x: 48, y: 36 } as const;
/** 사람이 끌어 키우고 줄일 수 있는 한도. 보드가 휴대폰 배치로 바뀌기 전까지만 줄인다. */
const MIN_WIDTH = 860;
const EDGE = { x: 24, y: 20 } as const;
/** 끄는 변과 모서리. 값은 가운데에서 그쪽으로 가는 방향이다. */
const SIDES = [[0, -1, "n"], [1, 0, "e"], [0, 1, "s"], [-1, 0, "w"], [1, -1, "ne"], [1, 1, "se"], [-1, 1, "sw"], [-1, -1, "nw"]] as const;
/** 칩의 지름. 여기서 커지고 여기로 돌아간다. */
const CHIP = 26;
const SHOW_LIMIT_MS = 400;
const SHAPE = { rects: [], width: 0 } as const;

/** 화면에 맞춘 크기. `wanted`는 사람이 정한 폭이고, 좁은 화면에서 줄여 보여도 그대로 남는다. */
function fitFlow(wanted: number | null, width: number, height: number): { readonly width: number; readonly height: number } {
  const room = ({ x, y }: { readonly x: number; readonly y: number }): number => Math.min(width - x * 2, (height - y * 2) * RATIO);
  const fitted = Math.round(wanted === null ? Math.min(WIDTH, room(REST)) : Math.min(Math.max(wanted, MIN_WIDTH), room(EDGE)));
  return { width: fitted, height: Math.round(fitted / RATIO) };
}

function readWanted(raw: string | null | undefined): number | null {
  const width = Number(raw ?? NaN);
  return Number.isFinite(width) && width > 0 ? width : null;
}

/**
 * 바탕화면 가운데에 뜨는 플로우. 속은 콘솔의 플로우 그대로이고, 여기서는 칩에서 커지고 돌아가는 판과 밖을 받는 자리만 맡는다.
 * 한 번 연 뒤에는 숨기기만 해서 보던 자리와 쓰던 글이 남는다. 콘솔을 열면 같은 플로우가 거기에 서므로 거둔다.
 */
export function DesktopFlowPopup() {
  const chat = useContext(WindowChatContext);
  const popup = chat?.flowPopup ?? null;
  const consoleShown = chat?.talk?.form === "chat";
  const [kept, setKept] = useState(false);
  if (popup?.open && !kept) setKept(true);
  if (consoleShown && !popup && kept) setKept(false);
  if (!chat?.sideRoot || !kept) return null;
  return createPortal(<FlowPopup host={chat.host} open={popup?.open === true} veiled={chat.veiled} from={popup?.from ?? null} request={chat.flowRequest ?? null} />, chat.sideRoot);
}

function FlowPopup({ host, open, veiled, from, request }: {
  readonly host: ScreenWindowHost;
  readonly open: boolean;
  readonly veiled: boolean;
  readonly from: { readonly x: number; readonly y: number } | null;
  readonly request: ScreenWindowHost["initialTarget"]["flowRequest"];
}) {
  const korean = useConsoleLocale() === "ko";
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const bindCard = useCallback((element: HTMLDivElement | null) => { cardRef.current = element; setFrame(element); }, []);
  const width = useSyncExternalStore(subscribeSize, () => globalThis.innerWidth);
  const height = useSyncExternalStore(subscribeSize, () => globalThis.innerHeight);
  const storage = useOptionalScreenStorage()?.device ?? null;
  const [wanted, setWanted] = useState(() => readWanted(storage?.get(DESKTOP_FLOW_WIDTH_KEY)));
  const size = fitFlow(wanted, width, height);
  // 팝업은 언제나 가운데에 있다. 끄는 변이 커서를 따라오고 반대쪽도 같은 만큼 움직인다.
  const drag = useRef<{ readonly pointerId: number; readonly x: number; readonly y: number; readonly width: number } | null>(null);
  const resize = (event: React.PointerEvent, x: number, y: number): void => {
    const held = drag.current;
    if (!held || held.pointerId !== event.pointerId) return;
    const dx = (event.clientX - held.x) * x;
    const dy = (event.clientY - held.y) * y;
    // 모서리에서는 커서를 대각선 위로 내려 잰다.
    const grown = x === 0 ? dy * RATIO : y === 0 ? dx : (dx * RATIO + dy) * RATIO / (RATIO * RATIO + 1);
    const next = fitFlow(held.width + grown * 2, width, height).width;
    if (next === size.width) return;
    setWanted(next);
    try {
      storage?.set(DESKTOP_FLOW_WIDTH_KEY, String(next));
    } catch {
      // 저장소가 가득 차도 지금 크기는 바뀐다.
    }
  };
  const zoom = host.getZoomFactor?.() ?? 1;
  // 돌아갈 칩은 닫는 때의 자리다. 다 돌아간 뒤에는 알 수 없으므로 마지막 자리를 쥔다.
  const place = useRef({ x: 0, y: 0, ...size, viewWidth: width, viewHeight: height });
  place.current = {
    ...place.current, ...size, viewWidth: width, viewHeight: height,
    ...(from ? { x: from.x / zoom - width / 2, y: from.y / zoom - height / 2 } : open ? { x: 0, y: 0 } : {}),
  };
  const opened = useRef(open);
  opened.current = open;
  const [glide] = useState(() => createGlide([{
    element: () => cardRef.current,
    at: (value) => {
      const { x, y, width: w, height: h } = place.current;
      const small = CHIP / Math.min(w, h);
      return {
        transform: value === 1 ? "none" : `translate3d(${x * (1 - value)}px, ${y * (1 - value)}px, 0) scale(${small + (1 - small) * value})`,
        opacity: Math.min(1, value * 7),
      };
    },
  }], {
    omega: 17,
    surface: () => cardRef.current,
    onSettled: () => {
      if (opened.current) return;
      host.onSidePanel?.({ ...SHAPE, flow: "gone" });
    },
  }));
  useEffect(() => () => glide.dispose(), [glide]);
  useLayoutEffect(() => {
    if (!open) {
      if (glide.target() === 1) glide.to(0);
      else if (!glide.moving()) host.onSidePanel?.({ ...SHAPE, flow: "gone" });
      return undefined;
    }
    if (glide.moving()) {
      glide.to(1);
      return undefined;
    }
    glide.prime(1);
    return veiled ? undefined : waitPresentedThen(document.body, () => glide.to(1), SHOW_LIMIT_MS);
  }, [glide, host, open, veiled]);

  // 무엇을 보일지는 콘솔의 플로우와 같은 저장소가 정한다. 칩으로 열면 보던 것을 그대로 잇는다.
  const followed = useRef(0);
  useLayoutEffect(() => {
    if (!open) {
      closeCommandBoard();
      return;
    }
    const fresh = request && request.action !== "leave" && request.nonce !== followed.current ? request : null;
    if (fresh) followed.current = fresh.nonce;
    if (fresh?.whole) openWholeCommandBoard({ direct: true });
    else openCommandBoard({
      direct: true,
      ...(fresh?.commodoreId !== undefined ? { commodoreId: fresh.commodoreId } : {}),
      ...(fresh?.searchQuery !== undefined ? { searchQuery: fresh.searchQuery } : {}),
      ...(fresh?.clearCommodoreFilter !== undefined ? { clearCommodoreFilter: fresh.clearCommodoreFilter } : {}),
    });
  }, [open, request]);

  const { viewing, seatRef } = useViewerSeat(frame);
  useEffect(() => { if (!open && viewing) closeUnifiedViewer(); }, [open, viewing]);
  const navigation = useMemo<FlowNavigation>(() => ({
    // 대화로 나가면 팝업은 칩으로 돌아가고 두 칸이 펴진다.
    openCommodore: (commodoreId) => requestDesktopSide(host, {
      owner: { connectionId: serverOfCommodore(commodoreId)?.id ?? null, commodoreId }, left: { kind: "talk" },
    }),
    openObjective: (commodoreId, objectiveId) => requestDesktopSide(host, {
      owner: { connectionId: serverOfCommodore(commodoreId)?.id ?? null, commodoreId }, left: { kind: "commander", objectiveId }, detail: objectiveId,
    }),
    // 정리하고 되살리는 일은 콘솔에 있다.
    openArchive: () => {
      openInConsole(host, openConsoleArchive);
    },
  }), [host]);
  const close = useCallback((): void => host.onSidePanel?.({ ...SHAPE, flow: "close" }), [host]);
  // 크기를 끄는 동안 보드를 매번 다시 그리지 않는다.
  const board = useMemo(() => <CompanionFlow navigation={navigation} shown={open} onLeave={close} />, [close, navigation, open]);
  const left = Math.round((width - size.width) / 2);
  const top = Math.round((height - size.height) / 2);

  return (
    <ConversationPresenceSurface.Provider value={open ? "flow" : null}>
      {open ? <div className="desktop-flow-out" data-testid="desktop-flow-out" onPointerDown={(event) => event.preventDefault()} onClick={close} /> : null}
      <div
        ref={bindCard}
        className="desktop-flow"
        role="dialog"
        aria-label={korean ? "플로우" : "Flow"}
        data-testid="desktop-flow"
        inert={!open || undefined}
        style={{ width: size.width, height: size.height, left, top, visibility: "hidden" }}
      >
        {board}
        <div ref={seatRef} className="desktop-flow-file" />
      </div>
      {open ? (
        <div className="desktop-flow-sides" aria-hidden="true" style={{ width: size.width, height: size.height, left, top }}>
          {SIDES.map(([x, y, side]) => (
            <div
              key={side}
              data-side={side}
              data-testid={`desktop-flow-side-${side}`}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.preventDefault();
                event.currentTarget.setPointerCapture(event.pointerId);
                drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, width: size.width };
              }}
              onPointerMove={(event) => resize(event, x, y)}
              onLostPointerCapture={() => { drag.current = null; }}
            />
          ))}
        </div>
      ) : null}
    </ConversationPresenceSurface.Provider>
  );
}

function subscribeSize(notify: () => void): () => void {
  globalThis.addEventListener("resize", notify);
  return () => globalThis.removeEventListener("resize", notify);
}
