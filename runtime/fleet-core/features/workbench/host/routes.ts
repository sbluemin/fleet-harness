import type http from "node:http";
import { z } from "zod";
import type { ApiCatalogEntry } from "@fleet-console/infra/http/catalog";
import type { HttpPort, HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import { CONVERSATION_WORKBENCH_API_PATH, sanitizeWorkbenchWrite } from "@fleet-console/protocol/features/workbench/shared/conversation";
import { isUnifiedSidebarLayout } from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";
import { SIDEBAR_API_PATH, SIDEBAR_ORDER_API_PATH, type SidebarCommand, type SidebarLayout } from "@fleet-console/protocol/features/workbench/shared/sidebar";

import { WorkbenchError, type SidebarRows, type Workbench } from "./index.js";
import { sectionNameSchema } from "./store.js";

const uuid = z.string().uuid();
const sidebarCommandSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("create"), name: sectionNameSchema, afterId: uuid.optional(), rowId: uuid.optional() }).strict(),
  z.object({ op: z.literal("rename"), sectionId: uuid, name: sectionNameSchema }).strict(),
  z.object({ op: z.literal("reorder"), sectionId: uuid, direction: z.enum(["up", "down"]) }).strict(),
  z.object({ op: z.literal("collapse"), sectionId: uuid.nullable(), collapsed: z.boolean() }).strict(),
  z.object({ op: z.literal("delete"), sectionId: uuid, confirm: z.literal(true) }).strict(),
  z.object({ op: z.literal("move"), rowId: uuid, sectionId: uuid.nullable(), targetId: uuid.optional(), after: z.boolean().optional() }).strict(),
]) satisfies z.ZodType<SidebarCommand>;
/** 요청의 필드 이름은 옛 앱도 쓴다. 단체방의 id도 함께 실린다. */
const orderSchema = z.object({ commodoreIds: z.array(z.string().min(1).max(128)) }).strict();

export const WORKBENCH_API_CATALOG: readonly ApiCatalogEntry[] = [
  { method: "GET", path: CONVERSATION_WORKBENCH_API_PATH, summary: "Read the saved tool split layout of each conversation.", category: "Workbench", gate: "loopback", transport: "http" },
  { method: "PUT", path: CONVERSATION_WORKBENCH_API_PATH, summary: "Save or clear one conversation's tool split layout.", category: "Workbench", gate: "origin-write", transport: "http" },
  { method: "POST", path: SIDEBAR_API_PATH, summary: "Manage shared sidebar sections without changing Commodore ownership.", category: "Workbench", gate: "origin-write", transport: "http" },
  { method: "POST", path: SIDEBAR_ORDER_API_PATH, summary: "Save the display order of sidebar rows (Commodores and TaskForces).", category: "Workbench", gate: "origin-write", transport: "http" },
];

export interface WorkbenchRouteDeps {
  readonly workbench: Workbench;
  readonly rows: SidebarRows;
  /** 왼쪽 목록의 지금 모습. 배치를 바꾼 응답은 이것을 함께 싣는다. */
  readonly snapshot: () => { readonly commodores: readonly unknown[]; readonly order: readonly string[]; readonly sidebarLayout: SidebarLayout };
  /** 지워졌거나 지우는 중인 사령관의 대화는 배치를 새로 만들지 않는다. */
  readonly canWriteConversation: (key: string) => boolean;
  /** 행의 주인이 던진 거절을 그 기능의 응답으로 옮긴다. */
  readonly describeRowError: (error: unknown) => { readonly status: number; readonly body: unknown } | null;
  readonly http: Pick<HttpPort, "readJsonBody" | "writeJson">;
  readonly security: Pick<HttpSecurityPort, "isTerminalAuthorized">;
}

export function createWorkbenchRoutes(deps: WorkbenchRouteDeps): Readonly<Record<string, RouteHandler>> {
  const { workbench, rows, http: { readJsonBody, writeJson } } = deps;

  const command = <T>(schema: z.ZodType<T>, run: (value: T) => unknown): RouteHandler => async ({ req, res }) => {
    if (req.method !== "POST") { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!deps.security.isTerminalAuthorized(req)) { writeJson(res, 401, { error: "unauthorized" }); return true; }
    const parsed = schema.safeParse(await readJsonBody<unknown>(req) ?? {});
    if (!parsed.success) { writeJson(res, 400, { error: "invalid_request" }); return true; }
    try { writeJson(res, 200, run(parsed.data)); } catch (error) {
      const refused = error instanceof WorkbenchError ? { status: 400, body: { error: error.code } } : deps.describeRowError(error);
      writeJson(res, refused?.status ?? 500, refused?.body ?? { error: "workbench_failed" });
    }
    return true;
  };

  const conversations: RouteHandler = async ({ req, res }) => {
    if (req.method === "GET") { writeJson(res, 200, { layouts: workbench.conversations.read() }); return true; }
    if (req.method !== "PUT") { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!deps.security.isTerminalAuthorized(req)) { writeJson(res, 401, { error: "unauthorized" }); return true; }
    if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) { writeJson(res, 415, { error: "unsupported_media_type" }); return true; }
    const write = sanitizeWorkbenchWrite(await readJsonBody<unknown>(req));
    if (!write) { writeJson(res, 400, { error: "invalid_workbench_write" }); return true; }
    if (write.layout !== null && !deps.canWriteConversation(write.key)) { writeJson(res, 404, { error: "workbench_owner_unavailable" }); return true; }
    workbench.conversations.write(write);
    // 응답은 짧게. 쓴 쪽은 자기 상태를 이미 들고 있다.
    writeJson(res, 200, { ok: true });
    return true;
  };

  return {
    [CONVERSATION_WORKBENCH_API_PATH]: conversations,
    [SIDEBAR_API_PATH]: command(sidebarCommandSchema, (value) => ({ ...workbench.sidebar.update(value, rows), ...deps.snapshot() })),
    [SIDEBAR_ORDER_API_PATH]: command(orderSchema, ({ commodoreIds }) => {
      workbench.sidebar.reorder(commodoreIds, rows);
      const { commodores, order } = deps.snapshot();
      return { commodores, order };
    }),
  };
}

/**
 * 보는 컴퓨터의 함대 배치. 집 Console의 루프백 리스너에서만 답한다. 원격 문서가 자기 origin으로 쓰면 그 머신의
 * 배치가 되므로 원격 리스너에는 없는 경로이고, 그래서 경로 등록이 아니라 루프백 라우팅이 부른다.
 */
export function createFleetSidebarHandler(deps: Pick<WorkbenchRouteDeps, "workbench" | "http" | "security">) {
  const { workbench, http: { readJsonBody, writeJson } } = deps;
  return async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    if (!deps.security.isTerminalAuthorized(req)) { writeJson(res, 401, { error: "unauthorized" }); return; }
    if (req.method === "GET" || req.method === "HEAD") {
      res.setHeader("Cache-Control", "no-store");
      writeJson(res, 200, { v: 1, layout: workbench.fleetSidebar.read() });
      return;
    }
    if (req.method !== "POST") { writeJson(res, 405, { error: "method_not_allowed" }); return; }
    const layout = (await readJsonBody<{ layout?: unknown }>(req))?.layout;
    if (!isUnifiedSidebarLayout(layout)) { writeJson(res, 400, { error: "invalid_request" }); return; }
    workbench.fleetSidebar.save(layout);
    res.setHeader("Cache-Control", "no-store");
    writeJson(res, 200, { v: 1, layout });
  };
}
