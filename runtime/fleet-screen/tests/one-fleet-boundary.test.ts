import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * 화면에는 「지금 서 있는 머신」이 없다. 그 기준값과 머신을 갈아 끼우던 코드가 다시 들어오면 실패한다.
 *
 * 1. 지운 이름이 제품 코드에 없다. 이름만 바꾼 것도 막도록, 뜻이 같은 새 이름의 모양까지 본다.
 * 2. 함대의 대표를 바꾸는 `openFleet`은 다른 함대로 가는 자리에서만 부른다.
 * 3. 연 대화의 머신은 대화 칸과 대화를 여닫는 코드만 읽는다. 다른 화면이 읽으면 다시 기준값이 된다.
 * 4. 서버 매개변수를 함대의 대표나 연 대화의 머신으로 몰래 채우지 않는다. 부르는 쪽이 머신을 댄다.
 */

const SCREEN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKIPPED = new Set(["tests", "__tests__", "node_modules", "dist", "assets", "coverage"]);

function productFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) { if (!SKIPPED.has(entry.name)) productFiles(path.join(dir, entry.name), found); }
    else if (/\.tsx?$/.test(entry.name) && !/\.(test|spec)\.tsx?$|\.d\.ts$/.test(entry.name)) found.push(path.relative(SCREEN_ROOT, path.join(dir, entry.name)).replace(/\\/g, "/"));
  }
  return found;
}

/** 머신을 하나로 정해 두거나 갈아 끼우던 이름. */
const RETIRED = [
  /^(?:get|set|use|select|subscribe|notify|bind|switch|request|read|is|on|useOptional|getBound)?(?:Active|Current|Selected|Foreground|Viewed)(?:Server|Machine|Connection|Console)(?:Store|Id|Access|Controller|Changed|Scope|ForTest)?$/i,
  /ActiveServer|ServerSwitch|[sS]witch(?:Server|Machine|Console)|ConnectionSwitch|SwitchTarget|switchGeneration|SwitchEpoch/,
  /^(?:requestServerJump|(?:use|peek|consume|clear|subscribe)?PendingServerJump|jumpToMachine|bindMachineJump|goToFleetLead|staysInFleet|standOn|standWithCommodore|showLeadAdmiral|liveServers|isServerLive|isServerWatched|watchServer|useOtherServer(?:Value)?|ServerScope|FleetLeadScope|isNonHomeScopedRecoveryMode)$/,
];

/** 함대를 옮기는 자리. 액세스 링크, 함대 고르기, 창과 앱이 다른 함대의 대화를 열 때다. */
const FLEET_CHANGERS = new Set([
  "core/client/src/runtime/server-store.ts",
  "core/client/src/runtime/fleets.ts",
  "core/client/src/app/mount-screen.tsx",
  "core/client/src/app/connection-status-card.tsx",
  "core/client/src/chrome/mobile/mobile-sheet-host.tsx",
  "features/remote-access/client/add-host-dialog.tsx",
  "features/remote-access/client/settings-section.tsx",
  "features/workbench/client/sidebar/fleet-switcher.tsx",
]);

/** 연 대화의 머신을 읽는 자리. */
const CONVERSATION_READERS = new Set([
  "core/client/src/runtime/conversation-machine.tsx",
  "core/client/src/app/mount-screen.tsx",
  // 오른쪽 패널을 여닫는 단축키.
  "core/client/src/app/app.tsx",
  "core/client/src/integration/store.ts",
  "core/client/src/integration/viewed-theater.ts",
  "core/client/src/integration/feature-capabilities.ts",
  "core/client/src/integration/feature-registry.ts",
  "features/workbench/client/conversation/conversation-surface-store.ts",
  "features/workbench/client/conversation/conversation-shell.tsx",
  "features/workbench/client/workbench-desktop.tsx",
  // 목록에 서 있지만 지금 대화의 브라우저를 여는 단추.
  "features/workbench/client/sidebar/browser-entry.tsx",
]);

const CONVERSATION_NAMES = new Set(["getConversationMachine", "useConversationMachine", "subscribeConversationMachine", "moveConversation", "onConversationMoved", "ConversationScope"]);
const AMBIENT = new Set(["getFleetLead", "getConversationMachine", "getChosenMachine"]);

interface Report { readonly retired: string[]; readonly fleet: string[]; readonly conversation: string[]; readonly defaults: string[] }

export function inspect(file: string, text: string, report: Report): void {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const at = (node: ts.Node): string => `${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      if (RETIRED.some((name) => name.test(node.text))) report.retired.push(`${at(node)} ${node.text}`);
      if (node.text === "openFleet" && !FLEET_CHANGERS.has(file)) report.fleet.push(at(node));
      if (CONVERSATION_NAMES.has(node.text) && !CONVERSATION_READERS.has(file)) report.conversation.push(`${at(node)} ${node.text}`);
    }
    if (ts.isParameter(node) && node.initializer && ts.isCallExpression(node.initializer) && ts.isIdentifier(node.initializer.expression)
      && AMBIENT.has(node.initializer.expression.text) && !file.startsWith("core/client/src/runtime/")) report.defaults.push(at(node));
    ts.forEachChild(node, visit);
  };
  visit(source);
}

const empty = (): Report => ({ retired: [], fleet: [], conversation: [], defaults: [] });

describe("one fleet, no machine to stand on", () => {
  it("keeps the retired machine baseline, switching code and their renamed copies out of the screen", () => {
    const report = empty();
    for (const file of productFiles(SCREEN_ROOT)) inspect(file, readFileSync(path.join(SCREEN_ROOT, file), "utf8"), report);
    expect(report).toEqual(empty());
    for (const file of [...FLEET_CHANGERS, ...CONVERSATION_READERS]) expect(existsSync(path.join(SCREEN_ROOT, file)), `낡은 허용 경로: ${file}`).toBe(true);
  });

  it("fails when the baseline comes back under its old or a new name", () => {
    const report = empty();
    inspect("features/quota/client/example.ts", `
      const a = getActiveServer();
      const b = useCurrentMachine();
      registry.openFleet("ssh-1");
      const c = getConversationMachine();
      export function load(server = getFleetLead()) {}
    `, report);
    expect(report.retired).toHaveLength(2);
    expect(report.fleet).toHaveLength(1);
    expect(report.conversation).toHaveLength(1);
    expect(report.defaults).toHaveLength(1);
  });
});
