import { PopupPortal, usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { ChevronGlyph, MenuCheckGlyph, useSelect, type SelectOption } from "@fleet-console/ui/react";
import type { ReactNode, RefObject } from "react";

export function useWorldPanelDismiss(
  open: boolean,
  panelRef: RefObject<HTMLElement | null>,
  backdropRef: RefObject<HTMLDivElement | null>,
  onClose: () => void,
  escape: "close" | "blur-controls" | "blur-editable" = "close",
): void {
  usePopupDismiss({
    open,
    surfaceRef: panelRef,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason === "outside" && event?.target !== backdropRef.current) return;
      if (reason === "escape" && escape !== "close") {
        const target = event?.target instanceof HTMLElement ? event.target : null;
        if (
          target
          && panelRef.current?.contains(target)
          && (
            target.tagName === "INPUT"
            || target.tagName === "TEXTAREA"
            || target.tagName === "SELECT"
            || (escape === "blur-editable" && target.isContentEditable)
          )
        ) {
          target.blur();
          return;
        }
      }
      onClose();
    },
  });
}

type WorldSelectProps = {
  readonly value: string;
  readonly options: readonly SelectOption[];
  readonly ariaLabel: string;
  readonly onChange: (value: string) => void;
} & (
  | { readonly kind: "outfit"; readonly disabled: boolean; readonly icon?: ReactNode; readonly triggerLabel?: string }
  | { readonly kind: "quest"; readonly testId: string; readonly triggerLabel?: string | undefined }
  | { readonly kind: "trophy"; readonly dataAttr: "commodore" | "theater" }
  | {
      readonly kind: "page";
      readonly testId: string;
      readonly disabled?: boolean | undefined;
    }
);

const SELECT_CLASS = {
  outfit: "the-world-qb-select",
  quest: "the-world-qb-select",
  trophy: "the-world-th-select",
  page: "twk-select",
};

export function WorldPanelSelect(props: WorldSelectProps) {
  const { kind, value, options, ariaLabel, onChange } = props;
  const disabled = kind === "page" || kind === "outfit" ? props.disabled ?? false : undefined;
  const dataAttr = kind === "trophy" ? props.dataAttr : undefined;
  const testId = kind === "trophy" || kind === "outfit" ? undefined : props.testId;
  const prefix = SELECT_CLASS[kind];
  const select = useSelect({
    value,
    options,
    compact: kind !== "page",
    ...(disabled !== undefined ? { disabled } : {}),
    onChange,
  });
  const triggerLabel = kind === "quest" || kind === "outfit" ? props.triggerLabel : undefined;
  const currentLabel = triggerLabel ?? options.find((opt) => opt.value === value)?.label ?? "";
  return (
    <div
      {...select.rootProps}
      className={`${select.rootProps.className} fc-select--compact ${prefix}-wrap`}
      data-trophy-commodore-filter={dataAttr === "commodore" ? "true" : undefined}
      data-trophy-theater-filter={dataAttr === "theater" ? "true" : undefined}
    >
      <button
        {...select.triggerProps}
        type="button"
        className={`${prefix}-btn${kind === "page" ? " twk-btn is-soft" : ""}`}
        aria-label={ariaLabel}
        data-testid={testId}
        {...(disabled !== undefined ? { disabled } : {})}
      >
        {props.kind === "outfit" && props.icon}
        <span className={`${prefix}-text`}>{currentLabel}</span>
        <ChevronGlyph direction="down" className={`${prefix}-chevron`} />
      </button>
      <PopupPortal open={select.isOpen} mode="modal">
        <ul
          {...select.listboxProps}
          className={`${select.listboxProps.className} ${prefix}-popup${kind === "page" ? " twk" : ""}`}
          aria-label={ariaLabel}
        >
          {options.map((option, index) => (
            <li
              key={option.value}
              {...select.getOptionProps(index)}
              className="fc-select__option"
              data-testid={testId === undefined ? undefined : `${testId}-${kind === "page" ? "opt-" : ""}${option.value}`}
              data-commodore-id={dataAttr === "commodore" && option.value !== "all" ? option.value : undefined}
              data-theater-id={dataAttr === "theater" && option.value !== "all" ? option.value : undefined}
            >
              <span>{option.label}</span>
              <MenuCheckGlyph className="fc-select__check" size={14} />
            </li>
          ))}
        </ul>
      </PopupPortal>
    </div>
  );
}
