import fs from "node:fs";
import { z } from "zod";
import { createDurableJsonStore, writeAtomicSync } from "@fleet-console/infra";
import { MAX_SIDEBAR_SECTION_NAME, MAX_SIDEBAR_SECTIONS } from "@fleet-console/protocol/features/workbench/shared/sidebar";
import { sanitizeLayoutBook, type StoredWorkbenchLayout } from "@fleet-console/protocol/features/workbench/shared/conversation";
import {
  isUnifiedSidebarLayout, UNIFIED_SIDEBAR_HOME, UNIFIED_SIDEBAR_MAX_ROWS, type UnifiedSidebarLayout,
} from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";

/**
 * 화면 배치의 저장 모양(`workbench.json`). Console의 배치는 이 문서 하나가 전부이고 이 기능만 쓴다.
 *
 * 배치는 잃어도 일이 멈추지 않는다. 손상된 파일이나 항목은 정제기가 버리고 그 자리는 기본 배치로 다시 선다.
 */
export interface WorkbenchData {
  readonly version: 1;
  /** 함대의 왼쪽 목록. 이 Console의 행은 `consoleId`가 `"home"`이고, 다른 머신의 행도 함께 든다. */
  readonly fleetSidebar?: UnifiedSidebarLayout;
  /** 함대의 목록과 합치기 전에 이 Console의 행만 따로 두던 것. 처음 읽을 때 원문 그대로 사본에 남기고 없앤다. */
  readonly sidebar?: Readonly<Record<string, unknown>>;
  /** 대화 키 → 도구 칸 배치. */
  readonly conversations: Readonly<Record<string, StoredWorkbenchLayout>>;
}

export type WorkbenchStore = ReturnType<typeof createWorkbenchStore>;

export function createWorkbenchStore(file: () => string) {
  return createDurableJsonStore<WorkbenchData>({ filePath: file, sanitize: sanitizeWorkbenchData, sensitivity: "sensitive" });
}

export const EMPTY_FLEET_SIDEBAR: UnifiedSidebarLayout = { v: 1, seeded: true, sections: [], membership: [], order: [], unsectionedCollapsed: false };

const uuid = z.string().uuid();
/** 제어 문자는 배치의 이름 검사가 거절하므로 먼저 뺀다. */
export const sectionNameSchema = z.string().transform((name) => name.replace(/[\u0000-\u001f\u007f]/gu, "")).pipe(z.string().trim().min(1).max(MAX_SIDEBAR_SECTION_NAME));
const oldSectionsSchema = z.object({
  sections: z.array(z.object({ id: uuid, name: sectionNameSchema, collapsed: z.boolean() })).max(MAX_SIDEBAR_SECTIONS),
  membership: z.record(uuid, uuid), unsectionedCollapsed: z.boolean(),
});

export function sanitizeWorkbenchData(value: unknown): WorkbenchData {
  const record = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const current = record.version === 1 ? record : {};
  return {
    version: 1,
    ...(isUnifiedSidebarLayout(current.fleetSidebar) ? { fleetSidebar: current.fleetSidebar } : {}),
    ...(current.sidebar && typeof current.sidebar === "object" && !Array.isArray(current.sidebar) ? { sidebar: current.sidebar as Record<string, unknown> } : {}),
    conversations: sanitizeLayoutBook(current.conversations),
  };
}

/** 합치기 전의 목록을 함대의 배치로 읽는다. 단체방도 id만 적혀 있던 때라, 행의 종류는 읽는 쪽이 맞춘다. */
export function layoutOfOldSidebar(sidebar: Readonly<Record<string, unknown>>): UnifiedSidebarLayout {
  const parsed = oldSectionsSchema.safeParse(sidebar).data;
  const sections = (parsed?.sections ?? []).filter((section, index, all) => all.findIndex((other) => other.id === section.id) === index);
  const known = new Set(sections.map((section) => section.id));
  const placed = Object.entries(parsed?.membership ?? {}).filter(([, sectionId]) => known.has(sectionId));
  const listed = Array.isArray(sidebar.order) ? sidebar.order.filter((id): id is string => uuid.safeParse(id).success) : [];
  const ids = [...new Set([...listed, ...placed.map(([id]) => id)])].slice(0, UNIFIED_SIDEBAR_MAX_ROWS);
  const row = (commodoreId: string) => ({ consoleId: UNIFIED_SIDEBAR_HOME, commodoreId });
  return {
    v: 1, seeded: true, sections, order: ids.map(row), unsectionedCollapsed: parsed?.unsectionedCollapsed ?? false,
    membership: placed.filter(([id]) => ids.includes(id)).map(([id, sectionId]) => ({ ...row(id), sectionId })),
  };
}

/** 예전 버전으로 되돌린 사람이 옛 목록을 찾을 수 있게 한 번만 남긴다. 코드는 이 파일을 다시 읽지 않는다. */
export function keepOldSidebar(sidebar: Readonly<Record<string, unknown>>, from: string, to: string): void {
  if (fs.existsSync(to)) return;
  writeAtomicSync(to, `${JSON.stringify({ version: 1, sidebar }, null, 2)}\n`, { mode: fs.statSync(from).mode & 0o777 });
}
