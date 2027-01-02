import type { ConsoleLocale } from "@fleet-console/i18n";
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";

import { KitButton } from "../kit/world-kit.js";
import { WorldIcon, type WorldIconName } from "../world-icons.js";
import "./acts.css";

/**
 * 놀이 카드. 모든 놀이가 오른쪽 아래의 이 카드 하나를 쓴다: 제목과 닫기, 한 줄, 몸통, 노란 버튼 하나.
 * 화면을 덮지 않으므로 뒤의 월드가 그대로 보인다. Esc는 `use-world-shortcuts.ts`가 한 겹씩 닫는다.
 */
export function PlayCard({ locale, icon, name, label, line, tools, leave, onClose, pressOutside = false, action, children, testId }: {
  readonly locale: ConsoleLocale | undefined;
  readonly icon: WorldIconName;
  readonly name: string;
  /** 접근성 이름이 제목과 다를 때만 쓴다. */
  readonly label?: string | undefined;
  readonly line?: ReactNode;
  /** 제목 옆의 작은 버튼. */
  readonly tools?: ReactNode;
  /** 닫기 자리에 설 다른 버튼. */
  readonly leave?: ReactNode;
  readonly onClose: () => void;
  /** 월드의 빈 곳을 눌러도 닫는다. 그리던 것이나 굽던 것이 있는 놀이에는 쓰지 않는다. */
  readonly pressOutside?: boolean | undefined;
  /** 지금 누를 것 하나. */
  readonly action?: ReactNode;
  readonly children?: ReactNode;
  readonly testId?: string | undefined;
}) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!pressOutside) return;
    const press = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.matches(".the-world-canvas")) return;
      event.stopPropagation();
      close.current();
    };
    window.addEventListener("pointerdown", press, true);
    return () => window.removeEventListener("pointerdown", press, true);
  }, [pressOutside]);

  return (
    <section className="twk twk-win twk-in twk-acts-card" role="dialog" aria-label={label ?? name} data-testid={testId}
      onPointerDown={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()}>
      <header className="twk-acts-head">
        <WorldIcon name={icon} size={18} />
        <h3 className="twk-one">{name}</h3>
        {tools}
        {leave ?? <KitButton icon="close" label={locale === "en" ? "Close (Esc)" : "닫기 (Esc)"} onClick={onClose} />}
      </header>
      {line ? <p className="twk-acts-line">{line}</p> : null}
      {children ? <div className="twk-acts-body twk-scroll">{children}</div> : null}
      {action ? <div className="twk-acts-go">{action}</div> : null}
    </section>
  );
}

/** 카드의 목록 한 줄. 끝낸 것은 체크로, 하는 일이 있으면 줄 전체가 버튼이다. */
export function PlayRow({ done = false, art, name, sub, note, end, on = false, quiet = false, onPress, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "name" | "onClick"> & {
  readonly done?: boolean | undefined;
  /** 체크 자리에 설 그림. */
  readonly art?: ReactNode;
  readonly name: ReactNode;
  /** 이름 아래의 작은 글. */
  readonly sub?: ReactNode;
  readonly note?: ReactNode;
  readonly end?: ReactNode;
  readonly on?: boolean | undefined;
  /** 아직 만나지 못한 것. 이름 대신 단서를 적는다. */
  readonly quiet?: boolean | undefined;
  readonly onPress?: (() => void) | undefined;
}) {
  const body = (
    <>
      {art ?? <span className="twk-acts-done" aria-hidden="true">{done ? <WorldIcon name="check" size={14} /> : null}</span>}
      <span className="twk-acts-name"><b>{name}</b>{sub ? <small>{sub}</small> : null}</span>
      {note !== undefined && note !== null ? <span className="twk-acts-note twk-dim">{note}</span> : null}
    </>
  );
  if (!onPress) return <div className={`twk-row twk-acts-row is-still${on ? " is-at" : ""}${quiet ? " is-quiet" : ""}`}>{body}{end}</div>;
  if (!end) return <button type="button" {...rest} className={`twk-row twk-acts-row${on ? " is-on" : ""}`} onClick={onPress}>{body}</button>;
  return (
    <div className={`twk-row twk-acts-row${on ? " is-on" : ""}`}>
      <button type="button" {...rest} className="twk-row-hit" onClick={onPress}>{body}</button>
      {end}
    </div>
  );
}

const PART = /\s·\s|,\s/;
const KEY = /(?<![A-Za-z])(?:WASD|Shift|Space|Enter|Esc|[WASDEQ]|[←→↑↓])(?![A-Za-z])/g;
/** 나란한 자판(「A D」)은 한 묶음이라 줄이 바뀌어도 떨어지지 않는다. */
const KEYS = new RegExp(`(${KEY.source}(?:[\\s·/]+${KEY.source})*)`);

/** 끊어 쓴 자리로 나누되, 자판만 있는 조각은 뒤의 글에 붙인다(「A · D 방향」은 하나다). */
function keyParts(text: string): string[] {
  const parts: string[] = [];
  let held = "";
  for (const part of text.split(PART)) {
    held = held ? `${held} ${part}` : part;
    if (!held.replace(KEY, "").replace(/[·/]/g, "").trim()) continue;
    parts.push(held);
    held = "";
  }
  return held ? [...parts, held] : parts;
}

/** 조작 안내 한 줄. 글 속의 자판 이름을 자판 모양으로 그리고, 끊어 쓴 자리는 여백으로 나눈다. */
export function PlayKeys({ text, className }: { readonly text: string; readonly className?: string | undefined }) {
  return (
    <p className={`twk-acts-keys${className ? ` ${className}` : ""}`}>
      {keyParts(text).map((part, index) => (
        <span key={index}>
          {part.split(KEYS).map((piece, at) => {
            if (at % 2) return <span key={at}>{piece.match(KEY)?.map((key) => <kbd key={key} className="twk-key">{key}</kbd>)}</span>;
            const word = piece.replace(/^[\s·/]+|[\s·/]+$/g, "");
            return word ? <span key={at}>{word}</span> : null;
          })}
        </span>
      ))}
    </p>
  );
}

const KEYS_SEEN_MS = 12_000;

/** 탈것을 모는 동안의 아래쪽 막대. 조작은 시작할 때와 바뀔 때만 잠깐 보이고, 빠르기와 지금 있는 곳은 남는다. */
export function PlayRideBar({ locale, rideId, text, onStop }: {
  readonly locale: ConsoleLocale | undefined;
  readonly rideId: string;
  readonly text: string;
  readonly onStop: () => void;
}) {
  const parts = keyParts(text);
  const keys = parts.filter((part) => KEYS.test(part)).join();
  const [seen, setSeen] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setSeen(keys), KEYS_SEEN_MS);
    return () => window.clearTimeout(timer);
  }, [keys]);
  const shown = keys === seen ? parts.filter((part) => !KEYS.test(part)) : parts;
  return (
    <div className="twk twk-acts-ride" onPointerDown={(event) => event.stopPropagation()}>
      <div className="twk-bar twk-in">
        {shown.length > 0 ? <PlayKeys text={shown.join(" · ")} /> : null}
        <KitButton keyHint="Esc" data-activity-ride-banner={rideId} onClick={onStop}>{locale === "en" ? "Get off" : "내리기"}</KitButton>
      </div>
    </div>
  );
}
