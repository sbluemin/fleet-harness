type Schema = Readonly<Record<string, unknown>>;

const oneLine = String.raw`^[^\u0000-\u001f\u007f]+$`;
const antigravityOneLine = String.raw`^[^\x00-\x1f\x7f]+$`;

// The agy tool catalogue compiles patterns with Rust regex, which does not accept
// JavaScript's fixed-width Unicode escape. Both spellings reject exactly C0 and DEL.
// Only these input definitions use the shared one-line rule. Stored PR/evidence
// metadata is not an input to any Fleet tool; neither validator belongs here.
const commanderOneLineTools = new Set(["followup", "hand_off"]);

const schemaChildren = new Set([
  "additionalProperties", "additionalItems", "contains", "contentSchema", "else", "if", "items", "not",
  "propertyNames", "then", "unevaluatedItems", "unevaluatedProperties",
]);
const schemaLists = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);
const schemaMaps = new Set(["$defs", "definitions", "dependencies", "dependentSchemas", "properties"]);

const record = (value: unknown): value is Schema => value !== null && typeof value === "object" && !Array.isArray(value);

/** Walk only schema-valued keywords, not examples, defaults, or unrelated string values. */
export function mapFleetSchemaPatterns(schema: Schema, map: (pattern: string) => string): Record<string, unknown> {
  const visit = (value: unknown): unknown => Array.isArray(value) ? value.map(visit) : record(value) ? mapFleetSchemaPatterns(value, map) : value;
  return Object.fromEntries(Object.entries(schema).map(([key, value]) => {
    if (key === "pattern" && typeof value === "string") return [key, map(value)];
    if (schemaChildren.has(key) || schemaLists.has(key)) return [key, visit(value)];
    if (key === "patternProperties" && record(value)) return [key, Object.fromEntries(Object.entries(value).map(([pattern, child]) => [map(pattern), visit(child)]))];
    if (schemaMaps.has(key) && record(value)) return [key, Object.fromEntries(Object.entries(value).map(([name, child]) => [name, visit(child)]))];
    return [key, value];
  }));
}

/** ACP-only MCP discovery projection. The registration and tools/call validator remain unchanged. */
export function projectAntigravityFleetInputSchema(server: string, tool: string, schema: Record<string, unknown>): Record<string, unknown> {
  if (server !== "fleet-commander" || !commanderOneLineTools.has(tool)) return schema;
  return mapFleetSchemaPatterns(schema, pattern => pattern === oneLine ? antigravityOneLine : pattern);
}
