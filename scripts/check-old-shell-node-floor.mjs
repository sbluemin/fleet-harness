import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/**
 * Pins the old-shell Node runtime floor (docs/arch-transition-contract.md section 9):
 * shipped Desktop 0.1.0-0.49.2 embeds Node 22.23.1 on every platform, so
 * 1. runtime/fleet-console/package.json engines.node must stay satisfiable by 22.23.1
 *    (judged strictly for the `>=X.Y.Z` format; any other format fails closed), and
 * 2. runtime/fleet-core/tsup.config.ts target must not exceed node22 (22.23.1).
 */

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.dirname(scriptDir);
export const OLD_SHELL_NODE_FLOOR = Object.freeze([22, 23, 1]);
export const OLD_SHELL_NODE_FLOOR_LABEL = OLD_SHELL_NODE_FLOOR.join(".");

const GTE_SEMVER_RE = /^>=(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const TSUP_NODE_TARGET_RE = /^node(0|[1-9]\d*)(?:\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?)?$/;

export function compareSemver(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

export function judgeEnginesNodeRange(range, floor = OLD_SHELL_NODE_FLOOR) {
  if (typeof range !== "string" || range.trim().length === 0) {
    return { ok: false, reason: "engines.node is missing or empty" };
  }
  const trimmed = range.trim();
  const match = GTE_SEMVER_RE.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      reason: `engines.node "${trimmed}" uses an unsupported format (only ">=X.Y.Z" can be judged; refusing to pass silently)`,
    };
  }
  const parsed = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (compareSemver(parsed, floor) > 0) {
    return {
      ok: false,
      reason: `engines.node "${trimmed}" requires Node above the old-shell floor ${floor.join(".")}`,
    };
  }
  return { ok: true, range: trimmed, parsed };
}

export function judgeTsupNodeTarget(target, floor = OLD_SHELL_NODE_FLOOR) {
  if (typeof target !== "string" || target.trim().length === 0) {
    return { ok: false, reason: "tsup target is missing or not a string literal" };
  }
  const trimmed = target.trim();
  const match = TSUP_NODE_TARGET_RE.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      reason: `tsup target "${trimmed}" uses an unsupported format (expected "node<major>[.<minor>[.<patch>]]"; refusing to pass silently)`,
    };
  }
  const parsed = [Number(match[1]), match[2] ? Number(match[2]) : 0, match[3] ? Number(match[3]) : 0];
  if (compareSemver(parsed, floor) > 0) {
    return {
      ok: false,
      reason: `tsup target "${trimmed}" exceeds the old-shell Node floor ${floor.join(".")} (max node22)`,
    };
  }
  return { ok: true, target: trimmed, parsed };
}

export function extractTsupTargets(configText, fileName = "tsup.config.ts") {
  const source = ts.createSourceFile(fileName, configText, ts.ScriptTarget.Latest, true);
  let exportExpr = null;

  for (const statement of source.statements) {
    if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      exportExpr = unwrapDefineConfig(statement.expression);
      break;
    }
  }

  if (!exportExpr) {
    return { ok: false, targets: [], errors: ["could not locate default export in tsup.config.ts"] };
  }

  const configObjects = [];
  if (ts.isObjectLiteralExpression(exportExpr)) {
    configObjects.push(exportExpr);
  } else if (ts.isArrayLiteralExpression(exportExpr)) {
    for (const element of exportExpr.elements) {
      if (!ts.isObjectLiteralExpression(element)) {
        return { ok: false, targets: [], errors: ["tsup.config.ts config array contains a non-literal entry that cannot be statically judged"] };
      }
      configObjects.push(element);
    }
  } else {
    return { ok: false, targets: [], errors: ["tsup.config.ts default export is not a static config object or array"] };
  }

  if (configObjects.length === 0) {
    return { ok: false, targets: [], errors: ["tsup.config.ts exports an empty config array"] };
  }

  const targets = [];
  const errors = [];

  for (let i = 0; i < configObjects.length; i += 1) {
    const obj = configObjects[i];
    const targetProp = obj.properties.find(
      (prop) => ts.isPropertyAssignment(prop) && propertyNameText(prop.name) === "target",
    );
    if (!targetProp || !ts.isPropertyAssignment(targetProp)) {
      errors.push(`tsup.config.ts config[${i}] is missing an explicit target property`);
      continue;
    }
    const init = targetProp.initializer;
    if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) {
      targets.push(init.text);
    } else if (ts.isArrayLiteralExpression(init)) {
      if (init.elements.length === 0) {
        errors.push(`tsup.config.ts config[${i}] has an empty target array`);
        continue;
      }
      for (const el of init.elements) {
        if (ts.isStringLiteral(el) || ts.isNoSubstitutionTemplateLiteral(el)) {
          targets.push(el.text);
        } else {
          errors.push(`tsup.config.ts config[${i}] contains a non-literal target entry`);
        }
      }
    } else {
      errors.push(`tsup.config.ts config[${i}] target is not a string literal`);
    }
  }

  return { ok: errors.length === 0 && targets.length > 0, targets, errors };
}

