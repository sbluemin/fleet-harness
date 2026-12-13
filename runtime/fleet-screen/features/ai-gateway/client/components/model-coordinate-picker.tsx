import * as React from "react";

import type { ObjectiveLaunchVariantRow } from "@fleet-console/protocol/features/objectives/shared/records/types";
import { findRosterRow, type ModelRoster, type ModelRosterRow } from "@fleet-console/protocol/features/ai-gateway/shared/models";
import { getConsoleAreaRect, getFixedOrigin } from "@fleet-console/ui/console-area";
import {
  PopupPortal,
  getOwnerDocument,
  getOwnerWindow,
  usePopupDismiss,
  usePopupLayerId,
} from "@fleet-console/ui/popup-layer";
import { getT as getCommodoreT } from "../../../commodore/client/i18n/index.js";
import type { RoleGuide } from "../../../commodore/client/commodore-intelligence.js";
import { useMobileSettingsHost, MobileSettingsRowLabelContext, type MobileCoordinateChoiceProps } from "../../../settings/client/mobile-host.js";
import { launchProviderGlyph, type LaunchProviderGlyphId } from "./launch-provider-glyphs.js";
import {
  ModelCoordinateList,
  modelCoordinateDisplay,
  prettyModelId,
  rosterCoordinateWords,
  rosterProviderOf,
  useCoordinateLocale,
  type ModelCoordinateDisplay,
  type ModelCoordinateExtra,
  type ModelCoordinateListLabels,
  type ModelCoordinateReset,
  type ModelCoordinateSpeedValue,
  type ModelCoordinateValue,
} from "./model-coordinate-list.js";

/**
 * 모델·강도·속도 좌표 하나를 고르는 Console의 단일 선택기.
 *
 * 원천은 모델 로스터(`ctx.models.read(target)`) 하나다. 데스크톱에서는 사령관/지휘관 모델 선택기와 동일한
 * `ModelCoordinateList` + `.commodore-settings-popover` 팝오버를 공유해 공급자 묶음·인라인 강도/속도 트랙·지능 안내를
 * 한 문법으로 펼친다. 모바일에서는 호스트의 좌표 시트(`MobileCoordinateChoice`)를 띄운다.
 */

export {
  modelCoordinateDisplay,
  prettyModelId,
  rosterCoordinateWords,
  rosterProviderOf,
  type ModelCoordinateDisplay,
  type ModelCoordinateExtra as ModelCoordinatePickerExtra,
  type ModelCoordinateSpeedValue,
  type ModelCoordinateValue,
};

/** 속도 지원 모델의 일반·Fast·Ultrafast. 데스크톱은 인라인 속도 트랙을 열고, 모바일은 상위 등급 행을 펼친다. */
export interface ModelCoordinateSpeed {
  /** Fast 행에 붙는 낱말(「Fast」). */
  readonly fastLabel: string;
  /** Ultrafast 행에 붙는 낱말(「Ultrafast」). 없으면 Ultrafast 행을 펼치지 않는다. */
  readonly ultrafastLabel?: string;
}

export interface ModelCoordinatePickerLabels extends ModelCoordinateListLabels {
  /** 메뉴·트리거의 접근 이름. */
  readonly menu: string;
  /** 잠긴 트리거의 툴팁 둘째 줄. */
  readonly locked?: string;
}

export interface ModelCoordinatePopoverHeader {
  /** 머리 왼쪽 제목 앞 역할 표식(선택). */
  readonly icon?: React.ReactNode;
  /** 머리 제목. 생략하면 `labels.menu`를 쓴다. */
  readonly title?: string;
  /** 제목 옆 적용 범위 안내(예: 「이 목표의 지휘관에만 적용」). */
  readonly scope?: React.ReactNode;
}

