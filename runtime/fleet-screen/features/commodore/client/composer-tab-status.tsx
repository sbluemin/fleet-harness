import { useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { PopupPortal } from "@fleet-console/ui/popup-layer";
import { useSelect } from "@fleet-console/ui/react";
import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { useCommodoreBrowserTabs, type CommodoreBrowserTab } from "../../browser/client/browser-surface.js";
import { getT as getBrowserT } from "../../browser/client/i18n.js";
import { ComposerRefIcon } from "../../execution/client/composer-primitives/inline-ref-icons.js";
import { composerT } from "../../execution/client/composer-primitives/messages.js";
import type { ComposerInlineRef } from "../../execution/client/composer-primitives/rich-editor-model.js";
import { inlineToolRef, tabLabels } from "./composer-tool-items.js";

export function ComposerTabStatus({ owner, tab, element, replace, taken, disabled }: {
  readonly owner: string;
  readonly tab: ComposerInlineRef;
  readonly element: HTMLElement;
  readonly replace: (next: ComposerInlineRef) => void;
  readonly taken: readonly string[];
  readonly disabled: boolean;
}) {
  const locale = useConsoleLocale();
  const t = composerT(locale);
  const tabs = useCommodoreBrowserTabs(owner, getBrowserT(locale)("terminal.browser.preview.untitled"));
  const current = tabs?.find((item) => item.id === tab.id);
  const closed = tabs !== null && !current;
  // 로딩 중에는 이전 문서의 표시를 유지한다. 붙일 때 로딩 중이었다면 처음 확인한 문서부터 비교한다.
  const [initial, setInitial] = useState(tab.draftDocumentId);
  const [last, setLast] = useState<CommodoreBrowserTab>();
  useLayoutEffect(() => {
    if (!current?.documentId) return;
    if (!initial) setInitial(current.documentId);
    setLast(current);
  }, [current, initial]);
  const shown = current?.documentId ? current : last;
  const label = shown ? tabLabels(shown, t).inline : tab.label;
  const changed = initial && shown && initial !== shown.documentId;
  const status = closed ? t("composer.tab.closed") : changed ? t("composer.tab.changed") : null;

  // 토큰 바깥 DOM을 다시 쓰면 커서·선택·IME 조합이 끊긴다. 직렬화용 data-ref-label은 그대로 둔다.
  useLayoutEffect(() => {
    const name = element.querySelector(".fc-inline-ref-label");
    if (name && name.textContent !== label) name.textContent = label;
    element.title = status ? `${label} · ${status}` : label;
    element.setAttribute("aria-label", element.title);
  }, [element, label, status]);

  if (!status) return null;
  const choices = closed && !disabled ? tabs.filter((item) => !taken.includes(item.id)) : [];
  return createPortal(<span className="fc-tab-ref-status">
    {status}
    {choices.length > 0 && <ReplaceTab key={choices.map((item) => item.id).join(",")} label={label} tabs={choices} replace={replace} t={t} />}
  </span>, element);
}

function ReplaceTab({ label, tabs, replace, t }: {
  readonly label: string;
  readonly tabs: readonly CommodoreBrowserTab[];
  readonly replace: (next: ComposerInlineRef) => void;
  readonly t: ReturnType<typeof composerT>;
}) {
  const options = tabs.map((tab) => ({ value: tab.id, label: tabLabels(tab, t).inline }));
  const select = useSelect({
    value: "",
    options,
    compact: true,
    onChange: (id) => {
      const tab = tabs.find((item) => item.id === id);
      if (!tab) return;
      replace({
        ...inlineToolRef({ kind: "tab", id }, tabLabels(tab, t).inline),
        ...(tab.documentId ? { draftDocumentId: tab.documentId } : {}),
      });
    },
  });
  const name = t("composer.tab.choose", { name: label });
  return <span ref={select.rootRef}>
    {" · "}
    <button {...select.triggerProps} className="fc-tab-ref-replace" aria-label={name}>{t("composer.tab.replace")}</button>
    <PopupPortal open={select.isOpen} mode="modal">
      <ul {...select.listboxProps} aria-label={name}>
        {options.map((option, index) => (
          <li key={option.value} {...select.getOptionProps(index)} title={option.label}>
            <span className="fc-inline-ref-icon"><ComposerRefIcon name="browser" /></span>
            <span className="fc-tab-ref-option">{option.label}</span>
          </li>
        ))}
      </ul>
    </PopupPortal>
  </span>;
}
