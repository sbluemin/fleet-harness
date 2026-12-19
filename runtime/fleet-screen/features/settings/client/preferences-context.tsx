import * as React from "react";
import { getConsoleAreaRect } from "@fleet-console/ui/console-area";
import { getOwnerWindow, usePopupDismiss } from "@fleet-console/ui/popup-layer";

import { SegmentedThumb } from "@fleet-console/ui/react";
import type { SettingsSectionDescriptor } from "../shared/types.js";

// 실험 설정의 순수 도우미 — 브라우저 번들은 이 진입점만 공유 shim으로 노출되므로 여기서도 낸다.
export { DEFAULT_EXPERIMENT_AIDE_SELECTION, DEFAULT_EXPERIMENT_SETTINGS, EXPERIMENT_AIDES, EXPERIMENT_EFFORTS, experimentAideSelection, isExperimentEffort, isExperimentModelId, resolveExperimentSettings } from "@fleet-console/protocol/features/settings/shared/experiments";
export type { ShortcutBindings } from "@fleet-console/protocol/features/settings/shared/shortcuts";
export { SHORTCUT_CHORD_PATTERN, SHORTCUT_CHORDS_PER_COMMAND_MAX, isShortcutChord, sanitizeShortcutBindings } from "@fleet-console/protocol/features/settings/shared/shortcuts";

export interface SettingsCardProps {
  readonly title?: React.ReactNode;
  readonly description?: string;
  readonly children: React.ReactNode;
}

export interface SettingsRowProps {
  readonly label: string;
  /** 설명 — 글자, 또는 끝에 「기본값 사용」 같은 글자 단추를 단 노드. */
  readonly hint?: React.ReactNode;
  /** 라벨 오른쪽에 서는 도움말 팁 — `<SettingsHelpTip>` 노드를 그대로 받는다. */
  readonly helpTip?: React.ReactNode;
  /** 제목 바로 뒤의 배지 — 보통 `<ExperimentalBadge>` 노드. */
  readonly badge?: React.ReactNode;
  readonly children: React.ReactNode;
}

export interface SettingsHelpTipProps {
  /**
   * '?' 버튼의 접근성 이름. 호출자가 자기 카탈로그로 "{제목} 도움말" 꼴을 조립해 넘긴다 —
   * SDK는 로케일을 모르므로 여기서 문장을 만들지 않는다.
   */
  readonly ariaLabel: string;
  /**
   * 말풍선이 항상 DOM에 남을 때의 안정 id. 닫힌 동안 hidden이어도 aria-describedby IDREF
   * 계산에는 포함되므로, 기존에 도움말 문단 id를 참조하던 배선이 그대로 이 팁을 가리킬 수 있다.
   */
  readonly id?: string;
  readonly children: React.ReactNode;
}

export interface SettingsToggleProps {
  readonly checked: boolean;
  readonly onChange: (next: boolean) => void;
  /** 스위치 옆에 보이는 글. 행 라벨이 이미 뜻을 말하면 비우고 `ariaLabel`만 준다. */
  readonly label?: string;
  /** 보이지 않는 접근성 이름 — 행 라벨을 되풀이하는 눈에 띄는 글 없이 스위치를 이름 짓는다. */
  readonly ariaLabel?: string;
  /** 지금 쓸 수 없는 영구 상태(로딩 전·미지원). 포커스 순서에서도 빠진다. `busy`보다 우선한다. */
  readonly disabled?: boolean;
  /**
   * 저장·작업이 끝나기를 기다리는 일시 상태. 입력은 막되 native `disabled`는 걸지 않는다 —
   * 걸면 키보드로 막 누른 스위치에서 포커스가 문서로 빠져, 다음 Space가 허공에 떨어진다.
   */
  readonly busy?: boolean;
  readonly testId?: string;
}