export interface ModelCoordinatePickerProps {
  /** 로스터. `null`은 아직 읽는 중이다. */
  readonly roster: ModelRoster | null;
  readonly value: ModelCoordinateValue;
  readonly onChange: (next: { readonly model?: string; readonly effort?: string; readonly speed?: ModelCoordinateSpeedValue }) => void;
  /**
   * 켜면 속도 지원 모델(`fastSupported`·`ultrafastSupported` 행)에서 속도 선택을 허용한다.
   * 데스크톱은 활성 행의 인라인 속도 트랙을 열고, 모바일은 상위 등급 행을 펼쳐 `{ model, speed }`로 되돌린다.
   */
  readonly speed?: ModelCoordinateSpeed;
  /** 값이 비었을 때 서는 좌표 — 표시에만 쓰고 저장하지 않는다. */
  readonly fallback?: ModelCoordinateValue;
  /** `track`: 활성 행 안에서 강도 트랙을 펼친다. `none`: 모델만 고르고 곧 닫힌다. */
  readonly effort?: "track" | "none";
  /** 「자동」(강도 비움) 슬롯을 강도 트랙 맨 앞에 세운다. */
  readonly autoEffort?: boolean;
  /** 지능 점수 안내의 역할과 기준. null이면 추천 기준선 없이 그린다. */
  readonly guide?: RoleGuide | null;
  readonly locked?: boolean;
  readonly disabled?: boolean;
  /**
   * 지금 값과 같은 좌표를 다시 확정해도 `onChange`로 알린다 — 같은 값의 재확정 자체가 결정인 호출부(예: 누가 고른 값인지를
   * 기록하는 칸)만 켠다. 기본은 같은 값을 버린다.
   */
  readonly reconfirm?: boolean;
  readonly labels: ModelCoordinatePickerLabels;
  /** 팝오버 머리(제목·범위·표식). */
  readonly popover?: ModelCoordinatePopoverHeader;
  readonly trigger?: {
    /** `inline`: 글자 한 줄. `field`: 설정 행의 선택 상자. `glyph`: `node` 하나. */
    readonly variant?: "inline" | "field" | "glyph";
    readonly node?: React.ReactNode;
    /** 모델 좌표가 아닌 표시 낱말(예: 「라우팅」). */
    readonly text?: React.ReactNode;
    readonly title?: string;
    /** 트리거 앞에 덧붙는 표시(예: 시작 뷰). */
    readonly prefix?: React.ReactNode;
    readonly className?: string;
  };
  /** 팝오버 머리 아래 상태·전환 시점 안내 줄. */
  readonly head?: React.ReactNode;
  /** 모델 행 위의 선택 방식(예: 「라우팅」). 하나라도 active면 모델 행은 선택으로 서지 않는다. */
  readonly extras?: readonly ModelCoordinateExtra[];
  readonly extrasCaption?: string;
  /** 팝오버 맨 아래 슬롯. */
  readonly footer?: React.ReactNode;
  /** 「기본값 사용」 — 값이 바뀐 상태일 때만 넘긴다. 고르면 팝오버가 닫힌다. */
  readonly reset?: ModelCoordinateReset;
  /** 팝오버 최대 폭(px). 기본 520px. */
  readonly menuWidth?: number;
  readonly menuClassName?: string;
  /** 폰 좌표 시트의 모델 행 아래 설명 한 줄(예: 「사령관 추천 · MED부터」). 데스크톱 팝오버는 `guide`를 쓴다. */
  readonly rowNote?: (row: ModelRosterRow) => string | null;
}

export type { MobileCoordinateChoiceProps as ModelCoordinateMobileProps } from "../../../settings/client/mobile-host.js";

const POPOVER_MAX_WIDTH = 520;
const POPOVER_GAP = 6;
const VIEWPORT_MARGIN = 8;

interface CoordinatePopoverPlacement {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly maxHeight: number;
}

