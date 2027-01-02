import { createContext, useCallback, useContext, useRef, type ButtonHTMLAttributes, type CSSProperties, type HTMLAttributes, type InputHTMLAttributes, type KeyboardEvent, type ReactNode, type Ref } from "react";

import { WorldIcon, type WorldIconName } from "../world-icons.js";
import { useWorldPanelDismiss } from "../world-panel-controls.js";
import "./world-kit.css";

/**
 * 더 월드 HUD 한 벌의 부품. 화면은 이 부품과 `world-kit.css`의 클래스로만 짓는다.
 * 뿌리에는 `twk`를 붙인다. 콘솔과 함께 쓰는 대화 부품은 `twk` 밖에 둔다.
 */

const cx = (...parts: readonly (string | false | null | undefined)[]): string => parts.filter(Boolean).join(" ");

export interface KitButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly icon?: WorldIconName | undefined;
  readonly iconSize?: number | undefined;
  /** `pri`는 화면마다 하나, 「지금 누를 것」이다. */
  readonly tone?: "plain" | "soft" | "pri" | "bad" | undefined;
  readonly size?: "sm" | "md" | "lg" | undefined;
  readonly on?: boolean | undefined;
  readonly keyHint?: string | undefined;
  /** 그림만 있는 버튼의 이름. 툴팁과 접근성 이름이 된다. */
  readonly label?: string | undefined;
  readonly ref?: Ref<HTMLButtonElement> | undefined;
}

export function KitButton({ icon, iconSize, tone = "plain", size = "md", on, keyHint, label, className, children, type = "button", ...rest }: KitButtonProps) {
  const bare = children === undefined || children === null;
  return (
    <button
      type={type}
      title={label}
      aria-label={bare ? label : undefined}
      {...rest}
      className={cx("twk-btn", tone !== "plain" && `is-${tone}`, size !== "md" && `is-${size}`, bare && "is-icon", on && "is-on", className)}
    >
      {icon ? <WorldIcon name={icon} size={iconSize ?? (size === "sm" ? 14 : 16)} /> : null}
      {children}
      {keyHint ? <kbd className="twk-key">{keyHint}</kbd> : null}
    </button>
  );
}

export interface KitSegOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly count?: number | string | undefined;
}

/** 나란한 보기 하나 고르기. 왼쪽·오른쪽 화살표로도 옮긴다. */
export function KitSeg<T extends string>({ value, options, onChange, label, className, testId }: {
  readonly value: T;
  readonly options: readonly KitSegOption<T>[];
  readonly onChange: (value: T) => void;
  readonly label: string;
  readonly className?: string | undefined;
  readonly testId?: ((value: T) => string) | undefined;
}) {
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const index = options.findIndex((option) => option.value === value);
    const next = options[(index + step + options.length) % options.length];
    if (!next) return;
    onChange(next.value);
    event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]")[options.indexOf(next)]?.focus();
  };
  return (
    <div className={cx("twk-seg", className)} role="tablist" aria-label={label} onKeyDown={move}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          aria-selected={option.value === value}
          tabIndex={option.value === value ? 0 : -1}
          data-testid={testId?.(option.value)}
          className={cx("twk-btn", option.value === value && "is-on")}
          onClick={() => onChange(option.value)}
        >
          {option.label}
          {option.count !== undefined ? <small>{option.count}</small> : null}
        </button>
      ))}
    </div>
  );
}

export interface KitFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "value"> {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly label: string;
  readonly icon?: WorldIconName | null | undefined;
  readonly ref?: Ref<HTMLInputElement> | undefined;
}

export function KitField({ value, onChange, label, icon = "search", className, placeholder, ref, ...rest }: KitFieldProps) {
  return (
    <label className={cx("twk-field", className)}>
      {icon ? <WorldIcon name={icon} size={16} /> : null}
      <input ref={ref} type="text" autoComplete="off" {...rest} value={value} placeholder={placeholder ?? label} aria-label={label} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

export function KitSwitch({ on, onChange, label, children, className, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onChange"> & {
  readonly on: boolean;
  readonly onChange: (on: boolean) => void;
  /** 옆에 글이 없을 때의 접근성 이름. */
  readonly label?: string | undefined;
}) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={children ? undefined : label} {...rest} className={className} onClick={() => onChange(!on)}>
      {children}
      <i className="twk-switch" aria-hidden="true" />
    </button>
  );
}

export type KitStatusKind = "work" | "ask" | "done" | "err" | "idle";

export function KitStatus({ kind, children }: { readonly kind: KitStatusKind; readonly children: ReactNode }) {
  return <span className={cx("twk-status", kind !== "idle" && `is-${kind}`)}>{children}</span>;
}

export function KitCount({ children, label }: { readonly children: ReactNode; readonly label?: string | undefined }) {
  return <span className="twk-count" aria-label={label}>{children}</span>;
}

