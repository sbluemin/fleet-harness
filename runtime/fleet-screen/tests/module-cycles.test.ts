import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * `runtime/fleet-screen` 정적 값 import 순환 래칫.
 *
 * 검사 범위: `runtime/fleet-screen` 제품 코드 전체(시험·`.d.ts`·빌드 산출물 제외).
 * - TS AST로 런타임 모듈 평가 순서에 참여하는 정적 값 간선(`import`, `export ... from`)만 따른다.
 *   (`import type`, `export type`, 전부 `type` 지정자인 import/export, 동적 `import()`는 제외.)
 * - Tarjan SCC로 비자명 강연결성분(`|SCC| > 1` 또는 자기 순환) 안의 모든 간선(`from -> to`)을 뽑는다.
 * - 기존 순환 간선은 아래 허용 목록에 까닭과 함께 고정한다.
 *   - 목록 밖의 새 순환 간선이 하나라도 생기면 실패(새 순환·기존 순환 확장 차단).
 *   - 목록 안 간선이 더 이상 순환에 속하지 않으면 실패(낡은 허용 목록 차단 — 목록은 줄기만 한다).
 */

const SCREEN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const SKIPPED_DIR_NAMES = new Set(["tests", "__tests__", "dist", "node_modules", "coverage", ".turbo"]);
const CODE_FILE_RE = /\.[cm]?[jt]sx?$/;
const TEST_OR_DTS_RE = /(?:\.(?:test|spec)\.[cm]?[jt]sx?|\.d\.[cm]?ts)$/;

const SELF_PACKAGE_EXPORTS: Readonly<Record<string, string>> = {
  "@fleet-console/screen": "index.ts",
  "@fleet-console/screen/connection": "connection/index.ts",
  "@fleet-console/screen/fonts": "fonts.ts",
  "@fleet-console/screen/slots": "slots/index.ts",
  "@fleet-console/screen/storage": "core/client/src/runtime/screen-storage.ts",
  "@fleet-console/screen/testing": "core/client/src/runtime/fake-slots.ts",
};

interface AllowedCycleGroup {
  readonly id: string;
  readonly reason: string;
  readonly edges: readonly string[];
}

/**
 * 기존 정적 값 순환 허용 목록(`2e6a6282a` 기준 7개 SCC, 63개 파일, 121개 간선).
 * 새 간선을 추가하지 말고, 순환을 끊을 때마다 여기서 간선을 제거한다.
 */
