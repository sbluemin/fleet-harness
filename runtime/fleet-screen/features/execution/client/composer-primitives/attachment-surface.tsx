import { createPortal } from "react-dom";
import { createContext, useContext, forwardRef, useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from "react";

import type { Translate } from "@fleet-console/i18n";
import {
  closeUnifiedViewer,
  getUnifiedViewerState,
  openUnifiedViewer,
  resetUnifiedViewer,
  updateUnifiedViewerItems,
  type UnifiedViewerImageEditorContext,
  type UnifiedViewerItem,
} from "../../../../core/client/src/chrome/media-viewer/unified-media-viewer-store.js";
import { ComposerImageEditor, type ComposerImageEditorHandle } from "./attachment-editor.js";
import { useComposerAttachmentSnapshot } from "./attachment-input.js";
import type { ComposerAttachmentRecord, ComposerAttachments } from "./attachment-store.js";
import { composerAttachmentNoticeText, type ComposerMessageKey } from "./messages.js";

/**
 * 캡슐 컴포저의 첨부 줄 · 안내 줄 · 「+」 메뉴 — 그룹 대화 입력창과 사령관 입력창이 같은 부품을 쓴다.
 *
 * `primitives.tsx` 의 블록과 달리 이 부품들은 클래스를 호출부에서 받지 않는다: 외형까지 한 벌이어야 하는 자리라 클래스
 * (`fc-composer-*`)를 고정하고 호스트가 그 클래스를 그린다(core `components.css`). 호출부는 자리(메뉴가 뜨는 위치 등)만
 * 덧붙인다. 상태(초안·업로드·열림)는 언제나 조립 쪽이 가진다 — 호스트와 플러그인 번들이 이 모듈을 각자 적재한다.
 */

export interface ComposerAttachmentItem {
  readonly key: string;
  readonly name: string;
  readonly previewUrl: string;
  /** 서버 id 가 서기 전 — 썸네일이 흐려지고, 조립은 보내기를 잠근다. */
  readonly uploading: boolean;
}

export interface ComposerAttachmentTrayProps {
  readonly store: ComposerAttachments;
  readonly previewAction?: (item: ComposerAttachmentRecord) => ReactNode;
  /** 첨부 문구. 썸네일·확대 보기·제거가 이 한 벌을 쓴다. */
  readonly t: Translate<ComposerMessageKey>;
  /** 보내는 중처럼 초안을 바꿀 수 없을 때 제거 단추를 잠근다. */
  readonly disabled?: boolean;
}

let composerViewerSessionSeq = 0;

function ComposerAttachmentEditorBridge({
  store,
  itemKey,
  src,
  edited,
  t,
  context,
}: {
  readonly store: ComposerAttachments;
  readonly itemKey: string;
  readonly src: string;
  readonly edited: boolean;
  readonly t: Translate<ComposerMessageKey>;
  readonly context: UnifiedViewerImageEditorContext;
}) {
  const editorRef = useRef<ComposerImageEditorHandle | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const { registerHandle } = context;

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    registerHandle({
      handleKeyDown: (event) => (editorRef.current?.keydown(event) ?? "none") !== "none",
    });
    return () => { registerHandle(null); };
  }, [registerHandle]);

  const save = (blob: Blob) => {
    if (context.busy) return;
    context.setBusy(true);
    void store.commitEdit(itemKey, blob).then((result) => {
      if (!mountedRef.current) return;
      context.setBusy(false);
      if (result === "ok") {
        setNotice(null);
        context.exitEdit();
      } else {
        setNotice(result === "tooLarge" || result === "failed" ? composerAttachmentNoticeText({ kind: result }, t) : null);
      }
    });
  };

  const revert = () => {
    if (context.busy) return;
    context.setBusy(true);
    void store.revertEdit(itemKey).then((result) => {
      if (!mountedRef.current) return;
      context.setBusy(false);
      if (result === "ok") {
        setNotice(null);
        context.exitEdit();
      } else {
        setNotice(result === "tooLarge" || result === "failed" ? composerAttachmentNoticeText({ kind: result }, t) : null);
      }
    });
  };

  return (
    <ComposerImageEditor
      key={src}
      ref={editorRef}
      src={src}
      edited={edited}
      saving={context.busy}
      notice={notice}
      t={t}
      onDirty={context.setDirty}
      onSave={save}
      onRevert={revert}
      onExit={context.requestExitEdit}
    />
  );
}

function buildComposerViewerItems(
  items: readonly ComposerAttachmentRecord[],
  store: ComposerAttachments,
  t: Translate<ComposerMessageKey>,
  previewAction: ComposerAttachmentTrayProps["previewAction"],
): UnifiedViewerItem[] {
  return items.map((item) => ({
    id: item.key,
    kind: "image",
    title: item.name,
    src: item.previewUrl,
    downloadUrl: item.previewUrl,
    downloadName: item.name,
    action: !item.uploading && previewAction?.(item),
    ...(item.edited ? { subtitle: t("composer.attach.edited") } : {}),
    edit: {
      label: t("composer.attach.edit", { name: item.name }),
      disabled: item.uploading,
      confirm: {
        message: t("composer.attach.unsaved"),
        discardLabel: t("composer.attach.discard"),
        keepLabel: t("composer.attach.keep"),
      },
      renderEditor: (context) => (
        <ComposerAttachmentEditorBridge
          store={store}
          itemKey={item.key}
          src={item.previewUrl}
          edited={item.edited}
          t={t}
          context={context}
        />
      ),
    },
  }));
}