export function KitProgress({ done, total, label, className }: { readonly done: number; readonly total: number; readonly label?: string | undefined; readonly className?: string | undefined }) {
  return (
    <span className={cx("twk-prog", className)} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
      <i style={{ width: `${total > 0 ? Math.min(100, (done / total) * 100) : 0}%` }} />
    </span>
  );
}

/** 일곱 개까지의 작은 수를 점으로 보인다. */
export function KitPips({ done, total }: { readonly done: number; readonly total: number }) {
  return (
    <span className="twk-pips" role="img" aria-label={`${done}/${total}`}>
      {Array.from({ length: total }, (_, index) => <i key={index} className={index < done ? "is-full" : undefined} />)}
    </span>
  );
}

export interface KitWindowSection<T extends string> {
  readonly id: T;
  readonly icon: WorldIconName;
  readonly label: string;
  /** 장소마다 제 색을 남긴다(oklch 색상 각). */
  readonly hue: number;
  readonly count?: number | string | undefined;
  /** 지금 정할 것이 있으면 수 대신 노란 알림으로 선다. */
  readonly attention?: number | undefined;
  readonly dot?: boolean | undefined;
}

const WindowPage = createContext<{ readonly section: KitWindowSection<string>; readonly onClose: () => void; readonly closeLabel: string } | null>(null);

/**
 * 큰 창의 틀: 왼쪽 목차와 오른쪽 화면. 함대 창과 항해 수첩이 함께 쓴다.
 * 화면은 저마다 `KitPage`로 제목 줄과 본문을 그린다.
 */
export function KitWindow<T extends string>({ title, sections, current, onSelect, onClose, closeLabel, children, escape, className, testId }: {
  readonly title: string;
  readonly sections: readonly KitWindowSection<T>[];
  readonly current: T;
  readonly onSelect: (id: T) => void;
  readonly onClose: () => void;
  readonly closeLabel: string;
  readonly children: ReactNode;
  readonly escape?: "close" | "blur-controls" | "blur-editable" | undefined;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
}) {
  const section = sections.find((item) => item.id === current) ?? sections[0]!;
  return (
    <KitDialog label={section.label} onClose={onClose} escape={escape} className={cx("twk-window", className)} testId={testId}>
      <nav className="twk-nav" aria-label={title}>
        <h3>{title}</h3>
        {sections.map((item) => (
          <button
            key={item.id}
            type="button"
            className={cx("twk-row", item.id === section.id && "is-at")}
            style={{ "--twk-h": item.hue } as CSSProperties}
            title={item.label}
            aria-current={item.id === section.id ? "page" : undefined}
            onClick={() => onSelect(item.id)}
          >
            <WorldIcon name={item.icon} size={18} />
            <span>{item.label}</span>
            {item.attention ? <KitCount>{item.attention}</KitCount> : item.dot ? <i className="twk-dot" /> : item.count !== undefined ? <em>{item.count}</em> : null}
          </button>
        ))}
      </nav>
      <WindowPage.Provider value={{ section, onClose, closeLabel }}>{children}</WindowPage.Provider>
    </KitDialog>
  );
}

/** 큰 창의 화면 하나: 제목 줄(그림·이름·도구·닫기)과 본문. `KitWindow` 안에서만 쓴다. */
export function KitPage({ tools, children }: { readonly tools?: ReactNode; readonly children: ReactNode }) {
  const page = useContext(WindowPage);
  if (!page) return null;
  const { section, onClose, closeLabel } = page;
  return (
    <div className="twk-page">
      <header className="twk-title" style={{ "--twk-h": section.hue } as CSSProperties}>
        <span className="twk-badge" aria-hidden="true"><WorldIcon name={section.icon} size={20} /></span>
        <h2>{section.label}</h2>
        {tools ?? <span className="twk-sp" />}
        <KitButton icon="close" label={closeLabel} onClick={onClose} />
      </header>
      {children}
    </div>
  );
}

/** 가운데 뜨는 창 하나와 그 뒤의 옅은 막. 바깥을 누르거나 Esc로 닫는다. */
export function KitDialog({ label, onClose, escape = "close", className, children, testId, ...rest }: Omit<HTMLAttributes<HTMLElement>, "onClose"> & {
  readonly label: string;
  readonly onClose: () => void;
  readonly escape?: "close" | "blur-controls" | "blur-editable" | undefined;
  readonly testId?: string | undefined;
}) {
  const backdropRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  useWorldPanelDismiss(true, panelRef, backdropRef, onClose, escape);
  const hold = useCallback((event: { stopPropagation(): void }) => event.stopPropagation(), []);
  return (
    <div ref={backdropRef} className="the-world-panel-backdrop twk twk-veil" role="presentation" onPointerDown={hold}>
      <section ref={panelRef} role="dialog" aria-modal="true" aria-label={label} data-testid={testId} {...rest} className={cx("twk-win is-reading", className)} onPointerDown={hold} onWheel={hold}>
        {children}
      </section>
    </div>
  );
}