function placeCoordinatePopover(
  trigger: HTMLElement,
  panel: HTMLElement | null,
  maxWidth: number,
): CoordinatePopoverPlacement {
  const area = getConsoleAreaRect(getOwnerWindow(trigger));
  const origin = getFixedOrigin(panel ?? trigger);
  const rect = trigger.getBoundingClientRect();
  const width = Math.max(0, Math.min(maxWidth, area.width - VIEWPORT_MARGIN * 2));
  // 우측 정렬된 트리거(목표 상세 구성원·설정 행)는 오른쪽 끝을 맞춰 열고, 화면 좌우 여백 안으로 반드시 가둔다.
  const preferredLeft = rect.right - width >= area.left + VIEWPORT_MARGIN
    ? rect.right - width
    : rect.left;
  const clampedLeft = Math.max(
    area.left + VIEWPORT_MARGIN,
    Math.min(preferredLeft, area.right - width - VIEWPORT_MARGIN),
  );
  const spaceBelow = area.bottom - VIEWPORT_MARGIN - (rect.bottom + POPOVER_GAP);
  const spaceAbove = (rect.top - POPOVER_GAP) - (area.top + VIEWPORT_MARGIN);
  const openBelow = spaceBelow >= 300 || spaceBelow >= spaceAbove;
  const maxHeight = Math.max(140, openBelow ? spaceBelow : spaceAbove);
  const naturalHeight = panel ? Math.min(panel.scrollHeight, maxHeight) : Math.min(440, maxHeight);
  const viewportTop = openBelow
    ? rect.bottom + POPOVER_GAP
    : Math.max(area.top + VIEWPORT_MARGIN, rect.top - POPOVER_GAP - naturalHeight);
  return {
    left: clampedLeft - origin.x,
    top: viewportTop - origin.y,
    width,
    maxHeight,
  };
}

function focusableIn(panel: HTMLElement | null): HTMLElement[] {
  if (!panel) return [];
  const selector = "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";
  return Array.from(panel.querySelectorAll<HTMLElement>(selector)).filter((node) => node.getClientRects().length > 0);
}

function ProviderMark({ provider, className }: { readonly provider: LaunchProviderGlyphId | null; readonly className: string }) {
  if (!provider) return null;
  return <span className={`objective-launch-provider-glyph ${className} is-${provider}`} aria-hidden="true">{launchProviderGlyph(provider)}</span>;
}

export function ModelCoordinatePicker(props: ModelCoordinatePickerProps): React.ReactElement | null {
  const mobileHost = useMobileSettingsHost();
  if (mobileHost?.CoordinateChoice && !props.trigger?.node) {
    return <MobileCoordinateTriggerWithSpeed {...props} Sheet={mobileHost.CoordinateChoice} />;
  }
  return <DesktopCoordinatePicker {...props} />;
}

/** 모바일 시트에서만 쓰는 상위 속도 행의 모델 표기 — 저장·실행 id가 아니다. 모델 id에는 `#`이 없다. */
const FAST_ROW_SUFFIX = "#fast";
const ULTRAFAST_ROW_SUFFIX = "#ultrafast";

function withSpeedRows(roster: ModelRoster | null, speed: ModelCoordinateSpeed): ModelRoster | null {
  if (!roster) return roster;
  return roster.map((group) => ({
    ...group,
    rows: group.rows.flatMap((row): ObjectiveLaunchVariantRow[] => {
      if (row.fastSupported !== true && (row.ultrafastSupported !== true || speed.ultrafastLabel === undefined)) return [row];
      const { fastSupported: _fast, ultrafastSupported: _ultrafast, ...rest } = row;
      const model = row.launch.model ?? row.id;
      const rows: ObjectiveLaunchVariantRow[] = [row];
      if (row.fastSupported === true) {
        rows.push({
          ...rest,
          id: `${row.id}${FAST_ROW_SUFFIX}`,
          label: `${row.label} · ${speed.fastLabel}`,
          launch: { ...row.launch, model: `${model}${FAST_ROW_SUFFIX}` },
          ...(row.chips ? { chips: row.chips.map((chip) => ({ ...chip, launch: { ...chip.launch, ...(chip.launch.model ? { model: `${chip.launch.model}${FAST_ROW_SUFFIX}` } : {}) } })) } : {}),
        });
      }
      if (row.ultrafastSupported === true && speed.ultrafastLabel !== undefined) {
        rows.push({
          ...rest,
          id: `${row.id}${ULTRAFAST_ROW_SUFFIX}`,
          label: `${row.label} · ${speed.ultrafastLabel}`,
          launch: { ...row.launch, model: `${model}${ULTRAFAST_ROW_SUFFIX}` },
          ...(row.chips ? { chips: row.chips.map((chip) => ({ ...chip, launch: { ...chip.launch, ...(chip.launch.model ? { model: `${chip.launch.model}${ULTRAFAST_ROW_SUFFIX}` } : {}) } })) } : {}),
        });
      }
      return rows;
    }),
  }));
}