export interface SettingsSliderProps {
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  /** 끌리는 동안 매 틱 호출된다 — 미리보기만 하고 저장하지 않는다. */
  readonly onPreview: (next: number) => void;
  /** 손을 뗄 때 한 번 호출된다 — 저장은 여기서만 일어난다. */
  readonly onCommit: (next: number) => void;
  readonly label: string;
  readonly formatValue: (value: number) => string;
  /**
   * @deprecated −/+ 스테퍼는 퇴역했다 — 한 단계는 방향키, 큰 단계는 Shift+방향키·PageUp/Down이
   * 맡는다. 이미 배포된 플러그인이 넘기는 값을 깨뜨리지 않으려고 받기만 하고 쓰지 않는다.
   */
  readonly decreaseLabel?: string;
  /** @deprecated `decreaseLabel`과 같다 — 받기만 하고 쓰지 않는다. */
  readonly increaseLabel?: string;
  readonly disabled?: boolean;
  /**
   * 기본값. 주면 값 뒤에 "기본값" 버튼이 서고, 값이 기본값과 같을 때 비활성이다. 되돌리는 길은
   * 숨은 제스처(더블클릭)가 아니라 보이는 버튼 하나여야 한다 — 손잡이를 잘못 밀어 본 사람이
   * 찾는 것은 설명서가 아니라 버튼이다.
   */
  readonly defaultValue?: number;
  /** 기본값 버튼의 보이는 글. `defaultValue`와 함께 준다. */
  readonly resetLabel?: string;
  /** 기본값 버튼의 접근성 이름 — 비우면 `resetLabel`. */
  readonly resetAriaLabel?: string;
  /**
   * 기본값 버튼이 기본값을 저장하는 대신 부를 동작. 기본값이 문맥(테마 등)에 따라 달라지는
   * 소비처는 수치를 박지 말고 "지정 없음"으로 되돌려야 문맥이 바뀔 때 기본값을 따라간다.
   */
  readonly onReset?: () => void;
}

export function defineSettingsSection(descriptor: SettingsSectionDescriptor): SettingsSectionDescriptor {
  return descriptor;
}

export function ExperimentalBadge({ children }: { readonly children: React.ReactNode }): React.ReactElement {
  return <span className="experimental-badge">{children}</span>;
}

/**
 * 행·카드 제목 옆의 '?' — 설정 설명의 단일 공개 문법.
 *
 * 설명은 매 방문마다 화면을 차지하는 대신 요구가 있는 순간에만 선다: hover(또는 키보드
 * 포커스 후 Enter/Space)는 미리보기를 열고, 클릭·탭은 고정한다. 고정 중에는 본문을 선택할
 * 수 있고, Esc와 바깥 클릭이 닫는다 — Esc는 캡처 단계에서 preventDefault로 소비하므로
 * 설정 페인의 "Esc=페인 닫기"보다 먼저 서고, 페인은 계약대로 물러선다.
 *
 * 말풍선은 닫힌 동안에도 hidden으로 DOM에 남는다. aria-labelledby/aria-describedby의
 * IDREF 계산은 hidden 노드도 포함하므로, 버튼은 언제나 설명을 서술로 갖고, 도움말 문단
 * id를 참조하던 기존 배선은 id를 이 팁에 넘겨 그대로 잇는다.
 *
 * 배치는 열릴 때 한 번 잰다 — 담긴 카드(없으면 뷰포트) 오른쪽 모서리를 넘으면 왼쪽으로
 * 밀고, 뷰포트 바닥을 넘는데 위쪽에 자리가 있으면 위로 뒤집는다(fc-select 팝업의
 * data-placement 문법). 전역 등록부는 두지 않는다 — 다른 팁을 여는 pointerdown이 곧
 * 앞선 팁의 바깥 클릭이라, 한 번에 하나만 열리는 규칙이 조정 없이 성립한다.
 */
const helpHoverGuardDocs = new WeakSet<Document>();
let suppressHelpHover = false;
let lastHelpPointer: { x: number; y: number } | null = null;

