import { getState } from "../integration/store.js";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getConsoleAreaPopupRoot } from "@fleet-console/ui/console-area";

import { AdmiralAvatar, type AdmiralAvatarProps } from "../../../../features/admiral/client/admiral-avatar.js";
import type { AdmiralLanguage } from "../../../../features/admiral/client/i18n.js";
import { CommandBoardStage } from "../../../../features/workspace/client/command-board/command-board.js";
import type { FlowNavigation } from "../../../../features/workspace/client/command-board/flow-navigation.js";

import { flowMotionReduced, gatherFlowScene, openFlowMotion, startFlowMotion, type FlowGathered, type FlowMotion, type FlowMotionParts, type FlowScene } from "./companion-flow-motion.js";
import { useChatWays, type ChatAdmiralWays } from "./companion-chat-ways.js";
import { useAfterComposition } from "./companion-partners.js";
import "./companion-flow.css";

const TEXT = {
  ko: { back: (name: string) => `${name} 대화로 돌아가기` },
  en: { back: (name: string) => `Back to the ${name} chat` },
} as const;

export interface FlowSceneState {
  /** 앞에 선 화면. 움직이는 동안에는 향하는 쪽이다. */
  readonly scene: FlowScene;
  /** 플로우를 그려 둘 것인가. 거두는 동안에는 뒤에 남는다. */
  readonly drawn: boolean;
  readonly moving: boolean;
}

const readPart = (chat: HTMLElement | null, name: string): HTMLElement | null => chat?.parentElement?.querySelector<HTMLElement>(`.${name}`) ?? null;

function readParts(chat: HTMLElement | null): FlowMotionParts | null {
  const shell = chat?.parentElement;
  const flow = readPart(chat, "companion-flow");
  const admiral = readPart(chat, "companion-flow-admiral");
  const air = readPart(chat, "companion-flow-air");
  return shell && chat && flow && admiral && air ? { shell, chat, flow, admiral, air } : null;
}

const staysStill = (element: HTMLElement): boolean => typeof element.animate !== "function" || flowMotionReduced(element.ownerDocument);

/**
 * 플로우를 열고 닫으라는 뜻(`wanted`)과 눈에 보이는 화면을 나눈다. 바꾸기 전에 지금의 모습을 담고,
 * 새 화면이 그려지기 전에 움직임을 건다. 짓던 글자가 있으면 끝난 뒤에 바꾼다.
 */
export function useFlowScene(wanted: boolean, chatting: boolean, chat: HTMLElement | null): FlowSceneState {
  const next: FlowScene = wanted ? "flow" : "chat";
  const [state, setState] = useState<{ readonly scene: FlowScene; readonly moving: boolean }>({ scene: next, moving: false });
  const motion = useRef<FlowMotion | null>(null);
  /** 바꾸기 전에 담은 모습과 향하는 화면. */
  const gathered = useRef<{ readonly scene: FlowScene; readonly ghosts: FlowGathered } | null>(null);
  const afterComposition = useAfterComposition(chat?.parentElement ?? null);
  const latest = useRef(next);
  latest.current = next;
  /** 창이 뜨고 한 장이 그려졌다. 그전에 플로우가 되면 거둘 대화가 없다. */
  const settled = useRef(false);
  const [land] = useState(() => (): void => {
    motion.current = null;
    setState((current) => current.moving ? { ...current, moving: false } : current);
  });

  useLayoutEffect(() => {
    if (state.scene === next) return;
    const change = (): void => {
      if (latest.current !== next) return;
      if (motion.current && !motion.current.fresh) {
        motion.current.turn();
        setState({ scene: next, moving: true });
        return;
      }
      motion.current?.stop();
      motion.current = null;
      const air = readPart(chat, "companion-flow-air");
      const root = state.scene === "chat" ? chat : readPart(chat, "companion-flow");
      const moves = chatting && settled.current && root !== null && air !== null && !document.hidden && !staysStill(air);
      gathered.current = moves ? { scene: next, ghosts: gatherFlowScene(state.scene, root, air) } : null;
      setState({ scene: next, moving: moves });
    };
    if (chatting) afterComposition(change);
    else change();
  }, [afterComposition, chat, chatting, next, state.scene]);

  // 창을 여닫는 이동이 어느 제독에게서 뜨고 앉을지 이 값으로 안다.
  useLayoutEffect(() => {
    const shell = chat?.parentElement;
    if (!shell || !chatting) return undefined;
    shell.dataset.chatScene = state.scene;
    return () => { delete shell.dataset.chatScene; };
  }, [chat, chatting, state.scene]);

  // 화면이 바뀐 바로 그 그리기에서 움직임을 건다.
  useLayoutEffect(() => {
    const held = gathered.current;
    if (held && held.scene !== state.scene) return;
    gathered.current = null;
    const parts = readParts(chat);
    if (parts && held) {
      motion.current = startFlowMotion(parts, held.scene, held.ghosts, false, land);
      return;
    }
    // 닫혀 있던 창이 플로우로 열렸다. 퀵 입력에서 넓어질 때는 창이 자라는 중이라 자리를 잴 수 없다.
    if (!parts || !chatting || settled.current || state.scene !== "flow" || motion.current || parts.shell.dataset.widened || staysStill(parts.air)) return;
    motion.current = openFlowMotion(parts, land);
  });

  useEffect(() => {
    if (!chatting) return undefined;
    const frame = requestAnimationFrame(() => { settled.current = true; });
    return () => {
      cancelAnimationFrame(frame);
      settled.current = false;
    };
  }, [chatting]);
  useEffect(() => () => {
    motion.current?.stop();
    motion.current = null;
  }, []);

  return { scene: state.scene, drawn: chatting && (state.scene === "flow" || state.moving), moving: state.moving };
}

