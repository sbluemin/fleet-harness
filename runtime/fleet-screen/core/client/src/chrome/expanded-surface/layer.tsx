import { useCallback, useMemo, useRef, type ReactNode } from "react";
import type { ExpandedSurfaceContext, ExpandedSurfaceDescriptor } from "../../../../../features/workspace/shared/expanded-surface.js";
import type { ConsoleLocale } from "@fleet-console/i18n";
import type { ConversationToolScope } from "../../../../../features/workspace/shared/pane.js";
import { resolveLocalizedText } from "@fleet-console/i18n/translate";

import { openOtherSurfaceLink } from "../../../../../features/browser/client/global-link.js";
import { useT } from "../../i18n/index.js";
import { createHostCapabilities } from "../../integration/feature-capabilities.js";
import { getState } from "../../integration/store.js";
import type { ExpandedSurfaceInstance } from "./store.js";

/*
 * 대화 화면에서 확대 표면은 대화별 도구 작업대의 칸으로 선다(features/workspace/client/conversation/workbench).
 * 이 모듈은 표면 문맥 구성과 경계 보조 컴포넌트만 제공한다.
 */

/** 표면 본문이 받는 컨텍스트 — 닫기·포커스·주소 갈아타기 핸들을 ref로 안정화해 넘긴다. */
export function useExpandedSurfaceContext({
  instance,
  index,
  paneCount,
  paneWidth,
  focused,
  theaterId,
  commodoreId,
  theme,
  language,
  capabilities,
  onReportMinimum,
  close,
  focus,
  replaceParams,
  conversation,
}: {
  readonly instance: ExpandedSurfaceInstance;
  readonly index: number;
  readonly paneCount: number;
  readonly paneWidth: number;
  readonly focused: boolean;
  readonly theaterId: string | null;
  readonly commodoreId?: string | null | undefined;
  readonly theme: ReturnType<typeof getState>["activeTheme"];
  readonly language: ConsoleLocale;
  readonly capabilities: ReturnType<typeof createHostCapabilities>;
  readonly onReportMinimum: (id: string, px: number | null) => void;
  readonly close: () => void;
  readonly focus: () => void;
  readonly replaceParams: (next: Readonly<Record<string, string>>) => void;
  /** 표면이 놓인 대화 — 대화의 도구 칸에서만 싣는다. */
  readonly conversation?: ConversationToolScope | undefined;
}): ExpandedSurfaceContext {
  const sideBarVisible = true;
  const reportMinPaneWidth = useCallback((px: number | null) => onReportMinimum(instance.instanceId, px), [instance.instanceId, onReportMinimum]);
  const closeRef = useRef(close);
  closeRef.current = close;
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const replaceRef = useRef(replaceParams);
  replaceRef.current = replaceParams;
  return useMemo<ExpandedSurfaceContext>(() => ({
    surfaceId: instance.surfaceId,
    instanceId: instance.instanceId,
    params: instance.params,
    paneIndex: index,
    paneCount,
    paneWidth,
    reportMinPaneWidth,
    // 옛 이름도 같은 값으로 함께 싣는다 — 이름이 바뀌었다고 이미 배포된 본문이 폭을
    // 잃으면 개명이 곧 고장이 된다.
    slotIndex: index,
    slotCount: paneCount,
    slotWidth: paneWidth,
    focused,
    theaterId,
    commodoreId,
    navigate: capabilities.navigate,
    rail: capabilities.rail,
    consoleState: capabilities.consoleState,
    notifications: capabilities.notifications,
    api: capabilities.api,
    lifecycle: capabilities.lifecycle,
    preferences: capabilities.preferences,
    language,
    theme,
    sideBarVisible,
    ...(conversation === undefined ? {} : { conversation }),
    // 확대 표면의 http(s) 링크를 여는 길 — bubble 라우터가 닿지 않는 자리에서 명시 호출한다.
    openLink: (url, options) => openOtherSurfaceLink(url, options?.gesture ?? "click"),
    close: () => closeRef.current(),
    focus: () => focusRef.current(),
    replaceParams: (next) => replaceRef.current(next),
  }), [reportMinPaneWidth, capabilities, commodoreId, conversation, focused, index, instance.instanceId, instance.params, instance.surfaceId, language, paneCount, paneWidth, sideBarVisible, theaterId, theme]);
}

/**
 * 표면을 기여하던 플러그인이 사라졌는데 페인은 남은 경우. 조용히 빈 칸을 두면
 * 사용자는 콘솔이 깨진 줄 안다 — 무엇이 없어졌는지 말하고 닫을 길을 준다.
 */
export function MissingSurface({ surfaceId }: { readonly surfaceId: string }) {
  const t = useT();
  return (
    <div className="expanded-surface-missing">
      <p>{t("chrome.expandedSurface.missing")}</p>
      <code>{surfaceId}</code>
    </div>
  );
}

/**
 * 플러그인 콜백은 경계 **아래에서** 불려야 한다.
 *
 * `<FeatureErrorBoundary>{descriptor.render(ctx)}</FeatureErrorBoundary>`는 그렇지 않다 —
 * 자식은 부모의 렌더 중에 평가되므로, 던지는 순간 경계는 아직 트리에 없고 예외는 그대로
 * 위로 올라가 ObjectiveRecords 화면을 통째로 무너뜨린다. 한 칸 아래 컴포넌트로 미뤄야 잡힌다.
 */
export function SurfacePanePart({
  render,
  context,
}: {
  readonly render: (ctx: ExpandedSurfaceContext) => ReactNode;
  readonly context: ExpandedSurfaceContext;
}) {
  return <>{render(context)}</>;
}

export function safeExpandedSurfaceTitle(
  descriptor: ExpandedSurfaceDescriptor | undefined,
  context: ExpandedSurfaceContext,
  language: ConsoleLocale,
  fallback: string,
): string {
  if (!descriptor) return fallback;
  try {
    return resolveLocalizedText(descriptor.title(context), language);
  } catch {
    // 이름을 못 대는 표면이라도 페인은 서 있어야 한다 — 사용자는 닫기라도 누를 수 있어야 한다.
    return fallback;
  }
}
