import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss, usePopupLayer } from "@fleet-console/ui/popup-layer";
import { memo, useEffect, useRef, useState } from "react";

import { usesAppleCommandKey } from "../../../../core/client/src/runtime/keyboard-convention.js";
import { NAVAL_BASE_ENABLED } from "../engine/regions/naval-base/layout.js";
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import { KitButton, KitField } from "./kit/world-kit.js";
import "./books/books.css";

export interface WorldControlsGuideProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly locale?: ConsoleLocale | undefined;
  readonly admiralEnabled?: boolean | undefined;
}

interface GuideEntry {
  readonly desc: TheWorldMessageKey;
  /** 눌리는 키 하나씩. 번역 키면 낱말(드래그, 휠)을 쓴다. */
  readonly keys?: readonly (string | TheWorldMessageKey)[] | undefined;
  /** 키가 없고 찾아가는 것이면 그 자리. */
  readonly place?: TheWorldMessageKey | undefined;
  readonly admiralOnly?: boolean | undefined;
}

const apple = usesAppleCommandKey();

const GUIDE_GROUPS: readonly { readonly title: TheWorldMessageKey; readonly items: readonly GuideEntry[] }[] = [
  {
    title: "theWorld.books2.key.groupWalk",
    items: [
      { desc: "theWorld.books2.key.walk", keys: ["WASD", "theWorld.books2.key.arrows"] },
      { desc: "theWorld.books2.key.run", keys: ["Shift"] },
      { desc: "theWorld.books2.key.jump", keys: ["Space"] },
      { desc: "theWorld.books2.key.look", keys: ["theWorld.books2.key.drag"] },
      { desc: "theWorld.books2.key.zoom", keys: ["theWorld.books2.key.wheel"] },
      { desc: "theWorld.books2.key.fly", keys: ["F"] },
    ],
  },
  {
    title: "theWorld.books2.key.groupMeet",
    items: [
      { desc: "theWorld.books2.key.interact", keys: ["E"] },
      { desc: "theWorld.books2.key.admiral", keys: ["theWorld.books2.key.openGround"], admiralOnly: true },
      { desc: "theWorld.books2.key.radialPick", keys: ["theWorld.books2.key.number"] },
      { desc: "theWorld.books2.key.radialClose", keys: ["E", "Esc"] },
      { desc: "theWorld.books2.key.companion", keys: ["E"] },
      { desc: "theWorld.books2.key.villageMenu", keys: ["theWorld.books2.key.rightClick"] },
      { desc: "theWorld.books2.key.urgent", keys: ["Tab"] },
      { desc: "theWorld.books2.key.emoteWheel", keys: ["B"] },
      { desc: "theWorld.books2.key.emotes", keys: ["1", "2", "3"] },
      { desc: "theWorld.books2.key.campfire", keys: ["WASD", "Space", "E", "Esc"] },
      { desc: "theWorld.books2.key.pond", keys: ["E", "theWorld.books2.key.click"] },
      { desc: "theWorld.books2.key.roundtable", place: NAVAL_BASE_ENABLED ? "theWorld.books2.key.roundtableNaval" : "theWorld.books2.key.roundtableMeadow" },
    ],
  },
  {
    title: "theWorld.books2.key.groupFly",
    items: [
      { desc: "theWorld.books2.key.altitude", keys: ["Q", "E"] },
      { desc: "theWorld.books2.key.softLanding", keys: ["theWorld.books2.key.holdQ"] },
      { desc: "theWorld.books2.key.dive", keys: ["F", "Esc"] },
      { desc: "theWorld.books2.key.roll", keys: ["Space"] },
      { desc: "theWorld.books2.key.land", keys: ["theWorld.books2.key.click"] },
      { desc: "theWorld.books2.key.skyMenu", keys: ["theWorld.books2.key.rightClick"] },
    ],
  },
  {
    title: "theWorld.books2.key.groupWindow",
    items: [
      { desc: "theWorld.books2.key.chat", keys: ["Enter"] },
      { desc: "theWorld.books2.key.slash", keys: ["Enter", "/"] },
      { desc: "theWorld.books2.key.chatSearch", keys: [apple ? "⌘" : "Ctrl", "F"] },
      { desc: "theWorld.books2.key.map", keys: ["M"] },
      { desc: "theWorld.books2.key.photo", keys: ["P"] },
      { desc: "theWorld.books2.key.cinema", keys: ["C"] },
      { desc: "theWorld.books2.key.cinemaNext", keys: ["←", "→"] },
      { desc: "theWorld.books2.key.cinemaPin", keys: ["Space"] },
      { desc: "theWorld.books2.key.drawerSwitch", keys: [apple ? "⌥" : "Alt", "←", "→"] },
      { desc: "theWorld.books2.key.book", place: "theWorld.books2.key.inTools" },
      { desc: "theWorld.books2.key.guide", keys: ["?", "H"] },
      { desc: "theWorld.books2.key.back", keys: ["Esc"] },
    ],
  },
];

