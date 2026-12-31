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
import { ConversationPresenceSurface } from "../runtime/screen-context.js";
import { CompanionFlow } from "./companion-flow.js";
import { createGlide } from "./desktop-glide.js";
import { openInConsole, requestDesktopSide } from "./desktop-side-requests.js";
import { WindowChatContext } from "./window-chat-context.js";
import "./desktop-flow-popup.css";

/** 지금 콘솔 창의 플로우보다 조금 넓고, 화면 가장자리에서 이만큼 물러난다. */
const WIDTH = 1160;
const HEIGHT = 680;
const EDGE_X = 48;
const EDGE_Y = 36;
/** 칩의 지름. 여기서 커지고 여기로 돌아간다. */
const CHIP = 26;
const SHOW_LIMIT_MS = 400;
const SHAPE = { rects: [], width: 0 } as const;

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
  const size = { width: Math.min(WIDTH, width - EDGE_X * 2), height: Math.min(HEIGHT, height - EDGE_Y * 2) };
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
  const close = (): void => host.onSidePanel?.({ ...SHAPE, flow: "close" });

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
        style={{ width: size.width, height: size.height, left: (width - size.width) / 2, top: (height - size.height) / 2, visibility: "hidden" }}
      >
        <CompanionFlow navigation={navigation} shown={open} onLeave={close} />
        <div ref={seatRef} className="desktop-flow-file" />
      </div>
    </ConversationPresenceSurface.Provider>
  );
}

function subscribeSize(notify: () => void): () => void {
  globalThis.addEventListener("resize", notify);
  return () => globalThis.removeEventListener("resize", notify);
}
