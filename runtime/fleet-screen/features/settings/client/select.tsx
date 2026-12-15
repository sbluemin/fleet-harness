import { PopupPortal } from "@fleet-console/ui/popup-layer";
import { ChevronGlyph, MenuCheckGlyph, useSelect, type SelectProps } from "@fleet-console/ui/react";
import * as React from "react";

export function Select({
  value,
  options,
  onChange,
  disabled = false,
  compact = false,
  className,
  popupClassName,
  id,
  label,
  "aria-labelledby": ariaLabelledBy,
}: SelectProps & { readonly popupClassName?: string }): React.ReactElement {
  const select = useSelect({ value, options, onChange, disabled, id, compact });
  const selected = options.find((option) => option.value === value);
  const rootClassName = [
    select.rootProps.className,
    compact ? "fc-select--compact" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  const sharedLabelProps = ariaLabelledBy
    ? { "aria-labelledby": ariaLabelledBy }
    : label
      ? { "aria-label": label }
      : {};

  return (
    <div ref={select.rootRef} className={rootClassName}>
      <button {...select.triggerProps} {...sharedLabelProps}>
        <span className="fc-select__value">{selected?.label ?? ""}</span>
        <ChevronGlyph direction="down" className="fc-select__caret" />
      </button>
      <PopupPortal open={select.isOpen} mode="modal">
        <ul
          {...select.listboxProps}
          {...sharedLabelProps}
          className={[select.listboxProps.className, popupClassName].filter(Boolean).join(" ")}
        >
          {options.map((option, index) => (
            <li key={option.value} {...select.getOptionProps(index)}>
              {option.label}<MenuCheckGlyph className="fc-select__check" size={14} />
            </li>
          ))}
        </ul>
      </PopupPortal>
    </div>
  );
}