function ensureHelpPointerGuard(doc: Document | null | undefined): void {
  if (!doc || helpHoverGuardDocs.has(doc)) return;
  helpHoverGuardDocs.add(doc);
  doc.addEventListener(
    "pointermove",
    (event: PointerEvent) => {
      if (
        lastHelpPointer
        && Math.abs(event.clientX - lastHelpPointer.x) < 2
        && Math.abs(event.clientY - lastHelpPointer.y) < 2
      ) {
        return;
      }
      lastHelpPointer = { x: event.clientX, y: event.clientY };
      suppressHelpHover = false;
    },
    { passive: true },
  );
}

/**
 * Esc 닫힘이나 섹션 재렌더 직후 포인터가 가만히 있는 상태에서 같은 자리의 「?」가
 * mouseenter로 즉시 다시 뜨지 않도록 실제 pointermove(>=2px) 전까지 호버 미리보기를 막는다.
 */
export function suppressSettingsHelpHover(): void {
  suppressHelpHover = true;
}

export function SettingsHelpTip({ ariaLabel, id, children }: SettingsHelpTipProps): React.ReactElement {
  const autoId = React.useId();
  const bubbleId = id ?? autoId;
  const wrapRef = React.useRef<HTMLSpanElement | null>(null);
  const bubbleRef = React.useRef<HTMLDivElement | null>(null);
  const closeTimer = React.useRef<number | null>(null);
  const [open, setOpen] = React.useState(false);
  const [pinned, setPinned] = React.useState(false);
  const [placement, setPlacement] = React.useState<"down" | "up">("down");
  const [shiftX, setShiftX] = React.useState(0);

  const clearCloseTimer = () => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };
  const close = React.useCallback(() => {
    clearCloseTimer();
    suppressHelpHover = true;
    setOpen(false);
    setPinned(false);
  }, []);
  const anchorRefs = React.useMemo(() => [wrapRef] as const, []);

  // 포털 없는 인라인 말풍선: `layerId`를 생략해 감싸고 있는 모달(`SettingsModal` 등)의 자식 층으로 등록해 LIFO 닫기를 보장한다.
  usePopupDismiss({
    open,
    surfaceRef: bubbleRef,
    anchorRefs,
    outsidePolicy: "topmost",
    onDismiss: close,
  });

  React.useLayoutEffect(() => {
    if (!open) {
      setPlacement("down");
      setShiftX(0);
      return;
    }
    const bubble = bubbleRef.current;
    const wrap = wrapRef.current;
    if (!bubble || !wrap) return;
    const area = getConsoleAreaRect(getOwnerWindow(wrap));
    const rect = bubble.getBoundingClientRect();
    const edge = wrap.closest("section")?.getBoundingClientRect().right ?? area.right;
    setShiftX(Math.min(0, Math.round(Math.min(edge, area.right) - 8 - rect.right)));
    if (rect.bottom > area.bottom - 8 && wrap.getBoundingClientRect().top > rect.height + 16) {
      setPlacement("up");
    }
  }, [open]);

  React.useEffect(() => {
    ensureHelpPointerGuard(wrapRef.current?.ownerDocument ?? (typeof document !== "undefined" ? document : null));
    return clearCloseTimer;
  }, []);

  return (
    <span
      ref={wrapRef}
      className="settings-help-tip"
      onMouseEnter={() => {
        if (suppressHelpHover) return;
        clearCloseTimer();
        setOpen(true);
      }}
      onMouseLeave={() => {
        if (pinned) return;
        // 글리프와 말풍선 사이의 8px 틈을 건너는 손을 즉시 닫기가 끊지 않도록 한 박자 늦춘다.
        clearCloseTimer();
        closeTimer.current = window.setTimeout(() => {
          closeTimer.current = null;
          setOpen(false);
        }, 120);
      }}
    >
      <button
        type="button"
        className="settings-help-tip__glyph"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-describedby={bubbleId}
        onClick={() => {
          if (pinned) {
            close();
            return;
          }
          clearCloseTimer();
          suppressHelpHover = false;
          setOpen(true);
          setPinned(true);
        }}
      >
        ?
      </button>
      <div
        ref={bubbleRef}
        className="settings-help-tip__bubble"
        role="tooltip"
        id={bubbleId}
        hidden={!open}
        data-placement={placement}
        style={shiftX === 0 ? undefined : { marginLeft: `${shiftX}px` }}
      >
        {children}
      </div>
    </span>
  );
}