function useSpeedRows(props: ModelCoordinatePickerProps): ModelCoordinatePickerProps {
  const { roster, speed, value, onChange } = props;
  const fastLabel = speed?.fastLabel;
  const ultraLabel = speed?.ultrafastLabel;
  const rows = React.useMemo(
    () => (fastLabel === undefined ? roster : withSpeedRows(roster, { fastLabel, ...(ultraLabel !== undefined ? { ultrafastLabel: ultraLabel } : {}) })),
    [roster, fastLabel, ultraLabel],
  );
  if (fastLabel === undefined) return props;
  const fastCapable = (model: string | undefined) => !!model && findRosterRow(roster, model)?.fastSupported === true;
  const ultraCapable = (model: string | undefined) => ultraLabel !== undefined && !!model && findRosterRow(roster, model)?.ultrafastSupported === true;
  const { speed: stored, ...plain } = value;
  const rowModel = plain.model === undefined
    ? undefined
    : stored === "ultrafast" && ultraCapable(plain.model)
      ? `${plain.model}${ULTRAFAST_ROW_SUFFIX}`
      : stored === "fast" && fastCapable(plain.model)
        ? `${plain.model}${FAST_ROW_SUFFIX}`
        : plain.model;
  return {
    ...props,
    roster: rows,
    value: rowModel === undefined ? plain : { ...plain, model: rowModel },
    onChange: (next) => {
      if (next.model?.endsWith(ULTRAFAST_ROW_SUFFIX)) {
        onChange({ ...next, model: next.model.slice(0, -ULTRAFAST_ROW_SUFFIX.length), speed: "ultrafast" });
        return;
      }
      if (next.model?.endsWith(FAST_ROW_SUFFIX)) {
        onChange({ ...next, model: next.model.slice(0, -FAST_ROW_SUFFIX.length), speed: "fast" });
        return;
      }
      onChange(fastCapable(next.model) || ultraCapable(next.model) ? { ...next, speed: "standard" } : next);
    },
  };
}

function useDisplay(props: ModelCoordinatePickerProps): ModelCoordinateDisplay {
  return modelCoordinateDisplay(props.roster, props.value, props.fallback, props.labels);
}

function TriggerText({ display, prefix }: { readonly display: ModelCoordinateDisplay; readonly prefix?: React.ReactNode }) {
  return (
    <>
      {prefix}
      {display.struck && display.removedProvider ? <span className="fc-coord-provider-name">{display.removedProvider}</span> : <ProviderMark provider={display.provider} className="fc-coord-trigger-provider" />}
      <span className={`fc-coord-trigger-model${display.struck ? " is-off" : ""}${display.struck && display.removedProvider ? " is-removed" : ""}`}>{display.words.model}</span>
      {display.words.effort ? <><span className="fc-coord-trigger-dot" aria-hidden="true">·</span><span className="fc-coord-trigger-effort">{display.words.effort}</span></> : null}
      {display.badge ? <span className={`fc-coord-trigger-badge${display.struck ? " is-off" : ""}`}>{display.badge}</span> : null}
    </>
  );
}

