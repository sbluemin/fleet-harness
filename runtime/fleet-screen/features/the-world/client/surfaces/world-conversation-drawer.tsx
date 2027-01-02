import { CaptionTipHost } from "@fleet-console/ui/caption-actions";
import { useState, type ReactNode, type RefObject } from "react";

import { FleetFeedGlyph } from "../../../fleet-feed/client/identity.js";
import type { TheWorldClientDeps, WorldConversationFrameProps } from "../deps.js";
import { playDistrictHover } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
import { activateChat, returnFromDrawerOrigin, useWorldStore, type WorldDrawerReturnOrigin } from "../world-store.js";
import type { WorldDrawerResizeHandle } from "./world-drawer-resize.js";
import { WorldIcon, type WorldIconName } from "./world-icons.js";
import "./kit/world-kit.css";
import "./world-talk.css";

const ORIGIN = {
  roundtable: { label: "theWorld.drawer.backToRoundtable", icon: "rally" },
  warRoom: { label: "theWorld.drawer.backToWarRoom", icon: "warRoom" },
  mailbox: { label: "theWorld.drawer.backToMailbox", icon: "mail" },
} as const;

/** 이 대화를 연 화면으로 돌아가는 길. 제독에게서 왔으면 머리의 제독이 그 길이다. */
export function useDrawerOrigin(deps: TheWorldClientDeps, guard: () => boolean): WorldConversationFrameProps["origin"] {
  const t = getWorldT(deps.commodore.language());
  const origin: WorldDrawerReturnOrigin | null = useWorldStore().drawerReturnStack.at(-1) ?? null;
  if (origin === null || origin.kind === "admiral") return null;
  const place = origin.kind === "feed" ? null : ORIGIN[origin.kind];
  return {
    label: place ? t(place.label) : t("theWorld.talk2.backToPlace", { name: t("theWorld.talk2.name") }),
    icon: place ? <WorldIcon name={place.icon} size={20} tone="inherit" /> : <FleetFeedGlyph size={20} />,
    feed: origin.kind === "feed",
    onBack: () => {
      if (!guard()) return;
      playDistrictHover();
      returnFromDrawerOrigin();
    },
  };
}

/** 머리 줄의 단추. 콘솔 대화의 도구와 같은 부품이다. */
export function DrawerTool({ icon, label, name = label, pressed, testId, onClick }: {
  readonly icon: WorldIconName;
  readonly label: string;
  /** 무엇을 여는지까지 담은 이름. 없으면 `label`을 읽는다. */
  readonly name?: string | undefined;
  readonly pressed?: boolean | undefined;
  readonly testId?: string | undefined;
  readonly onClick: () => void;
}) {
  return (
    <CaptionTipHost label={label}>
      <button
        type="button"
        className="fleet-caption-action"
        aria-label={name}
        aria-pressed={pressed}
        data-testid={testId}
        onClick={onClick}
      >
        <WorldIcon name={icon} size={14} tone="inherit" />
      </button>
    </CaptionTipHost>
  );
}

/** 제독, 사령관, 지휘관, 태스크포스 대화가 함께 쓰는 왼쪽 서랍. 유리와 너비만 월드의 것이고 안쪽은 콘솔의 대화다. */
export function WorldConversationDrawer({ deps, drawerRef, resize, label, tools, onClose, attributes, children, ...frame }: {
  readonly deps: TheWorldClientDeps;
  readonly drawerRef: RefObject<HTMLElement | null>;
  readonly resize: WorldDrawerResizeHandle;
  readonly label: string;
  readonly tools: ReactNode;
  readonly onClose: () => void;
  readonly attributes?: Readonly<Record<`data-${string}`, string | undefined>> | undefined;
  readonly children: ReactNode;
} & Omit<WorldConversationFrameProps, "language" | "tools" | "close" | "onClose" | "onPickFeed" | "children">) {
  const language = deps.commodore.language() ?? "en";
  const t = getWorldT(language);
  // 원탁과 사람 사이를 오가면 서랍 부품이 바뀐다. 앞 서랍이 아직 있으면 새로 미끄러져 들어오지 않는다.
  const [handover] = useState(() => document.querySelector(".the-world-drawer") !== null);
  return (
    <aside
      ref={drawerRef}
      data-handover={handover ? "" : undefined}
      style={resize.drawerStyle}
      className={`the-world-drawer is-chat-mode${resize.hasCustomWidth ? " has-custom-width" : ""}${resize.isResizing ? " is-resizing" : ""}`}
      role="dialog"
      aria-label={label}
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
      {...attributes}
    >
      {/* 오른쪽 경계를 끌거나 방향키로 넓힌다. 두 번 누르면 처음 너비로 돌아간다. */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t("theWorld.drawer.resizeAria")}
        aria-valuemin={resize.minWidth}
        aria-valuemax={resize.maxWidth}
        aria-valuenow={resize.currentWidth}
        title={t("theWorld.drawer.resizeTitle")}
        tabIndex={0}
        className={`the-world-drawer-resize-handle${resize.isResizing ? " is-active" : ""}`}
        onPointerDown={resize.startResize}
        onDoubleClick={(event) => {
          event.stopPropagation();
          resize.resetWidth();
        }}
        onKeyDown={resize.handleResizeKeyDown}
      />
      {resize.resizeWidth !== null ? (
        <div className="the-world-drawer-resize-readout" aria-hidden="true">{resize.resizeWidth}px</div>
      ) : null}
      {deps.renderConversationFrame({
        ...frame,
        language,
        tools,
        close: <DrawerTool icon="close" label={t("theWorld.panel.closeAria")} testId="world-drawer-close" onClick={onClose} />,
        onClose,
        onPickFeed: () => {
          onClose();
          activateChat();
        },
        children,
      })}
    </aside>
  );
}
