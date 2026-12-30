import type http from "node:http";
import { ACTOR_HEADER, AGENT_ACTOR, COMMAND_TRUST_IS_PERSON_ONLY, PERSON_ONLY_ERROR } from "@fleet-console/protocol/features/console-use/shared/contract";

/**
 * What an agent may not do through the screen, kept where the requests run. The screen refuses these first; this is what
 * holds when it missed one.
 *
 * Every write route is in one of the two lists, `*` stands for one segment, and a method is named only where the path has
 * two meanings. An unlisted write is refused, and `tests/console-use.test.ts` fails until a new route is listed.
 */
const PERSON_ONLY = `
  approvals/answer
  admiral/advance admiral/answer-ask admiral/approval admiral/command admiral/message admiral/message-receipt
  admiral/plan-close admiral/plan-edit admiral/plan-launch admiral/plan-say admiral/plan-undo
  admiral/recall admiral/retry-question admiral/routine-remove admiral/routine-toggle admiral/acknowledge
  commodore/ask/answer commodore/description commodore/message commodore/message-receipt commodore/skip-failed
  commodore/routine-remove commodore/routine-toggle
  taskforce/continue taskforce/post
  agent/sessions/*/chat-answer agent/sessions/*/message experiments/sessions/*/use-requests/*
  objectives/commander/message objectives/commander/start objectives/commander/steer objectives/conversation/broadcast objectives/message-receipt
  objectives/consult/answer objectives/person-hold/return objectives/plan/request
  objectives/criterion/add objectives/criterion/annotate objectives/criterion/approve objectives/criterion/approve-all
  objectives/criterion/patch objectives/criterion/reject objectives/criterion/remove
  objectives/edge/toggle objectives/followup/adopt objectives/followup/discard objectives/followup/retry
  objectives/member/add objectives/member/next-cancel objectives/member/patch objectives/member/remove
  objectives/mission/add objectives/mission/patch objectives/mission/remove objectives/mission/seen
  objectives/objective/complete objectives/objective/create objectives/objective/extend objectives/objective/hand-off objectives/objective/patch
  POST:objectives/records PATCH:objectives/records/*

  access-links access-links/* access-sessions/* join paired-devices/* relay-sessions remote-hosts remote-hosts/* remote-identity/rotations
  browser/objectives/*/import commodore/plugins/auth/action commodore/plugins/auth/callback commodore/plugins/key model-auth/providers/*
  computer-use/permission-request
  models/oauth/*/start models/oauth/*/paste models/oauth/*/logout models/quota/*
  quota/*/start quota/*/paste quota/*/logout quota/anthropic-budget

  admiral/clear commodore/clear commodore/delete taskforce/delete DELETE:agent/sessions/* DELETE:objectives/records/*
  objectives/records/archive/purge browser/objectives/*/clear-profile
  desktop/screen-permission desktop/shell desktop/shell-update desktop/shell-update/command updates/apply
`;
const ALLOWED = `
  approvals/list avatars console-use/result console-use/stop conversation-workbench deletions/*/restore events/ticket machines/*/attach
  admiral/coordinates admiral/report-level admiral/state admiral/stop admiral/style admiral/task-history admiral/transcript
  agent/attachments agent/attachments/* agent/history-search agent/settings agent/ticket
  agent/sessions/*/chat-coordinates agent/sessions/*/chat-stop
  browser/chrome/copy browser/chrome/setup browser/open-desktop browser/viewer/unwatch
  browser/objectives/*/inspect browser/objectives/*/navigate browser/objectives/*/place browser/objectives/*/profile
  browser/objectives/*/tabs browser/objectives/*/viewport
  commodore/alias commodore/cli-status commodore/commander commodore/coordinates commodore/create commodore/delete-preview commodore/list
  commodore/marketplaces/add commodore/marketplaces/enable commodore/marketplaces/list commodore/marketplaces/remove commodore/marketplaces/update
  commodore/memory commodore/memory/consolidate commodore/order commodore/sidebar commodore/state commodore/stop commodore/transcript commodore/world
  commodore/plugins/auth/status commodore/plugins/custom/check commodore/plugins/custom/enable commodore/plugins/custom/save
  commodore/plugins/detail commodore/plugins/global/list commodore/plugins/global/set commodore/plugins/inspect
  commodore/plugins/update commodore/plugins/updates
  commodore/retry commodore/retry-new-session commodore/theaters/add commodore/theaters/remove
  taskforce/create taskforce/list taskforce/members/add taskforce/members/remove taskforce/read taskforce/update
  computer-use/stop computer-use/stop-operator
  desktop/theme/overlay desktop/window/command remote-hosts/*/probes remote-stream/ticket
  models/cli-runtimes/action models/oauth/*/cancel models/oauth/*/select models/routing-assign models/routing-session/dispose
  objectives/attachment/add objectives/attachment/remove objectives/commander/compact objectives/commander/next-cancel objectives/commander/stop
  objectives/finished objectives/objective/archive objectives/objective/get objectives/palette-search
  objectives/phone-handoff/send objectives/phone-handoff/targets objectives/state
  objectives/records/*/access objectives/records/*/archive objectives/records/*/restore
  objectives/records/archive/purge-preview objectives/records/archive/purge-undo objectives/records/archive/restore objectives/records/archive/undo
  quota/*/cancel quota/*/refresh quota/*/select quota/connect settings/global settings/quota
  the-world/assets the-world/state theaters/chat-file-preview theaters/folder-grants theaters/folder-listings updates/check
`;

const compile = (list: string) => list.trim().split(/\s+/u).map((entry) => {
  const [method, path] = entry.includes(":") ? entry.split(":") as [string, string] : [null, entry];
  return { method, exact: !path.includes("*"), path: new RegExp(`^/api/v1/${path.replaceAll("*", "[^/]+")}$`, "u") };
});
const PERSON_ONLY_ROUTES = compile(PERSON_ONLY);
const ALLOWED_ROUTES = compile(ALLOWED);
const READS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Null for a route in neither list. */
export function writeRule(method: string, pathname: string): "person" | "agent" | null {
  const find = (routes: typeof PERSON_ONLY_ROUTES, exact: boolean) => routes.some((route) => route.exact === exact && (!route.method || route.method === method) && route.path.test(pathname));
  // A named route wins over a pattern that also covers it.
  for (const exact of [true, false]) {
    if (find(PERSON_ONLY_ROUTES, exact)) return "person";
    if (find(ALLOWED_ROUTES, exact)) return "agent";
  }
  return null;
}
export const isPersonOnly = (method: string, pathname: string): boolean => !READS.has(method) && writeRule(method, pathname) !== "agent";

export const isAgentRequest = (req: Pick<http.IncomingMessage, "headers">): boolean => req.headers?.[ACTOR_HEADER.toLowerCase()] === AGENT_ACTOR;

/** For a route whose body decides. The route answers 403 with this code. */
export class PersonOnlyError extends Error {
  readonly code = PERSON_ONLY_ERROR;
  constructor() { super(PERSON_ONLY_ERROR); this.name = "PersonOnlyError"; }
}
export function requirePersonForSecrets(req: Pick<http.IncomingMessage, "headers">, secrets: boolean): void {
  if (secrets && isAgentRequest(req)) throw new PersonOnlyError();
}
/** Trusting the commands a plugin or a local MCP server runs. */
export function requirePersonForCommands(req: Pick<http.IncomingMessage, "headers">, commands: boolean): void {
  if (COMMAND_TRUST_IS_PERSON_ONLY && commands && isAgentRequest(req)) throw new PersonOnlyError();
}