function DesktopCoordinatePicker(props: ModelCoordinatePickerProps): React.ReactElement | null {
  const {
    roster,
    value,
    fallback,
    onChange,
    speed,
    effort: effortMode = "track",
    autoEffort = false,
    guide = null,
    reconfirm = false,
    labels,
    popover,
    trigger,
    head,
    extras,
    extrasCaption,
    footer,
    reset,
    locked = false,
    disabled = false,
    menuWidth,
    menuClassName,
  } = props;
  const ct = getCommodoreT(useCoordinateLocale());
  const display = useDisplay(props);
  const [open, setOpen] = React.useState(false);
  const [placement, setPlacement] = React.useState<CoordinatePopoverPlacement | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const panelRef = React.useRef<HTMLDivElement | null>(null);
  const focusIntent = React.useRef<"first" | "last" | null>(null);
  const layerId = usePopupLayerId();
  const panelId = React.useId();
  const titleId = React.useId();
  const maxWidth = menuWidth ?? POPOVER_MAX_WIDTH;

  const close = React.useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) {
      const target = triggerRef.current;
      if (target) {
        getOwnerWindow(target)?.focus?.();
        target.focus({ preventScroll: true });
      }
    }
  }, []);

  React.useEffect(() => {
    if (locked || disabled) setOpen(false);
  }, [locked, disabled]);

  // 열려 있는 동안 창 크기·패널 폭·스크롤·행 펼침에 맞춰 팝오버를 화면 안으로 유지한다.
  React.useLayoutEffect(() => {
    if (!open) { setPlacement(null); return; }
    const triggerEl = triggerRef.current;
    if (!triggerEl) return;
    setPlacement(placeCoordinatePopover(triggerEl, panelRef.current, maxWidth));
    let frame = 0;
    let last = "";
    const track = () => {
      const currentTrigger = triggerRef.current;
      if (currentTrigger?.isConnected) {
        const next = placeCoordinatePopover(currentTrigger, panelRef.current, maxWidth);
        const key = `${Math.round(next.left)},${Math.round(next.top)},${Math.round(next.width)},${Math.round(next.maxHeight)}`;
        if (key !== last) {
          last = key;
          setPlacement(next);
        }
      }
      frame = window.requestAnimationFrame(track);
    };
    frame = window.requestAnimationFrame(track);
    return () => window.cancelAnimationFrame(frame);
  }, [open, maxWidth]);

  const placed = placement !== null;
  // 배치가 적용되어 보이기 시작한 직후 선택 행을 시야 안으로 가져오고, 키보드 열기 의도가 있으면 초점을 옮긴다.
  React.useLayoutEffect(() => {
    if (!open || !placed || !panelRef.current) return;
    const activeRow = panelRef.current.querySelector<HTMLElement>('.commodore-composer-row-line.is-active, .commodore-composer-row.is-extra.is-active');
    activeRow?.scrollIntoView?.({ block: "nearest" });
    if (!focusIntent.current) return;
    const radios = Array.from(panelRef.current.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)'));
    const target = focusIntent.current === "last" ? radios.at(-1) : (radios.find((el) => el.getAttribute("aria-checked") === "true") ?? radios[0]);
    focusIntent.current = null;
    target?.focus({ preventScroll: true });
  }, [open, placed]);

  const anchorRefs = React.useMemo(() => [triggerRef] as const, []);
  usePopupDismiss({
    open,
    layerId,
    surfaceRef: panelRef,
    anchorRefs,
    dismissOnOutsidePointer: true,
    dismissOnEscape: true,
    outsidePolicy: "topmost",
    onDismiss: (reason) => close(reason === "escape"),
  });

  const onPanelKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") return;
    const items = focusableIn(panelRef.current);
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const active = getOwnerDocument(panelRef.current)?.activeElement ?? document.activeElement;
    if (event.shiftKey) {
      if (active === first) { event.preventDefault(); last.focus({ preventScroll: true }); }
      return;
    }
    if (active === last) { event.preventDefault(); first.focus({ preventScroll: true }); }
  };

  const variant = trigger?.variant ?? (trigger?.node ? "glyph" : "inline");
  const title = trigger?.title ?? (trigger?.text ? undefined : display.title);
  const text = trigger?.text ?? <TriggerText display={display} prefix={trigger?.prefix} />;
  const triggerClass = ["fc-coord-trigger", `is-${variant}`, trigger?.className ?? ""].filter(Boolean).join(" ");
  if (locked) {
    if (trigger?.node) return null;
    return <span className={`${triggerClass} is-locked`} title={[title, labels.locked].filter(Boolean).join("\n") || undefined}>{text}</span>;
  }

  const handlePick = (next: { readonly model?: string; readonly effort?: string; readonly speed?: ModelCoordinateSpeedValue }) => {
    if (locked) return;
    onChange(next);
    if (effortMode === "none") close(true);
  };

  const closeLabel = ct("commodore.composerSettings.close");
  const headerTitle = popover?.title ?? labels.menu;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={triggerClass}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={labels.menu}
        title={trigger?.node ? labels.menu : title}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          focusIntent.current = event.key === "ArrowUp" ? "last" : "first";
          setOpen(true);
        }}
        onClick={(event) => {
          if (open) { close(false); return; }
          if (event.detail === 0) focusIntent.current = "first";
          setOpen(true);
        }}
      >
        {trigger?.node ?? text}
      </button>
      {/* 팝업 층 포털 — 확대 표면은 transform 조상이라 fixed가 그 안에 갇히고 overflow에 잘린다. */}
      <PopupPortal open={open} layerId={layerId} mode="modal">
        {open ? (
          <div
            ref={panelRef}
            id={panelId}
            className={["commodore-settings-popover", "is-coord-popover", menuClassName ?? ""].filter(Boolean).join(" ")}
            role="dialog"
            aria-labelledby={titleId}
            onKeyDown={onPanelKeyDown}
            style={placement === null ? { visibility: "hidden" } : {
              left: placement.left,
              top: placement.top,
              width: placement.width,
              maxHeight: placement.maxHeight,
            }}
          >
            <div className="commodore-settings-popover-clip">
              <div className="commodore-settings-popover-head">
                <div className="commodore-settings-popover-title">
                  <span className="commodore-settings-popover-title-in">
                    <strong id={titleId} title={headerTitle}>{popover?.icon ?? null}{headerTitle}</strong>
                    {popover?.scope ? <span className="commodore-settings-popover-scope">{popover.scope}</span> : null}
                  </span>
                </div>
                <button
                  type="button"
                  className="commodore-composer-panel-close"
                  aria-label={closeLabel}
                  title={closeLabel}
                  onClick={() => close(true)}
                >
                  <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" /></svg>
                </button>
              </div>
              {head ? <div className="commodore-settings-popover-notice">{head}</div> : null}
              <div className="commodore-composer-panel-body">
                <ModelCoordinateList
                  roster={roster}
                  value={value}
                  {...(fallback ? { fallback } : {})}
                  labels={labels}
                  ariaLabel={labels.menu}
                  effort={effortMode}
                  autoEffort={autoEffort}
                  speed={speed !== undefined}
                  reconfirm={reconfirm}
                  guide={guide}
                  {...(extras ? { extras } : {})}
                  {...(extrasCaption ? { extrasCaption } : {})}
                  {...(reset ? { reset: { ...reset, onSelect: () => { reset.onSelect(); close(true); } } } : {})}
                  onPick={handlePick}
                />
                {footer ? <div className="commodore-settings-popover-footer">{footer}</div> : null}
              </div>
            </div>
          </div>
        ) : null}
      </PopupPortal>
    </>
  );
}

