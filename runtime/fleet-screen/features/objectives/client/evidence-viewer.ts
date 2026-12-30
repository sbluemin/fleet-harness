import { createElement, useLayoutEffect, useSyncExternalStore, type ReactNode } from "react";
import type { ConsoleLocale } from "@fleet-console/i18n";
import type { SharedFolderEntry } from "@fleet-console/protocol/features/objectives/shared/shared-folder";
import { missionTitle, type Objective, type ObjectiveResult } from "@fleet-console/protocol/features/objectives/shared/types";
import {
  getUnifiedViewerState, openUnifiedViewer, resetUnifiedViewer, updateUnifiedViewerItems, type UnifiedViewerItem,
} from "../../../core/client/src/chrome/media-viewer/unified-media-viewer-store.js";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { ServerScope } from "../../../core/client/src/runtime/server-scope.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { attachmentFileUrl, resultFileUrl, sealedVideoUrl, sharedFileUrl } from "./file-urls.js";
import { getT } from "./i18n/index.js";
import { findAnyObjective, subscribeObjectiveOrFinished } from "./objectives-state.js";
import {
  absolute, bytesLabel, EvidenceTextContent, fileExtBadge, groupSharedFolderEntries, PrRow, safeExternalResultUrl,
  SharedFileTextContent, sharedFolderPreviewable, useNow,
} from "./result-content.js";
import { useSharedFolder } from "./shared-folder-count.js";
import "./evidence-viewer.css";

export interface EvidenceViewerCallbacks {
  readonly onSelectResult?: (resultId: string) => void;
  readonly onSelectShared?: (path: string) => void;
  readonly onSelectAttachment?: (attachmentId: string) => void;
  readonly onClose?: () => void;
  /** 목표가 사는 머신. 생략하면 화면의 서버다. */
  readonly server?: ServerStore | null | undefined;
}

type Source =
  | { context: "evidence"; id: string }
  | { context: "shared-folder"; id: string; entries: readonly SharedFolderEntry[] }
  | { context: "attachment"; id: string };

type MediaUrl = (path: string) => string;