const ALLOWED_CYCLE_GROUPS: readonly AllowedCycleGroup[] = [
  {
    id: "scc-1-feature-registry-and-chrome-hub",
    reason: "기존 조합 레지스트리(feature-registry·pane-registry·mobile-sheet-host)와 기능 표면(workspace·settings·commodore·browser) 간 상호 참조",
    edges: [
      "core/client/src/chrome/mobile/mobile-archived-finished.tsx -> core/client/src/chrome/mobile/mobile-destinations.ts",
      "core/client/src/chrome/mobile/mobile-archived-finished.tsx -> core/client/src/chrome/pane/pane-registry.ts",
      "core/client/src/chrome/mobile/mobile-commander-actions.tsx -> core/client/src/chrome/mobile/mobile-sheet-host.tsx",
      "core/client/src/chrome/mobile/mobile-commander-list.tsx -> core/client/src/chrome/mobile/mobile-commander-actions.tsx",
      "core/client/src/chrome/mobile/mobile-commander-list.tsx -> core/client/src/chrome/mobile/mobile-conversation-row.tsx",
      "core/client/src/chrome/mobile/mobile-commander-list.tsx -> features/workspace/client/sidebar/side-bar-cluster-row.tsx",
      "core/client/src/chrome/mobile/mobile-commander-sheet.tsx -> core/client/src/chrome/mobile/mobile-commander-actions.tsx",
      "core/client/src/chrome/mobile/mobile-commander-sheet.tsx -> core/client/src/chrome/mobile/mobile-sheet-host.tsx",
      "core/client/src/chrome/mobile/mobile-commander-sheet.tsx -> features/workspace/client/commander-tab/commander-list.tsx",
      "core/client/src/chrome/mobile/mobile-commodore-sessions.tsx -> core/client/src/chrome/mobile/mobile-archived-finished.tsx",
      "core/client/src/chrome/mobile/mobile-commodore-sessions.tsx -> core/client/src/chrome/mobile/mobile-commander-list.tsx",
      "core/client/src/chrome/mobile/mobile-commodore-sessions.tsx -> core/client/src/chrome/mobile/mobile-destinations.ts",
      "core/client/src/chrome/mobile/mobile-commodore-sessions.tsx -> core/client/src/chrome/pane/pane-registry.ts",
      "core/client/src/chrome/mobile/mobile-commodore-sessions.tsx -> features/workspace/client/command-board/command-board.tsx",
      "core/client/src/chrome/mobile/mobile-commodore-sessions.tsx -> features/workspace/client/commander-tab/commander-rows.ts",
      "core/client/src/chrome/mobile/mobile-commodore-sessions.tsx -> features/workspace/client/objective-clusters.ts",
      "core/client/src/chrome/mobile/mobile-conversation-row.tsx -> features/workspace/client/objective-clusters.ts",
      "core/client/src/chrome/mobile/mobile-destinations.ts -> core/client/src/chrome/pane/pane-registry.ts",
      "core/client/src/chrome/mobile/mobile-destinations.ts -> core/client/src/integration/feature-registry.ts",
      "core/client/src/chrome/mobile/mobile-destinations.ts -> features/settings/client/settings-pane.tsx",
      "core/client/src/chrome/mobile/mobile-settings-page.tsx -> core/client/src/integration/feature-registry.ts",
      "core/client/src/chrome/mobile/mobile-settings-page.tsx -> features/settings/client/sections.tsx",
      "core/client/src/chrome/mobile/mobile-sheet-host.tsx -> core/client/src/chrome/mobile/mobile-destinations.ts",
      "core/client/src/chrome/mobile/mobile-sheet-host.tsx -> core/client/src/chrome/mobile/mobile-settings-page.tsx",
      "core/client/src/chrome/mobile/mobile-sheet-host.tsx -> core/client/src/integration/use-host-capabilities.ts",
      "core/client/src/chrome/mobile/mobile-sheet-host.tsx -> features/commodore/client/taskforce/taskforce.tsx",
      "core/client/src/chrome/pane/expanded-pane-surface.tsx -> core/client/src/chrome/pane/pane-body.tsx",
      "core/client/src/chrome/pane/expanded-pane-surface.tsx -> core/client/src/chrome/pane/pane-registry.ts",
      "core/client/src/chrome/pane/pane-body.tsx -> core/client/src/integration/use-host-capabilities.ts",
      "core/client/src/chrome/pane/pane-registry.ts -> core/client/src/integration/feature-registry.ts",
      "core/client/src/chrome/pane/pane-registry.ts -> features/settings/client/settings-pane.tsx",
      "core/client/src/integration/execution.tsx -> features/browser/client/browser-session-host.tsx",
      "core/client/src/integration/feature-registry.ts -> core/client/src/chrome/mobile/mobile-commander-sheet.tsx",
      "core/client/src/integration/feature-registry.ts -> core/client/src/chrome/mobile/mobile-commodore-sessions.tsx",
      "core/client/src/integration/feature-registry.ts -> core/client/src/chrome/mobile/mobile-sheet-host.tsx",
      "core/client/src/integration/feature-registry.ts -> core/client/src/chrome/pane/expanded-pane-surface.tsx",
      "core/client/src/integration/feature-registry.ts -> core/client/src/integration/execution.tsx",
      "core/client/src/integration/feature-registry.ts -> features/commodore/client/index.tsx",
      "core/client/src/integration/feature-registry.ts -> features/workspace/client/commander-tab/commander-tasks-list.tsx",
      "core/client/src/integration/use-host-capabilities.ts -> core/client/src/chrome/pane/pane-registry.ts",
      "features/browser/client/browser-session-host.tsx -> features/browser/client/browser-shortcuts-sync.ts",
      "features/browser/client/browser-shortcuts-sync.ts -> core/client/src/integration/feature-registry.ts",
      "features/commodore/client/commodore-context-rail.tsx -> features/commodore/client/taskforce/taskforce.tsx",
      "features/commodore/client/index.tsx -> features/commodore/client/commodore-context-rail.tsx",
      "features/commodore/client/index.tsx -> features/commodore/client/taskforce/taskforce.tsx",
      "features/commodore/client/taskforce/taskforce.tsx -> features/workspace/client/sidebar/group-context-menu.tsx",
      "features/settings/client/sections.tsx -> features/settings/client/shortcuts-section.tsx",
      "features/settings/client/settings-pane.tsx -> core/client/src/integration/feature-registry.ts",
      "features/settings/client/settings-pane.tsx -> features/settings/client/sections.tsx",
      "features/settings/client/shortcuts-section.tsx -> core/client/src/integration/feature-registry.ts",
      "features/workspace/client/command-board/command-board-data.ts -> features/workspace/client/objective-clusters.ts",
      "features/workspace/client/command-board/command-board.tsx -> features/workspace/client/command-board/command-board-data.ts",
      "features/workspace/client/commander-tab/commander-list.tsx -> features/workspace/client/commander-tab/commander-rows.ts",
      "features/workspace/client/commander-tab/commander-list.tsx -> features/workspace/client/objective-clusters.ts",
      "features/workspace/client/commander-tab/commander-list.tsx -> features/workspace/client/sidebar/side-bar-cluster-row.tsx",
      "features/workspace/client/commander-tab/commander-rows.ts -> features/workspace/client/objective-clusters.ts",
      "features/workspace/client/commander-tab/commander-rows.ts -> features/workspace/client/sidebar/side-bar-cluster-row.tsx",
      "features/workspace/client/commander-tab/commander-tasks-list.tsx -> features/workspace/client/commander-tab/commander-list.tsx",
      "features/workspace/client/commander-tab/commander-tasks-list.tsx -> features/workspace/client/objective-clusters.ts",
      "features/workspace/client/objective-clusters.ts -> core/client/src/integration/feature-registry.ts",
      "features/workspace/client/sidebar/group-context-menu.tsx -> core/client/src/integration/feature-registry.ts",
      "features/workspace/client/sidebar/side-bar-cluster-row.tsx -> core/client/src/integration/feature-registry.ts",
      "features/workspace/client/sidebar/side-bar-cluster-row.tsx -> features/workspace/client/objective-clusters.ts",
    ],
  },
  {
    id: "scc-2-core-store-settings-commodore-list",
    reason: "기존 코어 스토어(store·viewed-theater·mobile-store·objective-search)와 전역 설정·사령관 목록·소유자 조회 간 상호 참조",
    edges: [
      "core/client/src/chrome/mobile/mobile-objective-url.ts -> core/client/src/chrome/mobile/mobile-store.ts",
      "core/client/src/chrome/mobile/mobile-store.ts -> core/client/src/integration/viewed-theater.ts",
      "core/client/src/i18n/index.ts -> features/settings/client/global-settings-store.ts",
      "core/client/src/integration/objective-search.ts -> features/commodore/client/commodore-list.ts",
      "core/client/src/integration/objective-search.ts -> features/execution/client/objective-activity.ts",
      "core/client/src/integration/objective-search.ts -> features/settings/client/global-settings-store.ts",
      "core/client/src/integration/store.ts -> core/client/src/integration/objective-search.ts",
      "core/client/src/integration/store.ts -> features/commodore/client/commodore-list.ts",
      "core/client/src/integration/store.ts -> features/commodore/client/theater-owner.ts",
      "core/client/src/integration/store.ts -> features/onboarding/client/seen-store.ts",
      "core/client/src/integration/store.ts -> features/settings/client/global-settings-store.ts",
      "core/client/src/integration/viewed-theater.ts -> core/client/src/chrome/mobile/mobile-objective-url.ts",
      "core/client/src/integration/viewed-theater.ts -> core/client/src/chrome/mobile/mobile-store.ts",
      "core/client/src/integration/viewed-theater.ts -> core/client/src/integration/store.ts",
      "core/client/src/integration/viewed-theater.ts -> features/commodore/client/commodore-list.ts",
      "features/commodore/client/commodore-list.ts -> core/client/src/integration/store.ts",
      "features/commodore/client/theater-owner.ts -> core/client/src/integration/viewed-theater.ts",
      "features/commodore/client/theater-owner.ts -> features/commodore/client/commodore-list.ts",
      "features/execution/client/objective-activity.ts -> core/client/src/i18n/index.ts",
      "features/execution/client/objective-activity.ts -> features/settings/client/global-settings-store.ts",
      "features/onboarding/client/seen-store.ts -> features/settings/client/global-settings-store.ts",
      "features/settings/client/global-settings-store.ts -> core/client/src/integration/store.ts",
    ],
  },
  {
    id: "scc-3-core-sse-and-archive",
    reason: "SSE 재연결·복귀가 보관함 갱신을 호출하고 보관함 스토어가 서버별 SSE 채널·재연결을 구독함",
    edges: [
      "core/client/src/integration/objective-archive.ts -> core/client/src/integration/objective-records-sse.ts",
      "core/client/src/integration/objective-records-sse.ts -> core/client/src/integration/objective-archive.ts",
    ],
  },
  {
    id: "scc-4-commodore-conversation-ui",
    reason: "사령관 대화·인박스·머리글·참조 입력·원장 컴포넌트 간 기존 상호 참조",
    edges: [
      "features/commodore/client/commodore-chat.ts -> features/commodore/client/commodore-header.tsx",
      "features/commodore/client/commodore-cli-status.tsx -> features/commodore/client/commodore-chat.ts",
      "features/commodore/client/commodore-composer-settings.tsx -> features/commodore/client/commodore-inbox-section.tsx",
      "features/commodore/client/commodore-conversation.tsx -> features/commodore/client/commodore-chat.ts",
      "features/commodore/client/commodore-conversation.tsx -> features/commodore/client/commodore-cli-status.tsx",
      "features/commodore/client/commodore-conversation.tsx -> features/commodore/client/commodore-composer-settings.tsx",
      "features/commodore/client/commodore-conversation.tsx -> features/commodore/client/commodore-header.tsx",
      "features/commodore/client/commodore-conversation.tsx -> features/commodore/client/commodore-inbox-section.tsx",
      "features/commodore/client/commodore-conversation.tsx -> features/commodore/client/commodore-peer-ledger.tsx",
      "features/commodore/client/commodore-conversation.tsx -> features/commodore/client/commodore-reference-input.tsx",
      "features/commodore/client/commodore-conversation.tsx -> features/commodore/client/openui-ports.ts",
      "features/commodore/client/commodore-header.tsx -> features/commodore/client/commodore-conversation.tsx",
      "features/commodore/client/commodore-inbox-section.tsx -> features/commodore/client/commodore-chat.ts",
      "features/commodore/client/commodore-inbox-section.tsx -> features/commodore/client/commodore-cli-status.tsx",
      "features/commodore/client/commodore-inbox-section.tsx -> features/commodore/client/commodore-conversation.tsx",
      "features/commodore/client/commodore-inbox-section.tsx -> features/commodore/client/commodore-header.tsx",
      "features/commodore/client/commodore-inbox-section.tsx -> features/commodore/client/commodore-reference-input.tsx",
      "features/commodore/client/commodore-inbox-section.tsx -> features/commodore/client/openui-ports.ts",
      "features/commodore/client/commodore-peer-ledger.tsx -> features/commodore/client/commodore-chat.ts",
      "features/commodore/client/commodore-peer-ledger.tsx -> features/commodore/client/commodore-reference-input.tsx",
      "features/commodore/client/commodore-reference-input.tsx -> features/commodore/client/commodore-conversation.tsx",
      "features/commodore/client/openui-ports.ts -> features/commodore/client/commodore-reference-input.tsx",
    ],
  },
  {
    id: "scc-5-objectives-board-actions-and-inbox",
    reason: "목표 보드 어댑터(board-commodore)·행동(board-actions)·인계 인박스/후속 컴포넌트 간 기존 상호 참조",
    edges: [
      "features/objectives/client/board-actions.tsx -> features/objectives/client/board-commodore.tsx",
      "features/objectives/client/board-commodore.tsx -> features/objectives/client/conversation.ts",
      "features/objectives/client/board-commodore.tsx -> features/objectives/client/handed-followups.tsx",
      "features/objectives/client/board-commodore.tsx -> features/objectives/client/handed-inbox.tsx",
      "features/objectives/client/conversation.ts -> features/objectives/client/board-commodore.tsx",
      "features/objectives/client/handed-followups.tsx -> features/objectives/client/board-actions.tsx",
      "features/objectives/client/handed-inbox.tsx -> features/objectives/client/board-actions.tsx",
    ],
  },
  {
    id: "scc-6-objectives-panel-and-fresh-conversation",
    reason: "목표 패널(objectives-panel)과 새 대화 표면(fresh-conversation) 간 기존 2파일 UI 상호 참조",
    edges: [
      "features/objectives/client/fresh-conversation.tsx -> features/objectives/client/objectives-panel.tsx",
      "features/objectives/client/objectives-panel.tsx -> features/objectives/client/fresh-conversation.tsx",
    ],
  },
  {
    id: "scc-7-sidebar-row-rendering",
    reason: "사이드바 본체·통합 섹션·원격 행 렌더러 간 기존 3파일 순환",
    edges: [
      "features/workspace/client/sidebar/objective-records-side-bar.tsx -> features/workspace/client/sidebar/unified-sidebar-sections.tsx",
      "features/workspace/client/sidebar/remote-sidebar-row.tsx -> features/workspace/client/sidebar/objective-records-side-bar.tsx",
      "features/workspace/client/sidebar/unified-sidebar-sections.tsx -> features/workspace/client/sidebar/remote-sidebar-row.tsx",
    ],
  },
];

function collectProductFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIPPED_DIR_NAMES.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectProductFiles(full, out);
    } else if (CODE_FILE_RE.test(entry.name) && !TEST_OR_DTS_RE.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function resolveScreenModule(fromFile: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith(".")) {
    base = path.resolve(path.dirname(fromFile), specifier);
  } else if (specifier in SELF_PACKAGE_EXPORTS) {
    base = path.join(SCREEN_ROOT, SELF_PACKAGE_EXPORTS[specifier]!);
  } else {
    return null;
  }

  const withoutExt = base.replace(/\.[cm]?[jt]sx?$/, "");
  const candidates = [
    `${withoutExt}.ts`,
    `${withoutExt}.tsx`,
    `${withoutExt}.mts`,
    `${withoutExt}.cts`,
    `${withoutExt}.js`,
    `${withoutExt}.jsx`,
    `${withoutExt}.mjs`,
    `${withoutExt}.cjs`,
    base,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
    path.join(base, "index.js"),
    path.join(base, "index.mjs"),
  ];
  for (const candidate of candidates) {
    if (
      candidate.startsWith(SCREEN_ROOT + path.sep)
      && existsSync(candidate)
      && statSync(candidate).isFile()
    ) {
      return candidate;
    }
  }
  return null;
}

function isStaticValueImport(node: ts.ImportDeclaration): boolean {
  if (!node.importClause) return true; // side-effect import "./mod"
  if (node.importClause.isTypeOnly) return false;
  if (node.importClause.name) return true;
  const bindings = node.importClause.namedBindings;
  if (!bindings) return false;
  if (ts.isNamespaceImport(bindings)) return true;
  return bindings.elements.some((element) => !element.isTypeOnly);
}