function ComposerAttachmentViewerSource({
  store,
  sourceId,
  t,
  previewAction,
}: {
  readonly previewAction: ComposerAttachmentTrayProps["previewAction"];
  readonly store: ComposerAttachments;
  readonly sourceId: string;
  readonly t: Translate<ComposerMessageKey>;
}) {
  const { items } = useComposerAttachmentSnapshot(store);
  useLayoutEffect(() => {
    const state = getUnifiedViewerState();
    if (!state || state.sourceId !== sourceId) return;
    if (items.length === 0) {
      closeUnifiedViewer();
      return;
    }
    const previousId = state.items[state.activeIndex]?.id;
    const nextItems = buildComposerViewerItems(items, store, t, previewAction);
    const found = previousId ? nextItems.findIndex((candidate) => candidate.id === previousId) : -1;
    const nextIndex = found >= 0 ? found : Math.min(state.activeIndex, nextItems.length - 1);
    updateUnifiedViewerItems(nextItems, nextIndex);
  }, [items, sourceId, store, t, previewAction]);
  return null;
}

/** 붙인 이미지 줄 — 썸네일은 단추이고, 누르면 공용 뷰어가 주석 편집과 함께 열린다. 비어 있으면 그리지 않는다. */
export function ComposerAttachmentTray({ store, t, disabled = false, previewAction }: ComposerAttachmentTrayProps) {
  const { items } = useComposerAttachmentSnapshot(store);
  const sessionIdRef = useRef<string | null>(null);
  useEffect(() => () => {
    const ownedId = sessionIdRef.current;
    if (ownedId !== null && getUnifiedViewerState()?.sourceId === ownedId) {
      resetUnifiedViewer();
    }
  }, []);
  if (items.length === 0) return null;
  const openAt = (at: number, opener: HTMLButtonElement) => {
    const sourceId = `composer-attachment:${++composerViewerSessionSeq}`;
    sessionIdRef.current = sourceId;
    openUnifiedViewer({
      context: "composer-attachment",
      sourceId,
      opener,
      activeIndex: at,
      items: buildComposerViewerItems(store.read().items, store, t, previewAction),
      onClose: () => {
        if (sessionIdRef.current === sourceId) sessionIdRef.current = null;
      },
      renderSource: () => <ComposerAttachmentViewerSource key={sourceId} store={store} sourceId={sourceId} t={t} previewAction={previewAction} />,
    });
  };
  return (
    <div className="fc-composer-attachments" role="group" aria-label={t("composer.attach.list")}>
      {items.map((item, at) => (
        <span key={item.key} className={`fc-composer-attachment${item.uploading ? " is-uploading" : ""}`}>
          <button
            type="button"
            className="fc-composer-attachment__open"
            disabled={item.uploading}
            aria-label={item.edited ? t("composer.attach.openEdited", { name: item.name }) : t("composer.attach.open", { name: item.name })}
            title={item.edited ? t("composer.attach.openEdited", { name: item.name }) : t("composer.attach.open", { name: item.name })}
            onClick={(event) => { openAt(at, event.currentTarget); }}
          >
            <img src={item.previewUrl} alt="" />
          </button>
          {item.edited ? <span className="fc-composer-attachment__edited" title={t("composer.attach.edited")} aria-hidden="true">✎</span> : null}
          <button
            type="button"
            className="fc-composer-attachment__remove"
            disabled={disabled}
            aria-label={t("composer.attach.remove", { name: item.name })}
            title={t("composer.attach.remove", { name: item.name })}
            onClick={() => store.remove(item.key)}
          >
            ×
          </button>
        </span>
      ))}
    </div>
  );
}

export interface ComposerNoticeProps {
  readonly text: string;
  /** `warn` 은 되돌릴 수 있는 거절(상한·용량·일부 실패), `danger` 는 보내기 실패, `info` 는 중립 안내다. */
  readonly tone?: "info" | "warn" | "danger";
  readonly dismissLabel?: string;
  readonly onDismiss?: () => void;
  /** 안내가 가리키는 해결 자리로 가는 한 번의 동작(예: 설정 → 브라우저). 누르는 동안 입력 포커스를 빼앗지 않는다. */
  readonly action?: { readonly label: string; readonly ariaLabel?: string; readonly onClick: () => void };
}

/** 입력창 바로 위 한 줄 안내 — 끝의 「닫기」로 걷는다. 실패는 alert, 그 밖은 status 로 읽힌다. */
export function ComposerNotice({ text, tone = "info", dismissLabel, onDismiss, action }: ComposerNoticeProps) {
  return (
    <div className={`fc-composer-notice is-${tone}`} role={tone === "danger" ? "alert" : "status"}>
      <span>{text}</span>
      {action ? (
        <button
          type="button"
          className="fc-composer-notice__dismiss fc-composer-notice__action"
          aria-label={action.ariaLabel}
          onMouseDown={(event) => { if (event.button === 0) event.preventDefault(); }}
          onClick={action.onClick}
        >
          {action.label}
        </button>
      ) : null}
      {onDismiss && dismissLabel ? <button type="button" className="fc-composer-notice__dismiss" onClick={onDismiss}>{dismissLabel}</button> : null}
    </div>
  );
}

