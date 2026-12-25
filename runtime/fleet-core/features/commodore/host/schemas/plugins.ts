import { z } from "zod";
import {
  MAX_CUSTOM_MCP_COMMAND,
  MAX_CUSTOM_MCP_DESCRIPTION,
  MAX_CUSTOM_MCP_NAME,
  MAX_CUSTOM_MCP_URL,
  MAX_CUSTOM_MCP_VALUE_NAME,
  MAX_CUSTOM_MCP_VALUES,
  MAX_GLOBAL_PLUGINS,
  MAX_MARKETPLACE_REF,
  MAX_MARKETPLACE_SOURCE,
  MAX_PLUGIN_KEY_LENGTH,
  type CustomMcpInput,
  type PluginCatalogEntry,
} from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";

const segment = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9_-])?$/;
export const marketplaceNameSchema = z.string().regex(segment);
/** `plugin@marketplace` — Claude Code 의 플러그인 식별자와 같은 모양이다. */
export const pluginIdSchema = z.string().max(256).refine((value) => {
  const at = value.lastIndexOf("@");
  return at > 0 && segment.test(value.slice(0, at)) && segment.test(value.slice(at + 1));
});
/** 전역 설치 목록 — `commodore-plugins/global.json`의 `plugins`. 순서를 유지한다. */
export const globalPluginsSchema = z.array(pluginIdSchema).max(MAX_GLOBAL_PLUGINS);

export const pluginIconQuerySchema = z.object({ pluginId: pluginIdSchema }).strict();
export const marketplaceIconQuerySchema = z.object({ name: marketplaceNameSchema }).strict();
export const marketplaceAddSchema = z.object({
  source: z.string().trim().min(1).max(MAX_MARKETPLACE_SOURCE),
  ref: z.string().trim().min(1).max(MAX_MARKETPLACE_REF).optional(),
}).strict();
export const marketplaceNameRefSchema = z.object({ name: marketplaceNameSchema }).strict();
export const marketplaceEnableSchema = z.object({ name: marketplaceNameSchema, enabled: z.boolean() }).strict();
export const marketplaceUpdateSchema = z.object({ name: marketplaceNameSchema.optional() }).strict();
export const pluginInspectSchema = z.object({ pluginId: pluginIdSchema }).strict();
/**
 * 확인 화면에서 사람이 본 실행 명령 — 서버는 실제로 받은 새 설치본의 명령과 같을 때만 신뢰한다.
 * 서버가 보여 주는 명령은 개수·길이를 자르지 않으므로(실행될 것을 숨기지 않는다) 여기에도 따로 상한을 두지 않는다.
 * 요청 크기는 Console 의 본문 상한이 막는다.
 */
const pluginRunSchema = z.object({ kind: z.enum(["hook", "mcp"]), label: z.string(), command: z.string() }).strict();
export const pluginUpdateSchema = z.object({ pluginId: pluginIdSchema, trusted: z.boolean().optional(), version: z.string().min(1).max(128).optional(), runs: z.array(pluginRunSchema).optional() }).strict();
/** 전역 설치·제거 — 받기·신뢰 확인을 거친다. 목록이 그대로면 쓰지 않는다. */
export const globalPluginSetSchema = z.object({
  pluginId: pluginIdSchema,
  installed: z.boolean(),
  trusted: z.boolean().optional(),
  /** 목표의 지휘관·구성원 세션에도 실을지. 없으면 토글을 바꾸지 않는다. */
  forObjectives: z.boolean().optional(),
  /** 제독 세션에도 실을지. 없으면 토글을 바꾸지 않는다. */
  forAdmiral: z.boolean().optional(),
}).strict();

const pluginServerSchema = z.string().regex(segment);
/** 플러그인 키 이름 — `${NAME}`의 NAME. */
export const pluginKeyNameSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
/** 전역 설치 목록을 대상으로 MCP 인증·키를 읽고 조작한다. */
export const pluginAuthStatusSchema = z.object({ refresh: z.boolean().optional() }).strict();
export const pluginAuthActionSchema = z.object({ pluginId: pluginIdSchema, server: pluginServerSchema, action: z.enum(["start", "cancel", "clear"]),
  client: z.object({ clientId: z.string().trim().min(1).max(1024), clientSecret: z.string().min(1).max(8192).optional() }).strict().optional(),
}).strict().refine((value) => !value.client || value.action === "start");
export const pluginAuthCallbackSchema = z.object({ pluginId: pluginIdSchema, server: pluginServerSchema, callbackUrl: z.string().min(1).max(4_096) }).strict();
export const pluginKeySetSchema = z.object({ pluginId: pluginIdSchema, name: pluginKeyNameSchema, value: z.string().max(MAX_PLUGIN_KEY_LENGTH).nullable() }).strict();

const customValueSchema = z.object({ name: z.string().trim().min(1).max(MAX_CUSTOM_MCP_VALUE_NAME), value: z.string().min(1).max(MAX_PLUGIN_KEY_LENGTH).optional() }).strict();
const customValuesSchema = z.array(customValueSchema).max(MAX_CUSTOM_MCP_VALUES);
/** 사용자 지정 MCP 서버. 주소·명령·이름의 뜻은 `custom-mcp.ts` 가 보고 이유를 가려 거절한다. */
export const customMcpInputSchema = z.object({
  name: z.string().trim().min(1).max(MAX_CUSTOM_MCP_NAME),
  description: z.string().trim().max(MAX_CUSTOM_MCP_DESCRIPTION).optional(),
  connection: z.discriminatedUnion("type", [
    z.object({ type: z.literal("http"), url: z.string().trim().min(1).max(MAX_CUSTOM_MCP_URL), token: z.object({ value: z.string().min(1).max(MAX_PLUGIN_KEY_LENGTH).optional() }).strict().optional(), headers: customValuesSchema }).strict(),
    z.object({ type: z.literal("stdio"), command: z.string().trim().min(1).max(MAX_CUSTOM_MCP_COMMAND), env: customValuesSchema }).strict(),
  ]),
}).strict();
export const customMcpSaveSchema = z.object({ pluginId: pluginIdSchema.optional(), server: customMcpInputSchema, trusted: z.boolean().optional() }).strict();
export const customMcpEnableSchema = z.object({ pluginId: pluginIdSchema, enabled: z.boolean() }).strict();

type AssertSame<SchemaOut, Protocol> = [SchemaOut] extends [Protocol]
  ? [Protocol] extends [SchemaOut] ? true : never
  : never;
const _pluginSchemasMatchProtocol: readonly [
  AssertSame<z.output<typeof pluginRunSchema>, NonNullable<PluginCatalogEntry["runs"]>[number]>,
  // 계약의 배열은 읽기 전용이라 한 방향으로만 견준다.
  z.output<typeof customMcpInputSchema> extends CustomMcpInput ? true : never,
] = [true, true];
void _pluginSchemasMatchProtocol;