export function SettingsCard({ title, description, children }: SettingsCardProps): React.ReactElement {
  return (
    <section className="fc-settings-card">
      {title ? <h3 className="fc-settings-card__title">{title}</h3> : null}
      {description ? <p className="fc-settings-card__desc">{description}</p> : null}
      <div className="fc-settings-card__body">{children}</div>
    </section>
  );
}

export function SettingsRow({ label, hint, helpTip, badge, children }: SettingsRowProps): React.ReactElement {
  const labelId = React.useId();
  const hintId = React.useId();
  return (
    <div className="fc-settings-row" role="group" aria-labelledby={labelId} aria-describedby={hint ? hintId : undefined}>
      <div className="fc-settings-row__copy">
        {/* id는 라벨 글자만 감싼 span이 진다 — 팁 버튼이 라벨 요소 안에 서면 aria-labelledby
            이름 계산에 버튼의 접근성 이름까지 딸려 들어가 그룹 이름이 "라벨 + 라벨 도움말"이 된다. */}
        <div className="fc-settings-row__label">
          <span id={labelId}>{label}</span>
          {badge}
          {helpTip}
        </div>
        {hint ? <div className="fc-settings-row__hint" id={hintId}>{hint}</div> : null}
      </div>
      <div className="fc-settings-row__control">{children}</div>
    </div>
  );
}

/**
 * 코어 설정 카드의 한 줄 — `global-settings-row` 문법(제목 + 도움말 팁 + 오른쪽 컨트롤).
 */
export interface SettingsItemProps {
  readonly label: string;
  /** 제목 글자를 가리키는 id — `aria-labelledby`가 이 행을 참조하는 자리용. */
  readonly labelId?: string;
  /** 제목 옆의 도움말 — `<SettingsHelpTip>` 노드. */
  readonly helpTip?: React.ReactNode;
  /** 제목 아래 설명 한 줄. */
  readonly hint?: React.ReactNode;
  readonly badge?: React.ReactNode;
  /** 모달 항목 검색 점프 앵커(`data-settings-item`). */
  readonly itemId?: string;
  readonly children: React.ReactNode;
}

export function SettingsItem({ label, labelId, helpTip, hint, badge, itemId, children }: SettingsItemProps): React.ReactElement {
  return (
    <div className="global-settings-row" data-settings-item={itemId}>
      <div className="global-settings-row-text">
        <p className="global-settings-resp-title">
          {labelId ? <span id={labelId}>{label}</span> : label}
          {badge}
          {helpTip}
        </p>
        {hint ? <p className="global-settings-help">{hint}</p> : null}
      </div>
      {children}
    </div>
  );
}

/**
 * 코어 설정 카드(제목 + 행들).
 */
export interface SettingsGroupProps {
  readonly ariaLabel: string;
  readonly title?: React.ReactNode;
  readonly titleHelp?: React.ReactNode;
  /** 모달 항목 검색 점프 앵커(`data-settings-item`). */
  readonly itemId?: string;
  readonly children: React.ReactNode;
}

export function SettingsGroup({ ariaLabel, title, titleHelp, itemId, children }: SettingsGroupProps): React.ReactElement {
  return (
    <section className="global-settings-card" aria-label={ariaLabel} data-settings-item={itemId}>
      {title ? <h3 className="global-settings-card-title">{title}{titleHelp}</h3> : null}
      {children}
    </section>
  );
}