/** 「+」 원 — 캡슐 왼쪽 끝의 입구. 그림은 늘 같은 더하기다. 포인터 누름이 입력 초점을 빼앗아 키보드·독이 움직이며 첫 탭을 삼키지 않게 막는다. */
export const ComposerPlusButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(
  function ComposerPlusButton({ className, onMouseDown, ...rest }, ref) {
    return (
      <button
        ref={ref}
        type="button"
        aria-haspopup="menu"
        className={["fc-composer-circle", "fc-composer-plus", className].filter(Boolean).join(" ")}
        onMouseDown={(event) => {
          onMouseDown?.(event);
          if (event.button === 0) event.preventDefault();
        }}
        {...rest}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.25v9.5M3.25 8h9.5" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" /></svg>
      </button>
    );
  },
);

/** 진행 표시가 있는 독에서는 그 옆에, 없는 대화에서는 입력창 위에 정지를 둔다. */
export const ComposerStopHost = createContext<HTMLDivElement | null>(null);

export const ComposerStopButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(
  function ComposerStopButton({ children, ...props }, ref) {
    const host = useContext(ComposerStopHost);
    const button = (
      <button ref={ref} type="button" className="group-composer-stop" onMouseDown={(event) => {
        if (event.button === 0) event.preventDefault();
      }} {...props}>
        <span className="group-composer-stop-mark" aria-hidden="true" />
        {children}
      </button>
    );
    return host ? createPortal(button, host) : button;
  },
);

/** 보내기 원 — 「+」 원과 같은 크기·면이다. 이름(aria-label)은 호출부가 싣는다. `children` 으로 그림(정지 등)을 바꾼다. */
export const ComposerSendButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(
  function ComposerSendButton({ className, children, onMouseDown, ...rest }, ref) {
    const label = useContext(ComposerSendLabel);
    return (
      <button
        ref={ref}
        type="button"
        className={["fc-composer-circle", "fc-composer-send", className].filter(Boolean).join(" ")}
        onMouseDown={(event) => {
          onMouseDown?.(event);
          if (event.button === 0) event.preventDefault();
        }}
        {...rest}
        {...(label ? { title: label, "aria-label": label } : {})}
      >
        {children ?? <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13V3.5M3.8 7.5 8 3.3l4.2 4.2" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" /></svg>}
      </button>
    );
  },
);

/** 수신자가 달라지는 대화는 보내기 단추의 도움말과 접근성 이름을 함께 갱신한다. */
export const ComposerSendLabel = createContext<string | undefined>(undefined);

/** 「+」 메뉴 상자 — 외형만 가진다. 뜨는 자리(위치)는 호출부의 클래스가 정한다. */
export const ComposerMenu = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  function ComposerMenu({ className, ...rest }, ref) {
    return <div ref={ref} role="menu" className={["fc-composer-menu", className].filter(Boolean).join(" ")} {...rest} />;
  },
);

export interface ComposerMenuItemProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** 16px 글리프 — 문자(`@`)면 굵은 글자로 선다. */
  readonly glyph?: ReactNode;
  /** 행 끝의 보조 설명. */
  readonly sub?: ReactNode;
  /** 행 끝의 단축 글자(`@` 처럼 손으로 쳐도 같은 길). `sub` 와 함께 쓰지 않는다. */
  readonly keyHint?: string;
  readonly children: ReactNode;
}

/** 메뉴 행 — 글리프 · 이름 · (보조 설명 | 단축 글자). `is-armed` 클래스는 두 번 눌러 확정하는 행의 첫 누름 상태다. */
export const ComposerMenuItem = forwardRef<HTMLButtonElement, ComposerMenuItemProps>(
  function ComposerMenuItem({ glyph, sub, keyHint, children, className, ...rest }, ref) {
    return (
      <button ref={ref} type="button" role="menuitem" className={["fc-composer-menu__item", className].filter(Boolean).join(" ")} {...rest}>
        {glyph !== undefined ? <span className={`fc-composer-menu__glyph${typeof glyph === "string" ? " is-text" : ""}`} aria-hidden="true">{glyph}</span> : null}
        <span className="fc-composer-menu__name">{children}</span>
        {sub !== undefined ? <span className="fc-composer-menu__sub">{sub}</span> : keyHint ? <kbd className="fc-composer-menu__key" aria-hidden="true">{keyHint}</kbd> : null}
      </button>
    );
  },
);

export function ComposerMenuSeparator() {
  return <div className="fc-composer-menu__sep" role="separator" />;
}

export function ComposerMenuHeading({ children }: { readonly children: ReactNode }) {
  return <div className="fc-composer-menu__heading" role="presentation">{children}</div>;
}
