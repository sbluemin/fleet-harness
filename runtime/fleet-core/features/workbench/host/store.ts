import { z } from "zod";
import { createDurableJsonStore } from "@fleet-console/infra";
import {
  EMPTY_SIDEBAR_LAYOUT, MAX_SIDEBAR_SECTION_NAME, MAX_SIDEBAR_SECTIONS, type SidebarLayout, type SidebarSection,
} from "@fleet-console/protocol/features/workbench/shared/sidebar";
import { sanitizeLayoutBook, type StoredWorkbenchLayout } from "@fleet-console/protocol/features/workbench/shared/conversation";
import { isUnifiedSidebarLayout, type UnifiedSidebarLayout } from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";

/**
 * 화면 배치의 저장 모양(`workbench.json`). Console의 배치는 이 문서 하나가 전부이고 이 기능만 쓴다.
 *
 * 배치는 잃어도 일이 멈추지 않는다. 손상된 파일이나 항목은 정제기가 버리고 그 자리는 기본 배치로 다시 선다.
 */
export interface WorkbenchData {
  readonly version: 1;
  /** 왼쪽 목록. `order`와 `membership`은 사령관과 단체방의 행 id를 함께 든다. */
  readonly sidebar: SidebarLayout & { readonly order: readonly string[] };
  /** 이 컴퓨터에서 보는 함대 전체의 왼쪽 목록. 다른 머신의 섹션은 바꾸지 않는다. */
  readonly fleetSidebar?: UnifiedSidebarLayout;
  /** 대화 키 → 도구 칸 배치. */
  readonly conversations: Readonly<Record<string, StoredWorkbenchLayout>>;
}

export type WorkbenchStore = ReturnType<typeof createWorkbenchStore>;

export function createWorkbenchStore(file: () => string) {
  return createDurableJsonStore<WorkbenchData>({ filePath: file, sanitize: sanitizeWorkbenchData, sensitivity: "sensitive" });
}

const uuid = z.string().uuid();
export const sectionNameSchema = z.string().trim().min(1).max(MAX_SIDEBAR_SECTION_NAME);
const sectionSchema = z.object({ id: uuid, name: sectionNameSchema, collapsed: z.boolean() }).strict() satisfies z.ZodType<SidebarSection>;
const sectionsSchema = z.object({
  sections: z.array(sectionSchema).max(MAX_SIDEBAR_SECTIONS), membership: z.record(uuid, uuid), unsectionedCollapsed: z.boolean(),
}) satisfies z.ZodType<SidebarLayout>;
const orderSchema = z.array(z.unknown()).transform((ids) => ids.filter((id): id is string => uuid.safeParse(id).success));

export function sanitizeWorkbenchData(value: unknown): WorkbenchData {
  const record = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const current = record.version === 1 ? record : {};
  const sidebar = current.sidebar && typeof current.sidebar === "object" ? current.sidebar as Record<string, unknown> : {};
  return {
    version: 1,
    sidebar: { order: orderSchema.safeParse(sidebar.order).data ?? [], ...sanitizeSections(sidebar) },
    ...(isUnifiedSidebarLayout(current.fleetSidebar) ? { fleetSidebar: current.fleetSidebar } : {}),
    conversations: sanitizeLayoutBook(current.conversations),
  };
}

function sanitizeSections(value: unknown): SidebarLayout {
  const parsed = sectionsSchema.safeParse(value);
  if (!parsed.success) return EMPTY_SIDEBAR_LAYOUT;
  const { membership, unsectionedCollapsed } = parsed.data;
  const sections = parsed.data.sections.filter((section, index, all) => all.findIndex((other) => other.id === section.id) === index);
  const known = new Set(sections.map((section) => section.id));
  return { sections, membership: Object.fromEntries(Object.entries(membership).filter(([, sectionId]) => known.has(sectionId))), unsectionedCollapsed };
}