function ExternalResult({ result, language }: { result: Exclude<ObjectiveResult, { kind: "evidence" }>; language: ConsoleLocale }) {
  const t = getT(language);
  const now = useNow();
  if (result.kind === "pr") return createElement(PrRow, { result, t, language, now, missionTag: "" });
  const url = safeExternalResultUrl(result.url);
  return createElement("div", { className: "objectives-viewer-artifact" },
    createElement("b", null, result.label ?? t("objectives.results.artifact.untitled")),
    result.note && createElement("p", null, result.note),
    createElement("p", null, t("objectives.results.artifact.notice")),
    url ? createElement("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, t("objectives.results.artifact.newTab"), " ↗") : result.url,
  );
}

/** 뷰어에 선 글의 여백과 글줄은 이 층에만 준다. 뷰어 안쪽 구조에 기대지 않는다. */
const viewerText = (children: ReactNode) => createElement("div", { className: "objectives-viewer-text" }, children);

function resultItems(objective: Objective, language: ConsoleLocale, mediaUrl: MediaUrl, server: ServerStore | null): UnifiedViewerItem[] {
  const t = getT(language);
  const groups = objective.missions.map((mission, index) => ({
    label: `${index + 1} · ${missionTitle(mission)}`,
    results: objective.results.filter((result) => result.sourceMissionId === mission.id),
  }));
  groups.push({ label: t("objectives.results.loose"), results: objective.results.filter((result) => !objective.missions.some((m) => m.id === result.sourceMissionId)) });
  const videos = objective.criteria.flatMap((criterion, index) => (criterion.seal?.videos ?? []).map((video): UnifiedViewerItem => ({
    kind: "video", id: video.id, title: video.label ?? video.name, groupLabel: `${index + 1} · ${criterion.text}`,
    src: mediaUrl(sealedVideoUrl(objective.id, video.id)), downloadUrl: mediaUrl(sealedVideoUrl(objective.id, video.id, true)), downloadName: video.name,
    subtitle: [video.label && video.name, bytesLabel(video.bytes), absolute(video.capturedAt, language)].filter(Boolean).join(" · "),
  })));
  return groups.flatMap(({ label: groupLabel, results }) => results.map((result): UnifiedViewerItem => {
    const { id } = result;
    if (result.kind !== "evidence") {
      const title = result.label ?? (result.kind === "pr" ? result.observation.title ?? `${result.owner}/${result.repo} #${result.number}` : t("objectives.results.artifact.untitled"));
      return { kind: "external", id, title, groupLabel, badge: result.kind === "pr" ? "PR" : "Artifact", renderBody: () => createElement(ExternalResult, { result, language }) };
    }
    const src = resultFileUrl(objective.id, result);
    const downloadUrl = mediaUrl(src);
    const { name, bytes, capturedAt, width, height } = result;
    const common = {
      id, groupLabel, title: result.label ?? name, badge: t("objectives.results.title"), bytes, capturedAt, downloadUrl, downloadName: name,
      ...(result.note ? { note: result.note } : {}),
      subtitle: [result.label && name, bytesLabel(bytes), width && height && `${width}×${height}`, absolute(capturedAt, language)].filter(Boolean).join(" · "),
    };
    // Fetchers take raw API paths. Only DOM src/href values pass through mediaUrl.
    if (result.mediaType === "text/plain") return {
      ...common, kind: "text", renderContent: (onText) => createElement(ServerScope, { server, children: viewerText(createElement(EvidenceTextContent, { key: result.evidenceId, src, name, t, onText })) }),
    };
    return { ...common, kind: "image", src: downloadUrl };
  })).concat(videos);
}

function sharedItems(objectiveId: string, entries: readonly SharedFolderEntry[], truncated: boolean, language: ConsoleLocale, mediaUrl: MediaUrl, server: ServerStore | null): UnifiedViewerItem[] {
  const t = getT(language);
  return groupSharedFolderEntries(entries).flatMap((group) => group.entries.map((entry): UnifiedViewerItem => {
    const { path, bytes, modifiedAt } = entry;
    const title = path.split("/").at(-1) ?? path;
    const common = {
      id: path, path, title, bytes, groupLabel: t(`objectives.shared.group.${group.id}`),
      downloadUrl: mediaUrl(sharedFileUrl(objectiveId, path, true)),
      subtitle: [bytesLabel(bytes), absolute(modifiedAt, language), truncated && t("objectives.shared.truncated")].filter(Boolean).join(" · "),
    };
    if (!sharedFolderPreviewable(entry)) return { ...common, kind: "error", badge: fileExtBadge(title), message: t("objectives.shared.noPreview") };
    if (entry.kind === "image") return { ...common, kind: "image", src: mediaUrl(sharedFileUrl(objectiveId, path)) };
    return {
      ...common, kind: "text", badge: fileExtBadge(title),
      renderContent: (onText) => createElement(ServerScope, { server, children: viewerText(createElement(SharedFileTextContent, { t, objectiveId, entry, onText })) }),
    };
  }));
}

/** Follow the originating board, not whichever rail or chat is currently selected. */
function EvidenceSource({ objectiveId, source, language, onSelect }: {
  objectiveId: string; source: Source; language: ConsoleLocale; onSelect: (item: UnifiedViewerItem) => void;
}) {
  const activeServer = useOptionalActiveServerStore() ?? getActiveServer();
  const objective = useSyncExternalStore(subscribeObjectiveOrFinished, () => findAnyObjective(objectiveId, activeServer), () => null);
  const shared = source.context === "shared-folder" || (source.context === "evidence" && !source.id && !objective?.results.length);
  const { list, failed } = useSharedFolder(objective, shared);
  useLayoutEffect(() => {
    const state = getUnifiedViewerState();
    if (!state || state.onSelect !== onSelect) return;
    const mediaUrl = (path: string) => activeServer?.mediaUrl(path) ?? path;
    const t = getT(language);
    let items: UnifiedViewerItem[] = [];
    let message = t("objectives.results.window.empty");
    if (objective && shared) {
      const entries = list?.entries ?? (source.context === "shared-folder" ? source.entries : []);
      if (!failed) items = sharedItems(objectiveId, entries, list?.truncated ?? false, language, mediaUrl, activeServer);
      message = t(failed ? "objectives.shared.failed" : !list ? "objectives.results.loading" : "objectives.shared.empty");
    } else if (objective && source.context === "attachment") {
      items = objective.attachments.map(({ id, n, name, bytes, width, height }) => {
        const src = mediaUrl(attachmentFileUrl(objectiveId, id));
        return {
          kind: "image", id, src, title: name, downloadUrl: src, badge: t("objectives.att.label", { n }),
          subtitle: [bytesLabel(bytes), width && height && `${width}×${height}`].filter(Boolean).join(" · "),
        };
      });
    } else if (objective) {
      items = resultItems(objective, language, mediaUrl, activeServer);
    }
    if (!items.length) items = [{ kind: "error", id: "", title: objective?.title ?? t("objectives.results.title"), message }];
    const previous = state.items[state.activeIndex]?.id;
    const index = items.findIndex(({ id }) => id === (previous || source.id));
    // Keep the current id through reorderings. If removed, commit the nearest surviving neighbour.
    const next = index >= 0 ? index : Math.min(state.activeIndex, items.length - 1);
    updateUnifiedViewerItems(items, next);
    if (items[next]!.id && (previous ?? source.id) !== items[next]!.id) onSelect(items[next]!);
  }, [objective, objectiveId, language, source, activeServer, shared, list, failed, onSelect]);
  return null;
}

function openSource(objectiveId: string, source: Source, opener: HTMLElement | null, callbacks?: EvidenceViewerCallbacks) {
  const onSelect = (item: UnifiedViewerItem) => {
    if (source.context === "attachment") callbacks?.onSelectAttachment?.(item.id);
    else if (source.context === "shared-folder" || "path" in item && item.path) callbacks?.onSelectShared?.(item.id);
    else callbacks?.onSelectResult?.(item.id);
  };
  // 뷰어는 화면 맨 바깥에 선다. 본문도 그 목표가 사는 머신에서 읽게 감싼다.
  const scoped = (children: ReactNode) => createElement(ServerScope, { server: callbacks?.server ?? null, children });
  openUnifiedViewer({
    context: source.context, sourceId: objectiveId, opener, items: [], onSelect,
    ...(callbacks?.onClose ? { onClose: callbacks.onClose } : {}),
    renderSource: (language) => scoped(createElement(EvidenceSource, { key: objectiveId, objectiveId, source, language, onSelect })),
  });
}

export function openResultViewer(objectiveId: string, resultId = "", opener: HTMLElement | null = null, callbacks?: EvidenceViewerCallbacks): void {
  openSource(objectiveId, { context: "evidence", id: resultId }, opener, callbacks);
}

export function openSharedFolderViewer(objectiveId: string, entries: readonly SharedFolderEntry[], path: string, opener: HTMLElement | null = null, callbacks?: EvidenceViewerCallbacks): void {
  openSource(objectiveId, { context: "shared-folder", id: path, entries }, opener, callbacks);
}

export function openAttachmentViewer(objectiveId: string, attachmentId: string, opener: HTMLElement | null = null, callbacks?: EvidenceViewerCallbacks): void {
  openSource(objectiveId, { context: "attachment", id: attachmentId }, opener, callbacks);
}

export function resetEvidenceViewer(): void {
  const context = getUnifiedViewerState()?.context;
  if (context === "evidence" || context === "shared-folder" || context === "attachment") {
    resetUnifiedViewer();
  }
}