function unwrapDefineConfig(expr) {
  let current = expr;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current)) {
    current = current.expression;
  }
  if (
    ts.isCallExpression(current)
    && ts.isIdentifier(current.expression)
    && current.expression.text === "defineConfig"
    && current.arguments.length >= 1
  ) {
    let arg = current.arguments[0];
    while (ts.isParenthesizedExpression(arg) || ts.isAsExpression(arg) || ts.isSatisfiesExpression(arg)) {
      arg = arg.expression;
    }
    return arg;
  }
  return current;
}

function propertyNameText(name) {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return null;
}

export function checkOldShellNodeFloor(rootDir = REPO_ROOT) {
  const resolvedRoot = path.resolve(rootDir);
  const consolePkgPath = path.join(resolvedRoot, "runtime/fleet-console/package.json");
  const coreTsupPath = path.join(resolvedRoot, "runtime/fleet-core/tsup.config.ts");
  const problems = [];

  let enginesNode = null;
  try {
    const manifest = JSON.parse(readFileSync(consolePkgPath, "utf8"));
    enginesNode = manifest?.engines?.node;
  } catch (error) {
    problems.push(`runtime/fleet-console/package.json could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (problems.length === 0) {
    const enginesResult = judgeEnginesNodeRange(enginesNode);
    if (!enginesResult.ok) {
      problems.push(`runtime/fleet-console/package.json: ${enginesResult.reason}`);
    }
  }

  let targets = [];
  try {
    const tsupText = readFileSync(coreTsupPath, "utf8");
    const extracted = extractTsupTargets(tsupText, coreTsupPath);
    for (const err of extracted.errors) {
      problems.push(`runtime/fleet-core/tsup.config.ts: ${err}`);
    }
    targets = extracted.targets;
    for (const target of targets) {
      const targetResult = judgeTsupNodeTarget(target);
      if (!targetResult.ok) {
        problems.push(`runtime/fleet-core/tsup.config.ts: ${targetResult.reason}`);
      }
    }
  } catch (error) {
    problems.push(`runtime/fleet-core/tsup.config.ts could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }

  return {
    ok: problems.length === 0,
    floor: OLD_SHELL_NODE_FLOOR_LABEL,
    enginesNode,
    targets,
    problems,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = checkOldShellNodeFloor();
  if (!result.ok) {
    console.error(`Old-shell Node floor check failed (embedded Desktop Node floor is ${result.floor}):`);
    for (const problem of result.problems) console.error(`- ${problem}`);
    process.exit(1);
  }
  console.log(`Old-shell Node floor check passed: engines.node="${result.enginesNode}", tsup target=[${result.targets.join(", ")}] <= Node ${result.floor}.`);
}