function isStaticValueExport(node: ts.ExportDeclaration): boolean {
  if (node.isTypeOnly) return false;
  if (!node.exportClause) return true; // export * from "./mod"
  if (ts.isNamespaceExport(node.exportClause)) return true;
  return node.exportClause.elements.some((element) => !element.isTypeOnly);
}

function toRel(absPath: string): string {
  return path.relative(SCREEN_ROOT, absPath).split(path.sep).join("/");
}

function buildStaticValueGraph(rootDir: string): ReadonlyMap<string, readonly string[]> {
  const files = collectProductFiles(rootDir).sort();
  const fileSet = new Set(files);
  const adjacency = new Map<string, readonly string[]>();

  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const deps = new Set<string>();
    for (const stmt of source.statements) {
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier) && isStaticValueImport(stmt)) {
        const target = resolveScreenModule(file, stmt.moduleSpecifier.text);
        if (target && fileSet.has(target)) deps.add(toRel(target));
      } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier) && isStaticValueExport(stmt)) {
        const target = resolveScreenModule(file, stmt.moduleSpecifier.text);
        if (target && fileSet.has(target)) deps.add(toRel(target));
      }
    }
    adjacency.set(toRel(file), [...deps].sort());
  }
  return adjacency;
}

/**
 * Tarjan SCC로 비자명 강연결성분과 순환 참여 간선(`from -> to`)을 계산한다.
 * 어떤 간선이 적어도 하나의 방향 순환에 속할 필요충분조건은 두 끝점이 같은 비자명 SCC에 속하는 것이다.
 */
