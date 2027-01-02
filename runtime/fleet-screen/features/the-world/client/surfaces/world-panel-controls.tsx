import { PopupPortal, usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { ChevronGlyph, MenuCheckGlyph, useSelect, type SelectOption } from "@fleet-console/ui/react";
import type { RefObject } from "react";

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
  | { readonly kind: "outfit"; readonly disabled: boolean; readonly triggerLabel?: string }
  | {
      readonly kind: "page";
      readonly testId: string;
      readonly disabled?: boolean | undefined;
    }
);

export function WorldPanelSelect(props: WorldSelectProps) {
  const { kind, value, options, ariaLabel, onChange } = props;
  const disabled = props.disabled ?? false;
  const testId = kind === "outfit" ? undefined : props.testId;
  const select = useSelect({
    value,
    options,
    compact: kind !== "page",
    disabled,
    onChange,
  });
  const triggerLabel = kind === "outfit" ? props.triggerLabel : undefined;
  const currentLabel = triggerLabel ?? options.find((opt) => opt.value === value)?.label ?? "";
  return (
    <div
      {...select.rootProps}
      className={`${select.rootProps.className} fc-select--compact twk-select-wrap`}
    >
      <button
        {...select.triggerProps}
        type="button"
        className={`twk-select-btn twk-btn is-soft${kind === "outfit" ? " is-sm" : ""}`}
        aria-label={ariaLabel}
        data-testid={testId}
        disabled={disabled}
      >
        <span className="twk-select-text">{currentLabel}</span>
        <ChevronGlyph direction="down" className="twk-select-chevron" />
      </button>
      <PopupPortal open={select.isOpen} mode="modal">
        <ul
          {...select.listboxProps}
          className={`${select.listboxProps.className} twk-select-popup twk`}
          aria-label={ariaLabel}
        >
          {options.map((option, index) => (
            <li
              key={option.value}
              {...select.getOptionProps(index)}
              className="fc-select__option"
              data-testid={testId === undefined ? undefined : `${testId}-opt-${option.value}`}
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
