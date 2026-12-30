import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import "@fleet-console/markdown/styles.css";
import type { ConsoleLocale, Translate } from "@fleet-console/i18n";
import type { AdmiralTalkWords } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import {
  ADMIRAL_QUICK_WIDTH,
  computeAdmiralQuickBounds,
  type CompanionBounds,
  type CompanionPlacementAnchor,
} from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";

import { splitConclusion } from "../../admiral/client/admiral-answers.js";
import { admiralReplyBody, admiralReplyText } from "../../admiral/client/admiral-summary-line.js";
import { StreamedMarkdown } from "../../execution/client/agent/streamed-markdown.js";
import type { CompanionWorkArea } from "../shared/companion-types.js";
import type { CompanionMessageKey } from "./i18n.js";

/** 짧은 답은 8초, 긴 답은 글자당 0.1초씩 최대 90초. 읽는 동안에는 재지 않는다. */
function readingTime(text: string): number {
  return Math.min(90_000, Math.max(8_000, text.length * 100));
}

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
export function AdmiralWords({ words, said, reply, note, anchor, workArea, t, locale, from, held, onShown, onPress, onOpenLink, onSeen, onPassed, onBounds }: {
  readonly words: AdmiralTalkWords;
  readonly said: string;
  readonly reply: string;
  /** 첫 답에서 바로잡은 것이 있다는 한 줄. 결론 바로 뒤에 선다. */
  readonly note?: string | undefined;
  readonly anchor: CompanionPlacementAnchor;
  readonly workArea: CompanionWorkArea;
  readonly t: Translate<CompanionMessageKey>;
  readonly locale: ConsoleLocale;
  /** 퀵 입력이 접히며 나왔으면 그 자리. */
  readonly from: CompanionBounds | null;
  /** 퀵 입력의 카드가 다른 창에 아직 남아 있다. 그 자리에 그려 두고 `onShown`으로 알린 뒤, 풀리면 줄어든다. */
  readonly held: boolean;
  readonly onShown: () => void;
  readonly onPress: (type: "words" | "chat") => void;
  /** 답 속의 웹 링크를 눌렀다. */
  readonly onOpenLink?: ((url: string) => void) | undefined;
  readonly onSeen: () => void;
  readonly onPassed: () => void;
  /** 차지한 자리. 완료 두 줄이 이 자리를 비켜 선다. */
  readonly onBounds: (bounds: CompanionBounds | null) => void;
}) {
  const inner = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const [hovering, setHovering] = useState(false);
  const [focused, setFocused] = useState(false);
  const [lastScroll, setLastScroll] = useState(0);
  const { phase } = words;
  const fixed = phase === "reply" ? note : undefined;
  const answer = useMemo(() => admiralReplyText(reply), [reply]);
  const text = phase === "sent" ? said : answer.text;
  const [conclusion, rest] = useMemo(() => {
    const source = admiralReplyBody(reply);
    return fixed ? splitConclusion(source) : [source, ""];
  }, [fixed, reply]);
  const [size, setSize] = useState({ width: 0, height: 0, footer: 0 });
  const bounds = computeAdmiralQuickBounds({ ...workArea, x: 0, y: 0 }, anchor, phase === "passed"
    ? { width: DOT_PX, height: DOT_PX }
    : { width: size.width, height: size.height + size.footer, scrollable: phase === "reply" });
  const { x, y, width, height } = bounds;
  const showMore = phase === "reply" && (answer.hasCard || size.height > height);
  useLayoutEffect(() => {
    const element = inner.current;
    if (!element || phase === "passed") return;
    // 스크롤 영역은 줄어들어도 본문은 제 높이 그대로다. 단추가 들어설 때도 본문만으로 넘침을 판정한다.
    const measure = () => {
      const width = element.offsetWidth;
      const height = body.current?.offsetHeight ?? 0;
      const footer = more.current?.offsetHeight ?? 0;
      setSize((current) => current.width === width && current.height === height && current.footer === footer
        ? current : { width, height, footer });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (body.current) observer.observe(body.current);
    if (more.current) observer.observe(more.current);
    return () => observer.disconnect();
  }, [phase, showMore, text, workArea.width]);

  useEffect(() => {
    if (phase !== "reply") return;
    if (hovering || focused) {
      if (!words.seen) onSeen();
      return;
    }
    const timer = window.setTimeout(onPassed, readingTime(text));
    return () => window.clearTimeout(timer);
  }, [focused, hovering, lastScroll, onPassed, onSeen, phase, text, words.seen]);

  // 터치로 손을 뗀 뒤에도 관성 스크롤이 끝날 때까지 읽는 시간을 갱신한다.
  const onScroll = () => {
    if (phase !== "reply" || hovering || focused) return;
    if (!words.seen) onSeen();
    setLastScroll(Date.now());
  };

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

  // 창은 웹 주소만 연다. 나머지 링크는 말풍선을 누른 것과 같다.
  const onLink = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const link = event.target instanceof Element ? event.target.closest("a") : null;
    if (!link) return;
    event.preventDefault();
    if (onOpenLink && /^https?:/iu.test(link.getAttribute("href") ?? "")) onOpenLink(link.href);
    else onPress("words");
  };
  const prose = (source: string) => source
    ? <StreamedMarkdown text={source} streaming={false} className="markdown-body" language={locale} siteLinks />
    : null;

  const label = phase === "passed"
    ? t("companion.words.passedAria")
    : t(phase === "sent" ? "companion.words.sentAria" : "companion.words.replyAria", { text });
  return (
    <div
      className="companion-admiral-words"
      data-companion-hit={settled ? "" : undefined}
      data-phase={phase}
      data-testid="companion-admiral-words"
      aria-live="polite"
      data-arrived={from ? "from-quick" : undefined}
      style={{ left: drawn.x, top: drawn.y, width: drawn.width, height: drawn.height, pointerEvents: settled ? undefined : "none" }}
      onPointerEnter={() => setHovering(true)}
      onPointerLeave={() => setHovering(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onPointerDown={(event) => { if (event.button === 0) event.stopPropagation(); }}
    >
      {phase === "passed" ? (
        <button type="button" aria-label={label} onClick={() => onPress("words")}><i aria-hidden="true" /></button>
      ) : (
        <div ref={inner} className="companion-admiral-words-text" style={{ maxWidth: Math.min(ADMIRAL_QUICK_WIDTH, workArea.width - 24) }}>
          {(text || !showMore) && (
            <div className="companion-admiral-words-scroll" onScroll={onScroll}>
              {/* 답 전체를 누르는 단추는 글 뒤에 깔린다. 글 속의 링크가 단추 안에 들어가지 않는다. */}
              <div ref={body} className="companion-admiral-words-body">
                <button type="button" aria-label={label} onClick={() => onPress("words")}>{phase === "sent" ? text : null}</button>
                {phase === "reply" && (
                  // 단추의 이름이 답을 모두 읽는다. 같은 글을 두 번 알리지 않는다.
                  <div className="companion-admiral-words-reply" aria-live="off" onClick={onLink}>
                    {prose(conclusion)}
                    {fixed ? <em>{fixed}</em> : null}
                    {prose(rest)}
                  </div>
                )}
              </div>
            </div>
          )}
          {showMore && (
            <button type="button" ref={more} className="companion-admiral-words-more" onClick={() => onPress("chat")}>
              {t("companion.words.more")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