function findCycleEdges(adjacency: ReadonlyMap<string, readonly string[]>): {
  readonly sccs: readonly (readonly string[])[];
  readonly edges: readonly string[];
} {
  let nextIndex = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];

  const strongConnect = (node: string): void => {
    indices.set(node, nextIndex);
    lowlink.set(node, nextIndex);
    nextIndex += 1;
    stack.push(node);
    onStack.add(node);

    for (const target of adjacency.get(node) ?? []) {
      if (!indices.has(target)) {
        strongConnect(target);
        lowlink.set(node, Math.min(lowlink.get(node)!, lowlink.get(target)!));
      } else if (onStack.has(target)) {
        lowlink.set(node, Math.min(lowlink.get(node)!, indices.get(target)!));
      }
    }

    if (lowlink.get(node) === indices.get(node)) {
      const component: string[] = [];
      for (;;) {
        const popped = stack.pop()!;
        onStack.delete(popped);
        component.push(popped);
        if (popped === node) break;
      }
      if (component.length > 1 || (adjacency.get(node) ?? []).includes(node)) {
        component.sort();
        sccs.push(component);
      }
    }
  };

  for (const node of [...adjacency.keys()].sort()) {
    if (!indices.has(node)) strongConnect(node);
  }
  sccs.sort((a, b) => a[0]!.localeCompare(b[0]!));

  const edges: string[] = [];
  for (const component of sccs) {
    const members = new Set(component);
    for (const from of component) {
      for (const to of adjacency.get(from) ?? []) {
        if (members.has(to)) edges.push(`${from} -> ${to}`);
      }
    }
  }
  edges.sort();
  return { sccs, edges };
}

