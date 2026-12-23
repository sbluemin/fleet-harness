/**
 * agy(Antigravity CLI)용 도구 입력 스키마. agy 는 JSON Schema `pattern`의 `\uXXXX` 이스케이프를 읽지 못해, 그런 도구가 하나라도
 * 있으면 세션의 도구 상자 구성 전체가 실패하고도 RPC 는 성공으로 돌린다(agy 1.5.21 실측). 그래서 충돌하는 도구만 agy 세션의
 * `tools/list`에 낼 정의를 따로 둔다. Claude 정의와 인자 검증(`inputSchema`·zod)은 그대로다.
 *
 * 실측으로 충돌을 확인한 도구만 여기 있다 — Fleet MCP 서버 6개(fleet-commander·fleet-member·fleet-commodore·fleet-models·
 * fleet-browser·fleet-computer-use)의 `pattern` 가운데 `\u`를 쓰는 것은 `followup`·`mission_complete`·`hand_off`의 한 줄 규칙뿐이다.
 */

/** 한 줄 본문 규칙(`objectives/shared/types.ts`의 oneLine)을 zod 가 광고하는 글자 그대로. */
const ONE_LINE = String.raw`^[^\u0000-\u001f\u007f]+$`;
/** 같은 규칙의 agy 표기 — C0 제어 문자와 DEL 을 똑같이 막는다. */
const ONE_LINE_ANTIGRAVITY = String.raw`^[^\x00-\x1f\x7f]+$`;

/** agy 정의를 따로 둔 도구 → 바꿀 pattern. */
const ANTIGRAVITY_PATTERNS: Readonly<Record<string, ReadonlyMap<string, string>>> = {
  followup: new Map([[ONE_LINE, ONE_LINE_ANTIGRAVITY]]),
  mission_complete: new Map([[ONE_LINE, ONE_LINE_ANTIGRAVITY]]),
  hand_off: new Map([[ONE_LINE, ONE_LINE_ANTIGRAVITY]]),
};

const SCHEMA_CHILDREN = new Set(["additionalProperties", "items", "not", "propertyNames", "contains", "if", "then", "else", "unevaluatedItems", "unevaluatedProperties"]);
const SCHEMA_LISTS = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);
const SCHEMA_MAPS = new Set(["properties", "$defs", "definitions", "dependentSchemas", "patternProperties"]);
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** 이 도구의 agy 세션용 입력 스키마. 따로 둔 정의가 없으면 undefined — Claude 정의 그대로 나간다. */
export function antigravityInputSchema(toolName: string, schema: Readonly<Record<string, unknown>>): Record<string, unknown> | undefined {
  const patterns = ANTIGRAVITY_PATTERNS[toolName];
  if (!patterns) return undefined;
  // 스키마 자리의 키만 내려간다 — description·default·examples 같은 값의 글자는 건드리지 않는다.
  const visit = (node: Readonly<Record<string, unknown>>): Record<string, unknown> => Object.fromEntries(Object.entries(node).map(([key, value]) => {
    if (key === "pattern" && typeof value === "string") return [key, patterns.get(value) ?? value];
    if (SCHEMA_CHILDREN.has(key) && isRecord(value)) return [key, visit(value)];
    if (SCHEMA_CHILDREN.has(key) && Array.isArray(value)) return [key, value.map((item) => isRecord(item) ? visit(item) : item)];
    if (SCHEMA_LISTS.has(key) && Array.isArray(value)) return [key, value.map((item) => isRecord(item) ? visit(item) : item)];
    if (SCHEMA_MAPS.has(key) && isRecord(value)) return [key, Object.fromEntries(Object.entries(value).map(([name, child]) => [name, isRecord(child) ? visit(child) : child]))];
    return [key, value];
  }));
  return visit(schema);
}