/** `?`와 `H`로 여닫는 조작 안내. 읽고 찾는 자리라 줄을 누를 수 없다. */
export const WorldControlsGuide = memo(function WorldControlsGuide({
  open,
  onClose,
  locale,
  admiralEnabled = false,
}: WorldControlsGuideProps) {
  const t = getWorldT(locale);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const word = (key: string) => key.startsWith("theWorld.") ? t(key as TheWorldMessageKey) : key;
  const groups = GUIDE_GROUPS.map(({ title, items }) => ({
    title,
    items: items.filter((item) => (admiralEnabled || !item.admiralOnly)
      && [title, item.desc, item.place ?? "", ...(item.keys ?? [])].some((text) => text && word(text).toLowerCase().includes(needle))),
  })).filter(({ items }) => items.length > 0);

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  const backdropRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const popupLayer = usePopupLayer();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const composing = event.isComposing || event.keyCode === 229 || event.key === "Process";
      if (
        event.defaultPrevented
        || composing
        || event.repeat
        || event.metaKey
        || event.ctrlKey
        || event.altKey
        || query.length > 0
      ) {
        return;
      }
      const isGuideToggleKey = event.key === "?"
        || (!event.shiftKey && (event.code === "KeyH" || (event.code === "" && event.key.toLowerCase() === "h")));
      if (!isGuideToggleKey) return;
      if (event.target instanceof HTMLElement) {
        const tag = event.target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target.isContentEditable) {
          return;
        }
      }
      const hasForeignModal = Array.from(document.querySelectorAll('[aria-modal="true"]:not([hidden])')).some(
        (el) => !panelRef.current?.contains(el),
      );
      if (hasForeignModal) return;
      const popupDoc = popupLayer?.getPopupDocument() ?? null;
      if (popupDoc && popupDoc !== document && popupDoc.querySelector('[aria-modal="true"]:not([hidden])') !== null) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose, open, popupLayer, query.length]);

  usePopupDismiss({
    open,
    surfaceRef: panelRef,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason === "outside") {
        if (event?.target === backdropRef.current) onClose();
        return;
      }
      if (reason === "escape" && query.trim().length > 0) {
        setQuery("");
        return;
      }
      onClose();
    },
  });

  if (!open) return null;

  return (
    <div
      ref={backdropRef}
      className="the-world-panel-backdrop twk twk-veil"
      role="presentation"
      onPointerDown={(e) => {
        e.stopPropagation();
      }}
    >
      <section
        ref={panelRef}
        className="twk-win is-reading twk-in twk-books-guide"
        role="dialog"
        aria-modal="true"
        aria-label={t("theWorld.books2.key.title")}
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        <header className="twk-title">
          <h2>{t("theWorld.books2.key.title")}</h2>
          <span className="twk-sp" />
          <KitField
            type="search"
            label={t("theWorld.books2.key.search")}
            value={query}
            onChange={setQuery}
            onKeyDown={(e) => {
              e.stopPropagation();
              const composing = e.nativeEvent.isComposing || e.keyCode === 229 || e.key === "Process";
              if (composing || e.key !== "Escape") return;
              e.preventDefault();
              if (query.trim().length > 0) setQuery("");
              else onClose();
            }}
          />
          <KitButton icon="close" label={t("theWorld.panel.closeAria")} onClick={onClose} />
        </header>
        <div className="twk-body twk-scroll">
          {groups.length === 0 ? <p className="twk-sub">{t("theWorld.books2.key.searchEmpty", { query: query.trim() })}</p> : (
            <div className="twk-books-keys">
              {groups.map(({ title, items }) => (
                <section key={title}>
                  <h3 className="twk-cap">{t(title)}</h3>
                  <ul>
                    {items.map(({ desc, keys, place }) => (
                      <li key={desc}>
                        <span>{t(desc)}</span>
                        {keys?.map((key) => <kbd key={key} className="twk-key">{word(key)}</kbd>)}
                        {place ? <small className="twk-sub">{t(place)}</small> : null}
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
});