describe("fleet-screen static value-import module cycle ratchet", () => {
  it("detects new cycles, self-loops, and stale allowlist entries in synthetic graphs", () => {
    const dag = new Map<string, readonly string[]>([
      ["a.ts", ["b.ts"]],
      ["b.ts", ["c.ts"]],
      ["c.ts", []],
    ]);
    expect(findCycleEdges(dag)).toEqual({ sccs: [], edges: [] });

    const twoCycle = new Map<string, readonly string[]>([
      ["a.ts", ["b.ts"]],
      ["b.ts", ["a.ts"]],
    ]);
    expect(findCycleEdges(twoCycle)).toEqual({
      sccs: [["a.ts", "b.ts"]],
      edges: ["a.ts -> b.ts", "b.ts -> a.ts"],
    });

    const selfLoop = new Map<string, readonly string[]>([["a.ts", ["a.ts"]]]);
    expect(findCycleEdges(selfLoop)).toEqual({
      sccs: [["a.ts"]],
      edges: ["a.ts -> a.ts"],
    });
  });

  it("blocks new static value-import cycles and fails on stale allowlist entries", () => {
    const allowSet = new Set<string>();
    const duplicateAllowEntries: string[] = [];
    for (const group of ALLOWED_CYCLE_GROUPS) {
      expect(group.reason.trim().length, `allowlist group ${group.id} must state a reason`).toBeGreaterThan(0);
      for (const edge of group.edges) {
        if (allowSet.has(edge)) duplicateAllowEntries.push(edge);
        allowSet.add(edge);
      }
    }
    expect(duplicateAllowEntries, "duplicate entries in ALLOWED_CYCLE_GROUPS").toEqual([]);

    const adjacency = buildStaticValueGraph(SCREEN_ROOT);
    const { sccs, edges } = findCycleEdges(adjacency);
    const observedSet = new Set(edges);

    const newCycleEdges = edges.filter((edge) => !allowSet.has(edge));
    const staleAllowEntries = [...allowSet].filter((edge) => !observedSet.has(edge)).sort();

    // `objectives-state.ts`는 2e747b8e6으로 순환에서 완전히 벗어났으므로 어떤 순환에도 다시 들어갈 수 없다.
    const objState = "features/objectives/client/objectives-state.ts";
    const objStateScc = sccs.find((comp) => comp.includes(objState));
    expect(objStateScc, "objectives-state.ts must not participate in any module cycle").toBeUndefined();

    expect(
      newCycleEdges,
      `New static value-import cycle edge(s) introduced in runtime/fleet-screen (break the cycle instead of adding to allowlist):\n${newCycleEdges.join("\n")}`,
    ).toEqual([]);

    expect(
      staleAllowEntries,
      `Stale module-cycle allowlist entries (cycle was broken — remove them from ALLOWED_CYCLE_GROUPS):\n${staleAllowEntries.join("\n")}`,
    ).toEqual([]);
  });
});
