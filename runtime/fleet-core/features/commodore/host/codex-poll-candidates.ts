import { createHash } from "node:crypto";
import { BOARD_RUN_TOOL, BOARD_VIEW_TOOL } from "@fleet-console/protocol/features/commodore/shared/tool-names";
import type { ConsoleMcpTool } from "../../execution/shared/tools.js";

/** Temporary benchmark mode switch for Codex-only Commodore polling suppression candidates. */
export type CodexCommodoreMode = "baseline" | "c1" | "c12" | "c123";

export const CODEX_COMMODORE_MODE_ENV = "FLEET_CODEX_COMMODORE_MODE";

export const CODEX_JUDGMENT_LINE =
  "Fleet wakes you when needed. Once work is running, finish other ready tasks, report as required, then end the turn. Don't poll or wait.";

export const CODEX_RUN_START_NOTE = "Running. Fleet will wake you. No polling.";

export const CODEX_VIEW_DESCRIPTION_PREFIX = "Read only needed evidence. ";

export const CODEX_VIEW_UNCHANGED_NOTE =
  "Unchanged since earlier read in this turn. Fleet will wake you when state changes.";

const CODEX_RUN_START_ACTIONS: ReadonlySet<string> = new Set(["commence", "plan", "steer", "extend"]);
const CODEX_VIEW_READ_ACTIONS: ReadonlySet<string> = new Set(["read", "list", "search", "evidence", "transcript"]);

export function resolveCodexCommodoreMode(env: NodeJS.ProcessEnv = process.env): CodexCommodoreMode {
  const raw = env[CODEX_COMMODORE_MODE_ENV]?.trim().toLowerCase();
  if (raw === "c1" || raw === "c12" || raw === "c123") return raw;
  return "baseline";
}

export function codexExtraJudgmentLines(mode: CodexCommodoreMode): readonly string[] | undefined {
  return mode === "baseline" ? undefined : [CODEX_JUDGMENT_LINE];
}

export interface CodexBoardToolsController {
  readonly tools: readonly ConsoleMcpTool[];
  resetTurnCache(): void;
}

/**
 * Wraps Commodore board tools exclusively for Codex sessions according to the active candidate mode.
 * `baseline` and `c1` return the input tools unmodified.
 */
export function adaptCodexBoardTools(
  tools: readonly ConsoleMcpTool[],
  mode: CodexCommodoreMode,
): CodexBoardToolsController {
  if (mode === "baseline" || mode === "c1") {
    return { tools, resetTurnCache() {} };
  }

  const enableDedup = mode === "c123";
  const readFingerprints = new Map<string, string>();

  const adapted = tools.map((tool): ConsoleMcpTool => {
    if (tool.name === BOARD_RUN_TOOL) {
      return {
        ...tool,
        execute: async (args, context) => {
          const result = await tool.execute(args, context);
          const action = actionOf(args);
          if (!action || !CODEX_RUN_START_ACTIONS.has(action)) return result;
          return attachCodexRunNote(result);
        },
      };
    }

    if (tool.name === BOARD_VIEW_TOOL) {
      const description = tool.description.startsWith(CODEX_VIEW_DESCRIPTION_PREFIX)
        ? tool.description
        : `${CODEX_VIEW_DESCRIPTION_PREFIX}${tool.description}`;
      if (!enableDedup) {
        return { ...tool, description };
      }
      return {
        ...tool,
        description,
        execute: async (args, context) => {
          const action = actionOf(args);
          if (!action || !CODEX_VIEW_READ_ACTIONS.has(action)) {
            return tool.execute(args, context);
          }
          const key = `${tool.name}\0${action}\0${canonicalJson(args)}`;
          const result = await tool.execute(args, context);
          if (isErrorToolResult(result)) {
            readFingerprints.delete(key);
            return result;
          }
          const fingerprint = fingerprintToolResult(result);
          if (readFingerprints.get(key) === fingerprint) {
            const objectiveId = objectiveIdOf(args);
            const payload: Record<string, unknown> = {
              ok: true,
              ...(objectiveId ? { objectiveId } : {}),
              unchanged: true,
              note: CODEX_VIEW_UNCHANGED_NOTE,
            };
            return {
              content: [{ type: "text" as const, text: JSON.stringify(payload) }],
              structuredContent: payload,
              isError: false,
            };
          }
          readFingerprints.set(key, fingerprint);
          return result;
        },
      };
    }

    return tool;
  });

  return {
    tools: adapted,
    resetTurnCache() {
      readFingerprints.clear();
    },
  };
}

function asPlainRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function actionOf(args: unknown): string | undefined {
  const record = asPlainRecord(args);
  return typeof record?.action === "string" ? record.action : undefined;
}

function objectiveIdOf(args: unknown): string | undefined {
  const record = asPlainRecord(args);
  return typeof record?.objectiveId === "string" && record.objectiveId.length > 0
    ? record.objectiveId
    : undefined;
}

function parseFirstTextJson(
  content: readonly unknown[] | undefined,
): { readonly index: number; readonly json: Record<string, unknown> } | null {
  if (!content) return null;
  for (let i = 0; i < content.length; i += 1) {
    const item = asPlainRecord(content[i]);
    if (item?.type === "text" && typeof item.text === "string") {
      try {
        const parsed = asPlainRecord(JSON.parse(item.text));
        return parsed ? { index: i, json: parsed } : null;
      } catch {
        return null;
      }
    }
  }
  return null;
}

function isErrorToolResult(result: unknown): boolean {
  const record = asPlainRecord(result);
  if (!record) return false;
  if (record.isError === true) return true;
  const structured = asPlainRecord(record.structuredContent);
  const content = Array.isArray(record.content) ? record.content : undefined;
  const firstText = parseFirstTextJson(content);
  if (structured?.error !== undefined || firstText?.json.error !== undefined) return true;
  if (structured?.ok === false || firstText?.json.ok === false) return true;
  return false;
}

function attachCodexRunNote(result: unknown): unknown {
  const record = asPlainRecord(result);
  if (!record || record.isError === true) return result;
  const structured = asPlainRecord(record.structuredContent);
  const content = Array.isArray(record.content) ? record.content : undefined;
  const firstText = parseFirstTextJson(content);
  if (!structured && !firstText) return result;
  if (structured?.error !== undefined || firstText?.json.error !== undefined) return result;
  if (structured && structured.ok !== true) return result;
  if (firstText && firstText.json.ok !== true) return result;

  const nextStructured = structured ? { ...structured, note: CODEX_RUN_START_NOTE } : undefined;
  let nextContent = content;
  if (content && firstText) {
    const updatedJson = { ...firstText.json, note: CODEX_RUN_START_NOTE };
    const updatedItem = { ...(content[firstText.index] as Record<string, unknown>), text: JSON.stringify(updatedJson) };
    nextContent = content.map((item, idx) => (idx === firstText.index ? updatedItem : item));
  }
  return {
    ...record,
    ...(nextContent ? { content: nextContent } : {}),
    ...(nextStructured ? { structuredContent: nextStructured } : {}),
  };
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value
      .map((item) =>
        item === undefined || typeof item === "function" || typeof item === "symbol" ? "null" : canonicalJson(item),
      )
      .join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined && typeof entry !== "function" && typeof entry !== "symbol")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
}

function normalizeResultForFingerprint(result: unknown): unknown {
  const record = asPlainRecord(result);
  if (!record) return result;
  const content = Array.isArray(record.content)
    ? record.content.map((item) => {
        const block = asPlainRecord(item);
        if (block?.type === "text" && typeof block.text === "string") {
          try {
            const { text: _raw, ...rest } = block;
            return { ...rest, json: JSON.parse(block.text) };
          } catch {
            return block;
          }
        }
        return item;
      })
    : record.content;
  return {
    ...record,
    ...(content !== undefined ? { content } : {}),
  };
}

function fingerprintToolResult(result: unknown): string {
  return createHash("sha256").update(canonicalJson(normalizeResultForFingerprint(result))).digest("hex");
}
