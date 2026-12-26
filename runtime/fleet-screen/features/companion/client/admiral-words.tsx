import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Translate } from "@fleet-console/i18n";
import type { AdmiralTalkWords } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import {
  ADMIRAL_QUICK_WIDTH,
  computeAdmiralQuickBounds,
  type CompanionBounds,
  type CompanionPlacementAnchor,
} from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";

import type { CompanionWorkArea } from "../shared/companion-types.js";
import type { CompanionMessageKey } from "./i18n.js";

const REPLY_MS = 8_000;
/** 커서가 답 위에 머무는 동안에는 이 간격으로 떠났는지 다시 본다. */
const HOVER_RECHECK_MS = 300;
/** 이보다 길면 두 줄만 보이고, 누르면 퀵 입력에서 모두 편다. */
const LONG_REPLY = 90;
/** 퀵 입력에서 접히며 제 크기가 되기까지의 시간. */
const ARRIVE_MS = 340;
const DOT_PX = 28;
/** 완료 두 줄이 차지하는 가장 큰 자리. */
const FINISHED = { width: 248, height: 56 };
const EDGE_PX = 6;
/** 이보다 멀리 비켜야 하면 머리 위라고 할 수 없다. */
const MAX_LIFT_PX = 150;

/**
 * 완료 두 줄이 말이나 퀵 입력과 겹치면 얼마나 비켜 서야 하는가. 비켜 설 곳이 없으면 `null`이고, 말이 접힐 때까지 기다린다.
 * `below`는 두 줄이 발밑에 서는 자리다.
 */
export function computeFinishedLift(
  workArea: Pick<CompanionWorkArea, "width" | "height">,
  anchor: CompanionPlacementAnchor,
  taken: CompanionBounds,
): number | null {
  const radius = (anchor.actorSize ?? 45) * 0.65;
  const head = anchor.y - radius - EDGE_PX;
  const below = head < 76;
  const x = anchor.x < 76 ? EDGE_PX : anchor.x > workArea.width - 76 ? workArea.width - FINISHED.width - EDGE_PX : anchor.x - FINISHED.width / 2;
  const y = below ? anchor.y + radius : head - FINISHED.height;
  const rim = 18;
  const overlaps = taken.x - rim < x + FINISHED.width && x < taken.x + taken.width + rim
    && taken.y - rim < y + FINISHED.height && y < taken.y + taken.height + rim;
  if (!overlaps) return 0;
  const lift = below ? taken.y + taken.height + rim - y : taken.y - rim - y - FINISHED.height;
  const fits = y + lift >= 4 && y + FINISHED.height + lift <= workArea.height - 4;
  return fits && Math.abs(lift) <= MAX_LIFT_PX ? Math.round(lift) : null;
}

/** 제독 곁에 뜨는 말. 보낸 말, 온 답, 보지 못한 채 지나간 답의 표시를 한 자리에서 이어 보인다. */
export function AdmiralWords({ words, said, reply, anchor, workArea, t, from, held, onShown, onPress, onSeen, onPassed, onBounds }: {
  readonly words: AdmiralTalkWords;
  readonly said: string;
  readonly reply: string;
  readonly anchor: CompanionPlacementAnchor;
  readonly workArea: CompanionWorkArea;
  readonly t: Translate<CompanionMessageKey>;
  /** 퀵 입력이 접히며 나왔으면 그 자리. */
  readonly from: CompanionBounds | null;
  /** 퀵 입력의 카드가 다른 창에 아직 남아 있다. 그 자리에 그려 두고 `onShown`으로 알린 뒤, 풀리면 줄어든다. */
  readonly held: boolean;
  readonly onShown: () => void;
  readonly onPress: () => void;
  readonly onSeen: () => void;
  readonly onPassed: () => void;
  /** 차지한 자리. 완료 두 줄이 이 자리를 비켜 선다. */
  readonly onBounds: (bounds: CompanionBounds | null) => void;
}) {
  const inner = useRef<HTMLSpanElement | null>(null);
  const hovering = useRef(false);
  const { phase } = words;
  const text = phase === "sent" ? said : reply;
  const long = phase === "reply" && text.length > LONG_REPLY;
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = inner.current;
    if (!element || phase === "passed") return;
    const width = Math.ceil(element.offsetWidth);
    const height = Math.ceil(element.offsetHeight);
    setSize((current) => current.width === width && current.height === height ? current : { width, height });
  }, [long, phase, text, workArea.width]);

  useEffect(() => {
    if (phase !== "reply") return undefined;
    if (hovering.current) onSeen();
    let timer = window.setTimeout(function pass() {
      if (hovering.current) {
        timer = window.setTimeout(pass, HOVER_RECHECK_MS);
        return;
      }
      onPassed();
    }, REPLY_MS);
    return () => window.clearTimeout(timer);
  }, [onPassed, onSeen, phase, reply]);

  const bounds = computeAdmiralQuickBounds({ ...workArea, x: 0, y: 0 }, anchor, phase === "passed" ? { width: DOT_PX, height: DOT_PX } : size);
  const { x, y, width, height } = bounds;
  const [arriving, setArriving] = useState(from);
  useEffect(() => {
    if (!arriving || held) return undefined;
    // 접힌 자리를 한 번 그린 뒤에야 줄어드는 움직임이 이어진다.
    const frame = requestAnimationFrame(() => setArriving(null));
    return () => cancelAnimationFrame(frame);
  }, [arriving, held]);
  useEffect(() => {
    if (!held) return undefined;
    // 두 번째 그리기에 왔으면 앞의 것은 화면에 올랐다.
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(onShown); });
    return () => cancelAnimationFrame(frame);
  }, [held, onShown]);
  const drawn = arriving ?? bounds;
  // 카드 크기에서 줄어드는 동안에는 누르는 것이 아니다. 멈춘 커서 아래를 지나가며 뒤 앱의 클릭을 가로채지 않는다.
  const [settled, setSettled] = useState(from === null);
  useEffect(() => {
    if (settled || held) return undefined;
    const timer = window.setTimeout(() => setSettled(true), ARRIVE_MS);
    return () => window.clearTimeout(timer);
  }, [held, settled]);
  useLayoutEffect(() => { onBounds({ x, y, width, height }); }, [height, onBounds, width, x, y]);
  useLayoutEffect(() => () => onBounds(null), [onBounds]);

  const label = phase === "passed"
    ? t("companion.words.passedAria")
    : t(phase === "sent" ? "companion.words.sentAria" : "companion.words.replyAria", { text });
  return (
    <button
      type="button"
      className="companion-admiral-words"
      data-companion-hit={settled ? "" : undefined}
      data-phase={phase}
      data-testid="companion-admiral-words"
      aria-label={label}
      aria-live="polite"
      data-arrived={from ? "from-quick" : undefined}
      style={{ left: drawn.x, top: drawn.y, width: drawn.width, height: drawn.height, pointerEvents: settled ? undefined : "none" }}
      onPointerEnter={() => { hovering.current = true; if (phase === "reply") onSeen(); }}
      onPointerLeave={() => { hovering.current = false; }}
      onPointerDown={(event) => { if (event.button === 0) event.stopPropagation(); }}
      onClick={onPress}
    >
      {phase === "passed" ? <i aria-hidden="true" /> : (
        <span ref={inner} className="companion-admiral-words-text" style={{ maxWidth: Math.min(ADMIRAL_QUICK_WIDTH, workArea.width - 24) }}>
          <span className={long ? "is-brief" : undefined}>{text}</span>
          {long && <small>{t("companion.words.more")}</small>}
        </span>
      )}
    </button>
  );
}
