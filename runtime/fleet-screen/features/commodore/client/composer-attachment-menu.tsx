import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import { getOwnerDocument, usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { AttachImageIcon } from "../../execution/client/composer-primitives/icons.js";
import { ComposerMenu, ComposerMenuItem, ComposerPlusButton } from "../../execution/client/composer-primitives/attachment-surface.js";
import type { composerT } from "../../execution/client/composer-primitives/messages.js";
import type { CommodoreReferenceInputHandle } from "./commodore-reference-input.js";
import type { getT } from "./i18n/index.js";

export function ComposerAttachmentMenu({ t, ct, id, referenceLabel, disabled, fileRef, inputRef, addFiles }: {
  readonly t: ReturnType<typeof getT>;
  readonly ct: ReturnType<typeof composerT>;
  readonly id?: string;
  readonly referenceLabel?: string;
  readonly disabled: boolean;
  readonly fileRef: RefObject<HTMLInputElement | null>;
  readonly inputRef: RefObject<CommodoreReferenceInputHandle | null>;
  readonly addFiles: (files: readonly File[]) => void;
}) {
  const generatedId = useId();
  const menuId = id ?? generatedId;
  const [menuOpen, setMenuOpen] = useState(false);
  const plusRootRef = useRef<HTMLDivElement | null>(null);
  const plusRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const plusAnchorRefs = useMemo(() => [plusRootRef] as const, []);
  usePopupDismiss({
    open: menuOpen,
    surfaceRef: menuRef,
    anchorRefs: plusAnchorRefs,
    outsidePolicy: "topmost",
    onDismiss: (reason) => {
      setMenuOpen(false);
      if (reason === "escape") plusRef.current?.focus();
    },
  });
  useEffect(() => {
    if (!menuOpen) return;
    menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const doc = getOwnerDocument(menuRef.current) ?? document;
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Tab") setMenuOpen(false);
      else if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
        event.preventDefault();
        const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
        const at = items.indexOf(doc.activeElement as HTMLButtonElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : at < 0 ? 0 : (at + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
        items[next]?.focus();
      }
    };
    doc.addEventListener("keydown", key);
    return () => { doc.removeEventListener("keydown", key); };
  }, [menuOpen]);
  useEffect(() => { if (disabled) setMenuOpen(false); }, [disabled]);
  useEffect(() => {
    // React는 파일 입력의 cancel을 전하지 않는다. 고른 때와 똑같이 입력창으로 초점을 돌려준다.
    const file = fileRef.current;
    const cancel = () => inputRef.current?.focus();
    file?.addEventListener("cancel", cancel);
    return () => { file?.removeEventListener("cancel", cancel); };
  }, [fileRef, inputRef]);
  return (
    <div ref={plusRootRef} className="objectives-commodore-composer-plus-root">
      {menuOpen ? <ComposerMenu ref={menuRef} id={menuId} className="objectives-commodore-composer-menu" aria-label={ct("composer.more")}>
        <ComposerMenuItem glyph={<AttachImageIcon />} onClick={() => { setMenuOpen(false); fileRef.current?.click(); }}>{ct("composer.attach.image")}</ComposerMenuItem>
        <ComposerMenuItem glyph="@" keyHint="@" onClick={() => { setMenuOpen(false); inputRef.current?.openReferences(); }}>{referenceLabel ?? t("commodore.reference.menu")}</ComposerMenuItem>
      </ComposerMenu> : null}
      <ComposerPlusButton ref={plusRef} aria-label={ct("composer.more")} title={ct("composer.more")} aria-expanded={menuOpen} aria-controls={menuOpen ? menuId : undefined} disabled={disabled} onClick={() => setMenuOpen((open) => !open)} onKeyDown={(event) => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setMenuOpen(true); } }} />
      <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(event) => { addFiles(Array.from(event.target.files ?? [])); event.target.value = ""; inputRef.current?.focus(); }} />
    </div>
  );
}
