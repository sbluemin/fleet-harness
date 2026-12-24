import { z } from "zod";
import { maskSecrets, type AgentChatStreamEvent } from "../chat-events.js";

// Only these display fields can cross the file boundary, in either direction. In
// particular never serialize a CLI envelope, turn failure details, a live input
// queue, a session identity or a transient stream delta. Strip unknown fields
// even in nested tool details and mask credentials in free-form text as well.
const text = z.string().transform((value) => maskSecrets(value)
  .replace(/(\b(?:[\w-]{1,64}[_-])?(?:api[_-]?key|token|secret|password|passwd|authorization|cookie)["']?\s*[:=]\s*["']?)(?:bearer\s+)?[^\s"',;}]+/gi, "$1…"));
const num = z.number();
const at = num.optional();
const flag = z.boolean().optional();
const origin = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("objectiveRecord"), objectiveId: text, title: text, roster: z.literal(true).optional() }),
  z.object({ kind: z.literal("plugin"), pluginId: text, humanInput: z.object({
    id: text, targetObjectiveId: text.optional(), copy: flag, act: z.enum(["start", "plan", "steer"]).optional(), author: z.literal("commodore").optional(),
  }).optional() }),
]);
const attachment = z.union([
  z.object({ id: text }), z.object({ lapsed: z.literal(true) }),
  z.object({ quote: z.object({ kind: z.enum(["comment", "question"]), excerpt: text, note: text.optional(), source: z.object({ label: text, ref: text.optional() }) }) }),
]);
const dispatch = { text, queueId: text.optional(), format: z.literal("markdown").optional(), attachments: attachment.array().optional(), at, by: origin.optional() };
// Ignore obsolete detail sections without dropping the surrounding history event.
const toolDetail = z.object({ sections: z.object({
  kind: z.enum(["message", "result"]), text,
}).array() }).optional().catch(undefined);
const usage = { tokens: num.optional(), tools: num.optional(), durationMs: num.optional() };
const slices = z.object({
  name: text, tokens: num, server: text.optional(), source: text.optional(), plugin: text.optional(), groupLabel: text.optional(),
  origin: z.enum(["fleet", "fleet_plugin", "home", "project", "managed", "builtin"]).optional(), originKind: z.enum(["user", "plugin", "account", "local"]).optional(),
}).array();
const coordinates = { model: text, effort: text.nullable() };

export const displayEvent: z.ZodType<AgentChatStreamEvent> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("dispatch"), ...dispatch }),
  z.object({ kind: z.literal("turn-inject"), ...dispatch }),
  z.object({ kind: z.literal("turn-start"), at }),
  z.object({ kind: z.literal("text"), text }),
  z.object({ kind: z.literal("received"), id: text, from: text, senderObjectiveId: text.optional(), text, inTurn: z.boolean(), at }),
  z.object({ kind: z.literal("tool"), name: text, id: text.optional(), detail: text, outside: flag, toolDetail,
    change: z.object({ file: text, added: num, removed: num, written: num.optional() }).optional() }),
  z.object({ kind: z.literal("read-media"), id: z.string().uuid(), recording: z.literal(true).optional() }),
  z.object({ kind: z.literal("tool-result"), id: text, ok: z.boolean(), summary: text, toolDetail, recipientObjectiveId: text.optional() }),
  z.object({ kind: z.literal("ask"), id: text, form: z.enum(["question", "plan"]), plan: text.optional(), truncated: z.literal(true).optional(),
    questions: z.object({ header: text, question: text, multiSelect: z.boolean(), options: z.object({ label: text, description: text }).array() }).array().optional() }),
  z.object({ kind: z.literal("ask-settled"), id: text, outcome: z.enum(["answered", "dismissed", "approved", "revised"]), by: origin.optional(),
    answers: z.object({ header: text, value: text }).array().optional() }),
  z.object({ kind: z.literal("turn-end"), ok: z.boolean(), stopped: flag, durationMs: num.optional(), answer: text.optional() }),
  z.object({ kind: z.literal("command"), name: text, at }),
  z.object({ kind: z.literal("command-end"), ok: z.boolean(), summary: text.optional(), inTurn: flag,
    compact: z.object({ before: num, after: num.optional(), durationMs: num.optional(), trigger: z.enum(["auto", "manual"]).optional() }).optional() }),
  z.object({ kind: z.literal("job"), id: text, jobKind: z.enum(["agent", "shell", "workflow", "other"]), title: text, toolUseId: text.optional(), who: text.optional(), at }),
  z.object({ kind: z.literal("job-progress"), id: text, note: text.optional(), lastTool: text.optional(), ...usage,
    stages: z.object({ title: text, agents: z.object({ label: text, state: text, model: text.optional(), result: text.optional(), ...usage }).array() }).array().optional() }),
  z.object({ kind: z.literal("job-end"), id: text, status: z.enum(["completed", "failed", "stopped"]).optional(), summary: text.optional(), ...usage }),
  z.object({ kind: z.literal("jobs"), ids: text.array() }),
  z.object({ kind: z.literal("coordinates"), ...coordinates, from: z.object(coordinates), at }),
  z.object({ kind: z.literal("context"), total: num, max: num, reserved: num.optional(), compactAt: num.optional(), slices,
    memoryFiles: slices.optional(), mcpTools: slices.optional(), skills: slices.optional(), asOf: z.enum(["start", "end"]).optional() }),
  z.object({ kind: z.literal("error"), code: text }),
]);

export const boundarySchema = z.object({ at: num, reason: z.enum(["open", "resume", "provider-switch", "account-switch", "clear"]), model: text });
