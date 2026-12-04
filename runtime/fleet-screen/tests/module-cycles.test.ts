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
 * - 허용 예외 없이 모든 런타임 순환 간선을 차단한다.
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
  it("distinguishes acyclic graphs, cycles, and self-loops", () => {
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

  it("rejects every static value-import cycle in product code", () => {
    const { edges } = findCycleEdges(buildStaticValueGraph(SCREEN_ROOT));
    expect(edges, `Static value-import cycle(s) in runtime/fleet-screen:\n${edges.join("\n")}`).toEqual([]);
  });
});