function MobileCoordinateTriggerWithSpeed(props: ModelCoordinatePickerProps & { readonly Sheet: React.ComponentType<MobileCoordinateChoiceProps> }): React.ReactElement | null {
  const inner = useSpeedRows(props);
  return <MobileCoordinateTrigger {...inner} Sheet={props.Sheet} />;
}

/** 폰: 값 줄(「{모델} · {강도}」 + 표식)만 서고, 누르면 호스트의 좌표 시트가 선다. */
function MobileCoordinateTrigger(props: ModelCoordinatePickerProps & { readonly Sheet: React.ComponentType<MobileCoordinateChoiceProps> }): React.ReactElement | null {
  const { roster, value, onChange, labels, extras, reset, locked = false, disabled = false, Sheet } = props;
  const display = useDisplay(props);
  const rowLabel = React.useContext(MobileSettingsRowLabelContext);
  const [open, setOpen] = React.useState(false);
  // 데스크톱과 같은 확정 규칙 — 시트가 「확정」으로 알린 선택(강도 탭, 강도 없는 모델)은 한 번 알리고 시트는 스스로 닫힌다.
  // 모델 탭은 강도 단계로 넘어가는 초안일 뿐이고, 그 상태로 시트를 닫으면(뒤로·바깥) 고른 모델로 한 번 확정한다.
  const draftRef = React.useRef<{ readonly model: string; readonly effort?: string } | null>(null);
  const [draft, setDraft] = React.useState<{ readonly model: string; readonly effort?: string } | null>(null);
  const keepDraft = (next: { readonly model: string; readonly effort?: string } | null) => { draftRef.current = next; setDraft(next); };
  const notify = (next: { readonly model: string; readonly effort?: string } | null) => {
    if (next && (props.reconfirm || next.model !== value.model || (next.effort ?? "") !== (value.effort ?? ""))) onChange(next);
  };
  const closeSheet = () => {
    setOpen(false);
    const last = draftRef.current;
    keepDraft(null);
    notify(last);
  };
  // 모바일 트리거는 글자 한 줄이다. 제거된 공급자는 좁은 구성원 행처럼 공급자 이름과 표식만 말한다 — 모델 이름은 시트가 보인다.
  const text = props.trigger?.text ?? [display.struck && display.removedProvider ? display.removedProvider : display.words.model, display.words.effort, display.badge].filter(Boolean).join(" · ");
  if (locked) return <span className="fc-select__trigger fc-select--mobile fc-coord-trigger is-locked"><span className="fc-select__value">{text}</span></span>;
  return (
    <>
      <button type="button" className={["fc-select__trigger", "fc-select--mobile", "fc-coord-trigger", "is-mobile", props.trigger?.className ?? ""].filter(Boolean).join(" ")} disabled={disabled} aria-haspopup="dialog" aria-label={labels.menu} onClick={() => setOpen(true)}>
        <span className="fc-select__value">{text}</span>
      </button>
      {open ? (
        <Sheet
          title={rowLabel ?? labels.menu}
          roster={roster}
          value={draft ?? (value.model ? value : display.shown)}
          onSelect={(next, meta) => {
            if (meta?.final) { keepDraft(null); notify(next); return; }
            keepDraft(next);
          }}
          effort={props.effort ?? "track"}
          effortLabel={labels.effort}
          {...(labels.off ? { offLabel: labels.off } : {})}
          {...(labels.providerRemoved ? { providerRemovedLabel: labels.providerRemoved } : {})}
          {...(labels.chooseAnotherModel ? { chooseAnotherModelLabel: labels.chooseAnotherModel } : {})}
          // 모델을 고른 초안이 있으면 선택 방식은 선택으로 서지 않는다 — 데스크톱 팝오버처럼 고른 모델과 그 강도 탭이 선다.
          {...(extras ? { extras: extras.map((extra) => ({ ...extra, active: draft ? false : extra.active, onPick: () => { keepDraft(null); extra.onPick(); } })) } : {})}
          {...(reset ? { reset: { ...reset, onSelect: () => { keepDraft(null); reset.onSelect(); } } } : {})}
          {...(props.rowNote ? { rowNote: props.rowNote } : {})}
          onClose={closeSheet}
        />
      ) : null}
    </>
  );
}
