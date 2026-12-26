import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import {
  CLIENT_STORE_CLASSIFICATION,
  NON_STORE_UTILITY_MODULES,
} from "../core/client/src/runtime/store-classification.js";

const SCREEN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function walkTsFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkTsFiles(full, acc);
    else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) acc.push(full);
  }
  return acc;
}

describe("client store classification table", () => {
  it("classifies every client module-level store/state file under core/client/src and features/*/client with zero unclassified or stale entries", () => {
    const scanRoots = [
      path.join(SCREEN_ROOT, "core/client/src"),
      path.join(SCREEN_ROOT, "features"),
    ];
    const candidates = scanRoots
      .flatMap((dir) => walkTsFiles(dir))
      .map((full) => path.relative(SCREEN_ROOT, full).replace(/\\/g, "/"))
      .filter((rel) => rel.startsWith("core/client/src/") || /^features\/[^/]+\/client\//.test(rel))
      .filter((rel) => {
        const base = path.basename(rel);
        const isNameMatch = /(^|[-.])(store|state)\.ts$/i.test(base) || /-stores?\.ts$/i.test(base);
        const src = readFileSync(path.join(SCREEN_ROOT, rel), "utf8");
        const hasListenerSet = /\bcreateListenerSet\s*\(/.test(src) || /\bnew Set<\(\) => void>/.test(src);
        return isNameMatch || hasListenerSet;
      });

    const tableByPath = new Map<string, (typeof CLIENT_STORE_CLASSIFICATION)[number]>();
    for (const entry of CLIENT_STORE_CLASSIFICATION) {
      expect(tableByPath.has(entry.path), `Duplicate classification entry: ${entry.path}`).toBe(false);
      tableByPath.set(entry.path, entry);
      expect(existsSync(path.join(SCREEN_ROOT, entry.path)), `Stale classification path: ${entry.path}`).toBe(true);
      if (entry.category === "per-server") {
        expect(typeof entry.retainKey === "string" && entry.retainKey.length > 0, `Missing retainKey for ${entry.path}`).toBe(true);
      }
      if (entry.path.startsWith("core/client/src/")) {
        expect(entry.category, `Core store must not stay reset-on-switch: ${entry.path}`).not.toBe("reset-on-switch");
      }
    }

    for (const utilPath of Object.keys(NON_STORE_UTILITY_MODULES)) {
      expect(existsSync(path.join(SCREEN_ROOT, utilPath)), `Stale NON_STORE_UTILITY_MODULES path: ${utilPath}`).toBe(true);
      expect(tableByPath.has(utilPath), `Overlap between classification table and utility list: ${utilPath}`).toBe(false);
    }

    const unclassified = candidates.filter((rel) => !tableByPath.has(rel) && !(rel in NON_STORE_UTILITY_MODULES));
    expect(unclassified, `Unclassified store/state files found: ${unclassified.join(", ")}`).toEqual([]);
  });

  it("registers every createServerBucket and ServerStore.retain key in CLIENT_STORE_CLASSIFICATION with zero unregistered or stale keys", () => {
    const walkProdTsFiles = (dir: string, acc: string[] = []): string[] => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === "tests" || entry.name === "__tests__" || entry.name === "dist") continue;
          walkProdTsFiles(full, acc);
          continue;
        }
        if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name) && !/(?:\.(?:test|spec)\.(?:ts|tsx)|\.d\.ts)$/.test(entry.name)) {
          acc.push(full);
        }
      }
      return acc;
    };

    const scanFiles = [
      ...walkProdTsFiles(path.join(SCREEN_ROOT, "core/client/src")),
      ...walkProdTsFiles(path.join(SCREEN_ROOT, "features")),
    ]
      .map((full) => path.relative(SCREEN_ROOT, full).replace(/\\/g, "/"))
      .filter((rel) => rel.startsWith("core/client/src/") || /^features\/[^/]+\/client\//.test(rel))
      .filter((rel) => rel !== "core/client/src/runtime/server-bucket.ts")
      .sort();

    const discovered: Array<{ readonly rel: string; readonly kind: "createServerBucket" | "retain"; readonly key: string | null; readonly raw: string }> = [];
    for (const rel of scanFiles) {
      const src = readFileSync(path.join(SCREEN_ROOT, rel), "utf8");
      if (!src.includes("createServerBucket") && !src.includes(".retain")) continue;
      const sf = ts.createSourceFile(
        rel,
        src,
        ts.ScriptTarget.Latest,
        true,
        rel.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      const stringConsts = new Map<string, string>();
      const collectConsts = (node: ts.Node): void => {
        if (
          ts.isVariableDeclaration(node)
          && ts.isIdentifier(node.name)
          && node.initializer
          && (ts.isStringLiteral(node.initializer) || ts.isNoSubstitutionTemplateLiteral(node.initializer))
        ) {
          stringConsts.set(node.name.text, node.initializer.text);
        }
        ts.forEachChild(node, collectConsts);
      };
      collectConsts(sf);

      const resolveKey = (expr: ts.Expression | undefined): { readonly key: string | null; readonly raw: string } => {
        if (!expr) return { key: null, raw: "<missing>" };
        if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
          return { key: expr.text, raw: expr.text };
        }
        if (ts.isIdentifier(expr) && stringConsts.has(expr.text)) {
          return { key: stringConsts.get(expr.text)!, raw: expr.text };
        }
        return { key: null, raw: expr.getText(sf) };
      };

      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node)) {
          if (
            ts.isIdentifier(node.expression)
            && node.expression.text === "createServerBucket"
            && node.arguments[0]
            && ts.isObjectLiteralExpression(node.arguments[0])
          ) {
            const keyProp = node.arguments[0].properties.find(
              (prop): prop is ts.PropertyAssignment => ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === "key",
            );
            const resolved = resolveKey(keyProp?.initializer);
            discovered.push({ rel, kind: "createServerBucket", ...resolved });
          } else if (
            ts.isPropertyAccessExpression(node.expression)
            && node.expression.name.text === "retain"
            && node.arguments.length >= 2
          ) {
            const resolved = resolveKey(node.arguments[0]);
            discovered.push({ rel, kind: "retain", ...resolved });
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }

    expect(discovered.length).toBeGreaterThan(20);

    const unresolved = discovered
      .filter((item) => item.key === null)
      .map((item) => `${item.rel} (${item.kind}: ${item.raw})`);
    expect(unresolved, `Unresolvable createServerBucket/retain key expressions:\n${unresolved.join("\n")}`).toEqual([]);

    const perServerByPath = new Map<string, string>();
    const perServerKeys = new Set<string>();
    for (const entry of CLIENT_STORE_CLASSIFICATION) {
      if (entry.category === "per-server" && entry.retainKey) {
        perServerByPath.set(entry.path, entry.retainKey);
        perServerKeys.add(entry.retainKey);
      }
    }

    const unregistered: string[] = [];
    const seenKeys = new Set<string>();
    for (const item of discovered) {
      if (item.key === null) continue;
      seenKeys.add(item.key);
      const registeredKey = perServerByPath.get(item.rel);
      if (registeredKey !== item.key) {
        unregistered.push(`${item.rel} uses "${item.key}" (${item.kind}), table has ${registeredKey ? `"${registeredKey}"` : "<missing>"}`);
      }
    }
    expect(unregistered, `Unregistered or mismatched createServerBucket/retain keys:\n${unregistered.join("\n")}`).toEqual([]);

    const staleKeys = [...perServerKeys].filter((key) => !seenKeys.has(key));
    expect(staleKeys, `Stale per-server retainKey(s) in CLIENT_STORE_CLASSIFICATION with no createServerBucket/retain caller: ${staleKeys.join(", ")}`).toEqual([]);
  });
});
