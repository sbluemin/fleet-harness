import { z } from "zod";
import {
  MAX_COMMODORE_PLUGINS,
  MAX_GLOBAL_PLUGINS,
  MAX_MARKETPLACE_REF,
  MAX_MARKETPLACE_SOURCE,
  MAX_PLUGIN_KEY_LENGTH,
  type PluginCatalogEntry,
} from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";

const segment = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9_-])?$/;
export const marketplaceNameSchema = z.string().regex(segment);
/** `plugin@marketplace` — Claude Code 의 플러그인 식별자와 같은 모양이다. */
export const pluginIdSchema = z.string().max(256).refine((value) => {
  const at = value.lastIndexOf("@");
  return at > 0 && segment.test(value.slice(0, at)) && segment.test(value.slice(at + 1));
});
export const commodorePluginsSchema = z.array(pluginIdSchema).max(MAX_COMMODORE_PLUGINS);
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
export const commodorePluginSetSchema = z.object({
  commodoreId: z.string().min(1).max(128),
  pluginId: pluginIdSchema,
  installed: z.boolean(),
  trusted: z.boolean().optional(),
  /** 목표의 지휘관·구성원 세션에도 실을지. 없으면 토글을 바꾸지 않는다. */
  forObjectives: z.boolean().optional(),
}).strict();
/** 전역 설치·제거 — 사령관 설치와 같은 받기·신뢰를 거친다. 목록이 그대로면 쓰지 않는다. */
export const globalPluginSetSchema = z.object({
  pluginId: pluginIdSchema,
  installed: z.boolean(),
  trusted: z.boolean().optional(),
  /** 목표의 지휘관·구성원 세션에도 실을지. 없으면 토글을 바꾸지 않는다. */
  forObjectives: z.boolean().optional(),
}).strict();
/** 그 사령관의 실제 로드 목록 읽기 — 전역과 대체됨을 함께 준다. */
export const effectivePluginsQuerySchema = z.object({ commodoreId: z.string().min(1).max(128) }).strict();

const commodoreIdSchema = z.string().min(1).max(128);
const pluginServerSchema = z.string().regex(segment);
/** 플러그인 키 이름 — `${NAME}`의 NAME. */
export const pluginKeyNameSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
/** `commodoreId`를 생략하면 전역 설치 목록을 대상으로 인증·키를 읽고 조작한다. */
export const pluginAuthStatusSchema = z.object({ commodoreId: commodoreIdSchema.optional(), refresh: z.boolean().optional() }).strict();
export const pluginAuthActionSchema = z.object({ commodoreId: commodoreIdSchema.optional(), pluginId: pluginIdSchema, server: pluginServerSchema, action: z.enum(["start", "cancel", "clear"]) }).strict();
export const pluginAuthCallbackSchema = z.object({ commodoreId: commodoreIdSchema.optional(), pluginId: pluginIdSchema, server: pluginServerSchema, callbackUrl: z.string().min(1).max(4_096) }).strict();
export const pluginKeySetSchema = z.object({ commodoreId: commodoreIdSchema.optional(), pluginId: pluginIdSchema, name: pluginKeyNameSchema, value: z.string().max(MAX_PLUGIN_KEY_LENGTH).nullable() }).strict();

type AssertSame<SchemaOut, Protocol> = [SchemaOut] extends [Protocol]
  ? [Protocol] extends [SchemaOut] ? true : never
  : never;
const _pluginSchemasMatchProtocol: readonly [
  AssertSame<z.output<typeof pluginRunSchema>, NonNullable<PluginCatalogEntry["runs"]>[number]>,
] = [true];
void _pluginSchemasMatchProtocol;
