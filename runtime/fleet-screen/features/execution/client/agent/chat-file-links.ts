import type { RenderMarkdownOptions } from "@fleet-console/markdown/core";
import { parseFileRef, isAbsolute } from "@fleet-console/markdown/file-ref";
import type { MarkdownLinkActivation } from "@fleet-console/markdown/link-activation";
import type { ClientNavigateCapability, FilePreview } from "../../../workbench/shared/navigation.js";

import type { CommodoreFileTarget } from "../../shared/chat-renderer.js";

export interface FileFeedback {
  readonly path: string;
  readonly line?: number;
  readonly column?: number;
  readonly content: FilePreview | "unsupported" | "notFound" | "outsideTheater" | "ambiguous" | "failed" | "tooLarge" | "localOnly";
}

const resolveLink: NonNullable<RenderMarkdownOptions["resolveLink"]> = (href) => {
  if (href.startsWith("#") || href.startsWith("?") || href.startsWith("//")) return null;
  let decoded: string;
  try { decoded = decodeURIComponent(href); } catch { return null; }
  const ref = parseFileRef(decoded);
  if (!ref) return null;
  return { kind: "file", data: {
    path: ref.path,
    pathKind: isAbsolute(ref) ? "absolute" : "theater-relative",
    ...(ref.line === undefined ? {} : { line: String(ref.line) }),
    ...(ref.column === undefined ? {} : { column: String(ref.column) }),
  } };
};

type ObjectiveFileTarget = {
  readonly theaterId: string;
  readonly objectiveId: string;
  readonly navigate: ClientNavigateCapability;
};

export function createChatFileLinkPorts(target: ObjectiveFileTarget | CommodoreFileTarget, show: (feedback: FileFeedback | null) => void): {
  readonly resolveLink: NonNullable<RenderMarkdownOptions["resolveLink"]>;
  readonly onActivate: MarkdownLinkActivation;
} {
  return {
    resolveLink,
    onActivate: (kind, data, event) => {
      if (kind !== "file" || !data.path) return;
      // 포인터가 링크에 포커스를 주지 않는 브라우저에서도 미리보기의 복귀점을 남긴다.
      const rawTarget = event.target as { readonly nodeType?: unknown; readonly parentElement?: Element | null } | null;
      const element = rawTarget && typeof rawTarget === "object"
        ? (rawTarget.nodeType === 1 ? (rawTarget as unknown as Element) : typeof rawTarget.nodeType === "number" ? rawTarget.parentElement ?? null : null)
        : null;
      element?.closest<HTMLElement>("a[data-md-link-kind]")?.focus({ preventScroll: true });
      show(null);
      const location = {
        path: data.path,
        ...(data.line === undefined ? {} : { line: Number(data.line) }),
        ...(data.column === undefined ? {} : { column: Number(data.column) }),
      };
      const report = (content: FileFeedback["content"]) => show({ ...location, content });
      // 사령관의 첫 Theater나 방의 다른 참여자로 대체하지 않는다. 절대 경로도 소유 경계가 필요하다.
      const theaters = "theaters" in target ? target.theaters() : undefined;
      const theaterId = "theaterId" in target ? target.theaterId
        : theaters?.length === 1 && theaters[0]?.status === "available" ? theaters[0].theaterId : null;
      if (!theaterId && !(data.pathKind === "absolute" && theaters?.some(row => row.status === "available"))) {
        return report("ambiguous");
      }
      void target.navigate.openFile({
        ...(theaterId ? { theaterId } : {}),
        ...("commodoreId" in target ? { commodoreId: target.commodoreId } : { objectiveId: target.objectiveId }),
        ...location,
        pathKind: data.pathKind === "absolute" ? "absolute" : "theater-relative",
        source: "agent-chat",
      }, event).then((result) => {
        if (result.ok) {
          if (result.preview) report(result.preview);
          return;
        }
        switch (result.reason) {
          case "not_found": return report("notFound");
          case "outside_theater": return report("outsideTheater");
          case "too_large": return report("tooLarge");
          case "local_only": return report("localOnly");
          default: return report("unsupported");
        }
      }).catch(() => report("failed"));
    },
  };
}