export interface SettingsSegmentOption<T extends string | number | boolean> {
  readonly value: T;
  readonly label: string;
  /** 이 옵션만 고를 수 없다(예: 로그인이 필요한 옵션). */
  readonly disabled?: boolean;
}

export interface SettingsSegmentsProps<T extends string | number | boolean> {
  readonly value: T;
  readonly options: readonly SettingsSegmentOption<T>[];
  readonly onChange: (next: T) => void;
  readonly ariaLabel?: string;
  readonly ariaLabelledBy?: string;
  readonly title?: string;
  readonly disabled?: boolean;
}

/**
 * 배타 선택(세그먼트).
 */
export function SettingsSegments<T extends string | number | boolean>({ value, options, onChange, ariaLabel, ariaLabelledBy, title, disabled = false }: SettingsSegmentsProps<T>): React.ReactElement {
  return (
    <div className="segmented" role="group" {...(ariaLabel ? { "aria-label": ariaLabel } : {})} {...(ariaLabelledBy ? { "aria-labelledby": ariaLabelledBy } : {})} {...(title ? { title } : {})}>
      <SegmentedThumb />
      {options.map((option) => {
        const isActive = option.value === value;
        return (
          <button
            key={String(option.value)}
            type="button"
            aria-pressed={isActive}
            className={`segmented-option ${isActive ? "is-active" : ""}`}
            disabled={disabled || option.disabled}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * 켬/끔은 콘솔 전체에서 이 한 모양으로만 말한다. 이전에는 플러그인 SDK가 자기 iOS형 스위치를
 * aurora로 칠하고, 코어의 리퀴드 글래스는 맨 체크박스를 쓰고, 원격 접속은 또 다른 스위치를 써서
 * 같은 뜻이 한 화면에서 세 모양으로 갈렸다. 켜짐은 선택이자 위치이므로 brass가 칠하고,
 * 신호 토큰(aurora/warn/coral)은 상태를 말하는 자리에만 남는다.
 */
export function SettingsToggle({ checked, onChange, label, ariaLabel, disabled = false, busy = false, testId }: SettingsToggleProps): React.ReactElement {
  const id = React.useId();
  const blocked = busy && !disabled;
  return (
    <label className="fc-settings-toggle" htmlFor={id}>
      <input
        id={id}
        className="fc-settings-toggle__input"
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-disabled={blocked || undefined}
        aria-label={ariaLabel ?? (label ? undefined : "Toggle setting")}
        data-testid={testId}
        // 라벨 클릭·Space도 입력의 click으로 들어온다. 여기서 막으면 체크가 바뀌지 않고 change도 서지 않는다.
        onClick={blocked ? (event) => event.preventDefault() : undefined}
        onChange={(event) => { if (!blocked) onChange(event.currentTarget.checked); }}
      />
      <span className="settings-switch fc-settings-toggle__control" aria-hidden="true">
        <span className="settings-switch-knob" />
      </span>
      {label ? <span className="fc-settings-toggle__label">{label}</span> : null}
    </label>
  );
}

export function SettingsSlider({
  value,
  min,
  max,
  step,
  onPreview,
  onCommit,
  label,
  formatValue,
  disabled = false,
  defaultValue,
  resetLabel,
  resetAriaLabel,
  onReset,
}: SettingsSliderProps): React.ReactElement {
  const clamp = (next: number): number => Math.max(min, Math.min(max, next));
  const read = (event: React.SyntheticEvent<HTMLInputElement>): number =>
    clamp(Number(event.currentTarget.value));
  const ratio = max > min ? (value - min) / (max - min) : 0;
  // 큰 단계는 범위의 약 10%를 step 격자로 올림한 값이다 — 내림하면 좁은 범위에서 한 단계와 같아지고, 격자를 벗어난 값은 range가 다시 반올림해
  // 손잡이가 누른 것과 다른 자리로 튄다.
  const bigStep = Math.max(step, Math.ceil((max - min) / 10 / step) * step);
  const snap = (next: number): number => clamp(min + Math.round((next - min) / step) * step);

  // 한 번의 조작이 pointerup·keyup·blur를 잇달아 낸다. 소비처마다 중복을 걸러 내게 두면
  // 저마다 다르게 걸러 내므로, 같은 값을 두 번 저장하지 않는 책임은 이 컨트롤이 진다.
  const lastCommittedRef = React.useRef(value);
  const dirtyRef = React.useRef(false);
  // 조작 중이 아닐 때 값이 밖에서 바뀌면(테마 전환으로 기본값이 바뀌는 경우 등) 그 값을 이미
  // 저장된 기준으로 삼는다 — 안 그러면 손대지 않은 컨트롤의 blur가 바뀐 값을 저장값으로 굳힌다.
  React.useEffect(() => {
    if (!dirtyRef.current) lastCommittedRef.current = value;
  }, [value]);
  const commit = (next: number, deliberate = false): void => {
    if (!deliberate && !dirtyRef.current && next === lastCommittedRef.current) return;
    lastCommittedRef.current = next;
    dirtyRef.current = false;
    onCommit(next);
  };

  return (
    <div className="fc-settings-slider">
      <input
        className="fleet-slider fc-settings-slider__range"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-label={label}
        aria-valuetext={formatValue(value)}
        // 채움 끝은 손잡이 중심을 따른다 — 공유 손잡이 상자(28px)의 중심은 양끝에서 14px 안쪽을 오가므로
        // 0–100% 그대로 실으면 끝값에서 채움이 손잡이 밖으로 비어져 나온다.
        style={{ "--slider-fill": `calc(14px + (100% - 28px) * ${ratio})` } as React.CSSProperties}
        onChange={(event) => {
          dirtyRef.current = true;
          onPreview(read(event));
        }}
        onKeyDown={(event) => {
          const direction = event.key === "PageUp" || (event.shiftKey && (event.key === "ArrowRight" || event.key === "ArrowUp"))
            ? 1
            : event.key === "PageDown" || (event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowDown"))
              ? -1
              : 0;
          if (direction === 0) return;
          event.preventDefault();
          const next = snap(value + direction * bigStep);
          if (next === value) return;
          dirtyRef.current = true;
          onPreview(next);
        }}
        onPointerUp={(event) => commit(read(event))}
        // 값을 움직이는 키에서만 저장한다 — Tab·Shift·Escape의 keyup까지 받으면 값이 그대로인
        // 채로 설정을 다시 쓴다.
        onKeyUp={(event) => {
          if (VALUE_KEYS.has(event.key)) commit(read(event));
        }}
        onBlur={(event) => commit(read(event))}
      />
      {/* 값은 range 가 aria-valuetext 로 이미 읽어 준다. output 은 role=status(라이브 영역)라
          그대로 두면 한 번 움직일 때마다 같은 값을 두 번 말한다 — 눈으로만 읽는 표시로 남긴다. */}
      <output className="fc-settings-slider__value" aria-hidden="true">{formatValue(value)}</output>
      {defaultValue !== undefined && resetLabel !== undefined ? (
        <button
          type="button"
          className="fc-settings-reset"
          disabled={disabled || value === defaultValue}
          aria-label={resetAriaLabel ?? resetLabel}
          title={resetAriaLabel}
          onClick={() => {
            if (onReset === undefined) {
              commit(clamp(defaultValue), true);
              return;
            }
            lastCommittedRef.current = clamp(defaultValue);
            dirtyRef.current = false;
            onReset();
          }}
        >
          {resetLabel}
        </button>
      ) : null}
    </div>
  );
}

const VALUE_KEYS = new Set([
  "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowUp",
  "End", "Home", "PageDown", "PageUp",
]);
