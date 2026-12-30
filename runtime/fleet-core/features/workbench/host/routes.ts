import type http from "node:http";
import { z } from "zod";
import type { ApiCatalogEntry } from "@fleet-console/infra/http/catalog";
import type { HttpPort, HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import { CONVERSATION_WORKBENCH_API_PATH, sanitizeWorkbenchWrite } from "@fleet-console/protocol/features/workbench/shared/conversation";
import { FLEET_SIDEBAR_PATH, fleetSidebarPlacement, isUnifiedSidebarLayout, UNIFIED_SIDEBAR_PATH } from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";
import { SIDEBAR_API_PATH, SIDEBAR_ORDER_API_PATH, type SidebarCommand, type SidebarLayout } from "@fleet-console/protocol/features/workbench/shared/sidebar";

import { sidebarRevision, WorkbenchError, type SidebarRows, type Workbench } from "./index.js";
import { sectionNameSchema } from "./store.js";

const uuid = z.string().uuid();
/** 섹션 id는 배치를 만든 화면이 정한다. 있는 섹션인지는 배치가 판정한다. */
const sectionId = z.string().min(1).max(128);
const commandSchema = (rowId: z.ZodType<string>) => z.discriminatedUnion("op", [
  z.object({ op: z.literal("create"), name: sectionNameSchema, afterId: sectionId.optional(), rowId: rowId.optional() }).strict(),
  z.object({ op: z.literal("rename"), sectionId, name: sectionNameSchema }).strict(),
  z.object({ op: z.literal("reorder"), sectionId, direction: z.enum(["up", "down"]) }).strict(),
  z.object({ op: z.literal("collapse"), sectionId: sectionId.nullable(), collapsed: z.boolean() }).strict(),
  z.object({ op: z.literal("delete"), sectionId, confirm: z.literal(true) }).strict(),
  z.object({ op: z.literal("move"), rowId, sectionId: sectionId.nullable(), targetId: rowId.optional(), after: z.boolean().optional() }).strict(),
]) satisfies z.ZodType<SidebarCommand, unknown>;
const ownCommandSchema = commandSchema(uuid);
/** 함대의 행은 배치에 적힌 이름 그대로 온다. 배치에 없는 이름은 거절한다. */
const fleetCommandSchema = z.object({ command: commandSchema(z.string().min(1).max(128)) }).strict();
/** 요청의 필드 이름은 옛 앱도 쓴다. 단체방의 id도 함께 실린다. */
const orderSchema = z.object({ commodoreIds: z.array(z.string().min(1).max(128)) }).strict();

export const WORKBENCH_API_CATALOG: readonly ApiCatalogEntry[] = [
  { method: "GET", path: CONVERSATION_WORKBENCH_API_PATH, summary: "Read the saved tool split layout of each conversation.", category: "Workbench", gate: "loopback", transport: "http" },
  { method: "PUT", path: CONVERSATION_WORKBENCH_API_PATH, summary: "Save or clear one conversation's tool split layout.", category: "Workbench", gate: "origin-write", transport: "http" },
  { method: "GET", path: UNIFIED_SIDEBAR_PATH, summary: "Read the fleet's sidebar placement on this computer.", category: "Workbench", gate: "loopback", transport: "http" },
  { method: "POST", path: UNIFIED_SIDEBAR_PATH, summary: "Apply one change to the fleet's sidebar placement, or tidy the whole of it, on this computer.", category: "Workbench", gate: "origin-write", transport: "http" },
  { method: "GET", path: FLEET_SIDEBAR_PATH, summary: "Read the fleet's sidebar placement from a paired device: sections, order, folding and row ids.", category: "Workbench", gate: "origin-strict", transport: "http" },
  { method: "POST", path: FLEET_SIDEBAR_PATH, summary: "Apply one change to the fleet's sidebar placement from a paired device with full access.", category: "Workbench", gate: "origin-write", transport: "http" },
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
    [SIDEBAR_API_PATH]: command(ownCommandSchema, (value) => ({ ...workbench.sidebar.update(value, rows), ...deps.snapshot() })),
    [SIDEBAR_ORDER_API_PATH]: command(orderSchema, ({ commodoreIds }) => {
      workbench.sidebar.reorder(commodoreIds, rows);
      const { commodores, order } = deps.snapshot();
      return { commodores, order };
    }),
  };
}

/**
 * 함대의 배치를 주고받는 두 문. 둘 다 원격인지 중계된 것인지에 따라 열리므로 경로 등록이 아니라 서버의 라우팅이 부른다.
 *
 * - `computer`: 이 컴퓨터의 화면. 다른 머신의 행을 채우고 걷는 정리까지 받는다.
 * - `device`: 짝지은 기기. 머신을 알리지 않고, 바꾸는 것은 한 번에 하나씩만 받는다.
 */
export function createFleetSidebarHandlers(deps: Pick<WorkbenchRouteDeps, "workbench" | "rows" | "describeRowError" | "http" | "security">) {
  const { rows, http: { readJsonBody, writeJson } } = deps;
  const sidebar = deps.workbench.fleetSidebar;
  const full = () => { const layout = sidebar.read(rows); return { v: 1, layout, revision: sidebarRevision(layout) }; };
  const placement = () => fleetSidebarPlacement(sidebar.read(rows));
  type Answer = readonly [status: number, body: unknown];
  const INVALID: Answer = [400, { error: "invalid_request" }];

  const handler = (read: (req: http.IncomingMessage) => unknown, write: (body: Record<string, unknown>) => Answer) => async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const answer = ([status, body]: Answer) => { res.setHeader("Cache-Control", "no-store"); writeJson(res, status, body); };
    if (!deps.security.isTerminalAuthorized(req)) return answer([401, { error: "unauthorized" }]);
    try {
      if (req.method === "GET" || req.method === "HEAD") return answer([200, read(req)]);
      if (req.method !== "POST") return answer([405, { error: "method_not_allowed" }]);
      const body = await readJsonBody<unknown>(req);
      answer(body && typeof body === "object" ? write(body as Record<string, unknown>) : INVALID);
    } catch (error) {
      const refused = error instanceof WorkbenchError ? { status: 400, body: { error: error.code } } : deps.describeRowError(error);
      answer([refused?.status ?? 500, refused?.body ?? { error: "workbench_failed" }]);
    }
  };
  const run = (body: unknown, shown: () => object): Answer => {
    const parsed = fleetCommandSchema.safeParse(body);
    return parsed.success ? [200, { ...sidebar.run(parsed.data.command, rows), ...shown() }] : INVALID;
  };

  return {
    computer: handler((req) => {
      // 1.390.0까지의 Desktop은 이 표시 없이 읽고, 나중에 배치 전체를 쓴다.
      if (new URL(req.url ?? "/", "http://127.0.0.1").searchParams.has("commands")) return full();
      sidebar.readForOldDesktop(rows);
      return full();
    }, (body) => {
      const { layout, revision } = body;
      if (layout === undefined) return run(body, full);
      if (!isUnifiedSidebarLayout(layout)) return INVALID;
      if (revision === undefined) sidebar.writeFromOldDesktop(layout, rows);
      else if (typeof revision !== "string") return INVALID;
      else if (!sidebar.tidy(layout, revision, rows)) return [409, { error: "sidebar_changed", ...full() }];
      return [200, full()];
    }),
    device: handler(placement, (body) => run(body, placement)),
  };
}
export type FleetSidebarHandlers = ReturnType<typeof createFleetSidebarHandlers>;