/**
 * 대화로 돌아가는 왼쪽 아래의 제독과, 복사본이 나는 층. 제독은 대화 중에도 자리를 지키며 가려져 있다.
 * 새로 세우면 첫 장이 늦어 제독이 사라지지만, 가린 것을 걷으면 그 자리에서 바로 그려진다.
 */
export function CompanionFlowAdmiral({ language, admiralFace, partnerName, shown, moving, onBack }: {
  readonly language: AdmiralLanguage;
  readonly admiralFace: AdmiralAvatarProps;
  /** 돌아가면 이어질 대화의 상대. */
  readonly partnerName: string;
  readonly shown: boolean;
  readonly moving: boolean;
  readonly onBack: () => void;
}) {
  const label = TEXT[language === "ko" ? "ko" : "en"].back(partnerName);
  const seatRef = useRef<HTMLButtonElement | null>(null);
  const ways = useMemo<ChatAdmiralWays>(() => ({ onTalk: onBack }), [onBack]);
  const { seatProps, box } = useChatWays(seatRef, ways, language, true);
  return (
    <>
      <div className="companion-flow-air" aria-hidden="true" />
      <button
        ref={seatRef}
        type="button"
        className="companion-flow-admiral"
        aria-label={label}
        title={label}
        data-testid="companion-flow-admiral"
        data-shown={shown || undefined}
        data-avatar-occluded={shown || moving ? undefined : "true"}
        inert={!shown || undefined}
        onClick={onBack}
        {...seatProps}
      >
        <AdmiralAvatar {...admiralFace} size={58} decorative testId="companion-flow-admiral-avatar" />
      </button>
      {box}
    </>
  );
}

/**
 * 채팅창이 통째로 플로우가 된 모습. 대화는 뒤에 그대로 있고, 왼쪽 아래에 선 제독을 누르면 돌아간다.
 * 플로우의 속은 어디서나 같은 `CommandBoardStage`다. 여기서는 창에 맞게 세우고 나가는 길만 맡는다.
 */
export function CompanionFlow({ navigation, shown, onLeave }: {
  readonly navigation: FlowNavigation;
  /** 앞에 서 있다. 거두는 동안에는 뒤에 남아 있을 뿐이다. */
  readonly shown: boolean;
  /** Esc로 물러난다. 플로우로 새로 연 창이면 창이 닫힌다. */
  readonly onLeave: () => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => { if (shown) rootRef.current?.focus({ preventScroll: true }); }, [shown]);

  // 플로우 안에서 열린 것이 먼저 물러난다. 그것들이 모두 닫힌 뒤의 Esc만 플로우에서 나간다.
  const leave = useRef(onLeave);
  leave.current = onLeave;
  useEffect(() => {
    if (!shown) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      const root = rootRef.current;
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229 || !root) return;
      const focused = document.activeElement;
      if (getState().objectiveRecordSearchOpen || root.inert || focused !== null && focused !== document.body && !root.contains(focused) && !focused.matches(".companion-flow-admiral")) return;
      if (getConsoleAreaPopupRoot()?.childElementCount || root.querySelector("[data-holds-escape]")) return;
      event.preventDefault();
      leave.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [shown]);

  return (
    <div ref={rootRef} className="companion-flow" tabIndex={-1} data-testid="companion-flow" data-behind-chat={!shown || undefined} inert={!shown || undefined}>
      <CommandBoardStage navigation={navigation} visible={shown} />
    </div>
  );
}
