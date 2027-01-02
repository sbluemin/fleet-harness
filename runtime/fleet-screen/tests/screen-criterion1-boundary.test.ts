import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * 성공 기준 1(화면 패키지의 직접 네트워크·플랫폼 판별·계약 경로 직접 열기 차단) 경계 시험.
 *
 * 검사 범위: `runtime/fleet-screen` 제품 코드 전체(`connection/**`, 시험 파일, 빌드 산출물 제외).
 * 1. 직접 네트워크(`fetch`, `window/globalThis.fetch`, `new WebSocket`, `new EventSource`,
 *    `new XMLHttpRequest`, `navigator.sendBeacon`): 영구 허용은 `public-read.ts` 한 파일뿐.
 * 2. 플랫폼 판별·데스크톱/모바일 전용 코드(`navigator.platform`, `userAgent`, `isDesktopShell`,
 *    `data-desktop-`, `dataset.desktop*` 등): 영구 허용은 `keyboard-convention.ts` 한 파일뿐.
 * 3. 문서가 계약 경로(`"/api/v1/..."`)를 `src`/`href`/`srcSet`/`poster`/`window.open`/`new URL`로
 *    직접 여는 곳(연결 객체 `serverMediaUrl`/`mediaUrl` 없이): 영구 허용 0건.
 *
 * 아직 전환 중인 파일은 각 "남은 목록"에 명시한다. 목록 밖에서 새로 걸리면 실패하고,
 * 목록 안 파일이 더 이상 걸리지 않으면 "남은 목록에서 빼라"로 실패해 목록이 줄기만 하게 강제한다.
 */

const SCREEN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const SKIPPED_DIR_NAMES = new Set(["tests", "__tests__", "dist", "node_modules", "coverage", ".turbo"]);
const CODE_FILE_RE = /\.[cm]?[jt]sx?$/;
const TEST_OR_DTS_RE = /(?:\.(?:test|spec)\.[cm]?[jt]sx?|\.d\.[cm]?ts)$/;

const PERMANENT_NETWORK_ALLOW = new Set<string>([
  // 계약 7절 규칙 2(PUBLIC_READ_ADDRESSES): 자격 없는 공개 읽기 GET과 기기 캐시만 담당.
  "core/client/src/runtime/public-read.ts",
]);

/** 전환 진행 중인 직접 네트워크 파일 — 터미널 소켓 전환으로 0건 도달, 빈 목록 유지. */
const REMAINING_NETWORK_FILES = new Set<string>([]);

const PERMANENT_PLATFORM_ALLOW = new Set<string>([
  // 계약 6절(v0.20): OS 키보드 관례(⌘/Ctrl, Windows 터미널 선택 복사)만 읽는 단일 모듈.
  "core/client/src/runtime/keyboard-convention.ts",
]);

/** 전환 진행 중인 플랫폼 판별·옛 셸 플래그·네이티브 다리 파일 — M2 삭제 완료로 0건 도달, 빈 목록 유지. */
const REMAINING_PLATFORM_FILES = new Set<string>([]);

const PERMANENT_DOCUMENT_API_URL_ALLOW = new Set<string>();

/** 전환 진행 중인 계약 경로 직접 열기 파일 — `b4ac149f8`로 0건 도달, 빈 목록 유지. */
const REMAINING_DOCUMENT_API_URL_FILES = new Set<string>([]);

/**
 * `createPortal(` 영구 허용 목록 — 단일 팝업 관문 1곳 + 팝업이 아닌 DOM 자리 꽂기만 허용한다.
 * 모든 팝업·모달·시트·툴팁은 `@fleet-console/ui/popup-layer`의 `<PopupPortal>`을 거쳐야 한다.
 */
const PERMANENT_CREATE_PORTAL_ALLOW = new Set<string>([
  // 단일 팝업 포털 관문(`PopupPortal`) — 모든 팝업·모달·시트·툴팁이 통과하는 유일한 `createPortal` 출구.
  "foundation/ui/popup-layer.tsx",
  // 팝업 아님: Objective 본문을 언마운트하지 않고 대화 슬롯과 대기 영역 사이에서 옮긴다.
  "core/client/src/chrome/pane/objective-body-pool.tsx",
  // 팝업 아님: 공용 `contenteditable` 리치 입력창의 토큰 노드에 인라인 아이콘을 꽂음.
  "features/execution/client/composer-primitives/rich-inline-editor.tsx",
  // 팝업 아님: 대화 화면 상단 알약 도구를 헤더 띠 슬롯에 꽂음.
  // 팝업 아님: 물러난 대화(`inert`) 옆 자리에 채팅창의 플로우를 꽂음.
  "core/client/src/app/companion-admiral.tsx",
  // 팝업 아님: 바탕화면에 꺼낸 사령관의 퀵 입력을 투명한 창의 카드에 놓음.
  "core/client/src/app/companion-commodore-quick.tsx",
  // 팝업 아님: 콘솔 창이 열려 있는 동안 투명 패널의 자식 문서(`popup.html?slot=quick`)에 퀵 입력 셸을 놓음.
  "core/client/src/app/screen-window-frame.tsx",
  // 팝업 아님: 더 월드 위쪽 막대가 내준 자리에 집중 시간의 남은 시각을 꽂음.
  "features/the-world/client/surfaces/world-focus-timer.tsx",
  // 팝업 아님: 바탕화면에서는 설정이 떠 있는 창이 아니라 가운데 칸을 채움.
  "features/settings/client/settings-modal.tsx",
  // 팝업 아님: 바탕화면에서는 결과 보기가 가운데 칸을 채움.
  "core/client/src/chrome/media-viewer/unified-media-viewer.tsx",
]);

interface Finding {
  readonly file: string;
  readonly line: number;
  readonly detail: string;
}

const GLOBAL_OBJECTS = new Set(["window", "globalThis", "self"]);
const NETWORK_CONSTRUCTORS = new Set(["WebSocket", "EventSource", "XMLHttpRequest"]);
const NETWORK_GLOBAL_PROPS = new Set(["fetch", "WebSocket", "EventSource", "XMLHttpRequest"]);
const PLATFORM_NAVIGATOR_PROPS = new Set([
  "platform",
  "userAgent",
  "userAgentData",
  "appVersion",
  "vendor",
  "oscpu",
  "maxTouchPoints",
]);
const PLATFORM_SHELL_IDENTIFIERS = new Set([
  "isDesktopShell",
  "isMobileShell",
  "isFleetDesktopShell",
  "isFleetMobileShell",
]);
const PLATFORM_GLOBAL_PROPS = new Set([
  "fleetDesktop",
  "fleetMobile",
  "desktopShell",
  "__FLEET_DESKTOP__",
  "__FLEET_MOBILE__",
  "electron",
  "webkit",
]);
/** 수신 객체(`window`·`scope` 별칭 무관)의 네이티브 셸·WebView 다리 속성. */
const NATIVE_BRIDGE_PROPS = new Set([
  "webkit",
  "messageHandlers",
  "ReactNativeWebView",
  "fleetAppearance",
  "fleetDesktop",
  "fleetMobile",
  "desktopShell",
  "__FLEET_DESKTOP__",
  "__FLEET_MOBILE__",
]);
const DOM_URL_JSX_ATTRS = new Set(["src", "href", "srcSet", "poster"]);
const DOM_URL_PROP_NAMES = new Set(["src", "href", "srcset", "srcSet", "poster"]);
const SAFE_SERVER_CALL_NAMES = new Set([
  "requestServer",
  "serverMediaUrl",
  "serverRequest",
  "serverEvents",
  "serverSocket",
]);

/** AST 파싱 전 명백히 무관한 파일을 건너뛰기 위한 빠른 보수적 부분문자열 사전 필터. */
const BASE_PREFILTER_RE = /fetch|WebSocket|EventSource|XMLHttpRequest|sendBeacon|navigator|userAgent|DesktopShell|MobileShell|data-desktop-|dataset\.desktop|data-covers-native-view|covers-native|native-view|coversNative|fleetDesktop|fleetMobile|desktopShell|__FLEET_|__fleetMobile|__fleetDesktop|electron|webkit|messageHandlers|ReactNativeWebView|fleetAppearance|\/api\/v1\//;

function walkProductionFiles(dir: string, relPrefix = ""): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      // 최상위 `connection/`은 연결 객체 구현 자체이므로 제외한다.
      if (rel === "connection" || SKIPPED_DIR_NAMES.has(entry.name)) continue;
      results.push(...walkProductionFiles(full, rel));
      continue;
    }
    if (!entry.isFile()) continue;
    if (TEST_OR_DTS_RE.test(entry.name)) continue;
    if (CODE_FILE_RE.test(entry.name) || entry.name.endsWith(".css")) {
      results.push(rel);
    }
  }
  return results.sort();
}

function scriptKindFor(relPath: string): ts.ScriptKind {
  if (relPath.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (relPath.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (relPath.endsWith(".js") || relPath.endsWith(".mjs") || relPath.endsWith(".cjs")) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function lineOf(sourceFile: ts.SourceFile, pos: number): number {
  return sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
}

function isInsideTypePosition(node: ts.Node): boolean {
  let current: ts.Node | undefined = node;
  while (current) {
    if (ts.isTypeNode(current) || ts.isInterfaceDeclaration(current) || ts.isTypeAliasDeclaration(current)) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function propertyKeyName(node: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | null {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  const arg = node.argumentExpression;
  if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) return arg.text;
  return null;
}

function isApiV1LiteralText(text: string): boolean {
  return text.startsWith("/api/v1/");
}

function containsApiV1Literal(node: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n)) {
      if (isApiV1LiteralText(n.text)) {
        found = true;
        return;
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

function isMediaUrlCall(node: ts.CallExpression, localMediaWrappers?: ReadonlySet<string>): boolean {
  if (ts.isIdentifier(node.expression)) {
    if (node.expression.text === "serverMediaUrl") return true;
    if (localMediaWrappers?.has(node.expression.text)) return true;
  }
  if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "mediaUrl") return true;
  return false;
}

function containsMediaUrlCall(node: ts.Node, localMediaWrappers?: ReadonlySet<string>): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isCallExpression(n) && isMediaUrlCall(n, localMediaWrappers)) {
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

function containsJsx(node: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) {
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

function containsServerTransportCall(node: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isCallExpression(n)) {
      if (ts.isIdentifier(n.expression) && SAFE_SERVER_CALL_NAMES.has(n.expression.text)) {
        found = true;
        return;
      }
      if (
        ts.isPropertyAccessExpression(n.expression)
        && (n.expression.name.text === "mediaUrl" || n.expression.name.text === "request" || n.expression.name.text === "fetch")
      ) {
        found = true;
        return;
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

function isExportedStatement(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  return ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
}

function resolveRelativeImport(fromRelPath: string, specifier: string, fileSet: ReadonlySet<string>): string | null {
  if (!specifier.startsWith(".")) return null;
  const baseDir = path.posix.dirname(fromRelPath);
  const raw = path.posix.normalize(path.posix.join(baseDir, specifier));
  const candidates = [raw];
  if (raw.endsWith(".js")) {
    const stem = raw.slice(0, -3);
    candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`, `${stem}/index.tsx`);
  } else if (raw.endsWith(".jsx")) {
    const stem = raw.slice(0, -4);
    candidates.push(`${stem}.tsx`, `${stem}.ts`);
  } else {
    candidates.push(`${raw}.ts`, `${raw}.tsx`, `${raw}/index.ts`, `${raw}/index.tsx`);
  }
  for (const candidate of candidates) {
    if (fileSet.has(candidate)) return candidate;
  }
  return null;
}

/**
 * `/api/v1/...` 문자열을 그대로 돌려주는(연결 객체 `serverMediaUrl`/`mediaUrl`/전송 호출로
 * 감싸지 않은) export 빌더 함수·상수 이름을 파일별로 수집한다.
 */
function collectExportedRawApiBuilders(codeSources: ReadonlyMap<string, string>): Map<string, Set<string>> {
  const builders = new Map<string, Set<string>>();
  const add = (relPath: string, name: string) => {
    let set = builders.get(relPath);
    if (!set) {
      set = new Set<string>();
      builders.set(relPath, set);
    }
    set.add(name);
  };

  for (const [relPath, source] of codeSources) {
    if (!source.includes("/api/v1/")) continue;
    const sf = ts.createSourceFile(relPath, source, ts.ScriptTarget.Latest, true, scriptKindFor(relPath));
    ts.forEachChild(sf, (stmt) => {
      if (!isExportedStatement(stmt)) return;
      if (ts.isFunctionDeclaration(stmt) && stmt.name && stmt.body) {
        if (containsApiV1Literal(stmt.body) && !containsServerTransportCall(stmt.body)) {
          add(relPath, stmt.name.text);
        }
      } else if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
          const init = decl.initializer;
          if (containsApiV1Literal(init) && !containsServerTransportCall(init)) {
            add(relPath, decl.name.text);
          }
        }
      }
    });
  }
  return builders;
}

function isApiV1PrefixCallbackArg(node: ts.CallExpression, localRawPrefixVars: ReadonlySet<string>): boolean {
  const arg = node.arguments[0];
  if (!arg) return false;
  if ((ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) && isApiV1LiteralText(arg.text)) {
    return true;
  }
  if (!ts.isIdentifier(arg) || localRawPrefixVars.size === 0) return false;
  const paramName = arg.text;
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (
      (ts.isArrowFunction(current) || ts.isFunctionExpression(current))
      && current.parameters.some((p) => ts.isIdentifier(p.name) && p.name.text === paramName)
      && current.parent
      && ts.isCallExpression(current.parent)
      && ts.isPropertyAccessExpression(current.parent.expression)
      && ts.isIdentifier(current.parent.expression.expression)
      && localRawPrefixVars.has(current.parent.expression.expression.text)
    ) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function scanCodeFile(
  relPath: string,
  source: string,
  fileSet: ReadonlySet<string>,
  exportedRawApiBuilders: ReadonlyMap<string, ReadonlySet<string>>,
): {
  readonly network: Finding[];
  readonly platform: Finding[];
  readonly directApiUrl: Finding[];
} {
  const sf = ts.createSourceFile(relPath, source, ts.ScriptTarget.Latest, true, scriptKindFor(relPath));
  const network: Finding[] = [];
  const platform: Finding[] = [];
  const directApiUrl: Finding[] = [];

  // 이 파일이 import한 타 파일의 raw `/api/v1/` 빌더 식별자 목록.
  const importedRawBuilders = new Set<string>();
  ts.forEachChild(sf, (stmt) => {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) return;
    const resolved = resolveRelativeImport(relPath, stmt.moduleSpecifier.text, fileSet);
    if (!resolved) return;
    const exported = exportedRawApiBuilders.get(resolved);
    if (!exported || exported.size === 0) return;
    const bindings = stmt.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const el of bindings.elements) {
        const remoteName = (el.propertyName ?? el.name).text;
        if (exported.has(remoteName)) importedRawBuilders.add(el.name.text);
      }
    }
  });

  const checkDirectApiUrls = source.includes("/api/v1/") || importedRawBuilders.size > 0;
  const localMediaWrappers = new Set<string>();
  const localRawBuilders = new Set<string>();
  const localRawUrlVars = new Set<string>();
  const localRawPrefixVars = new Set<string>();
  const fileHasMediaUrlCall = checkDirectApiUrls ? containsMediaUrlCall(sf) : false;

  const isRawApiExpr = (expr: ts.Node): boolean => {
    if (!checkDirectApiUrls || containsMediaUrlCall(expr, localMediaWrappers)) return false;
    let raw = false;
    const walkExpr = (n: ts.Node): void => {
      if (raw) return;
      if (ts.isCallExpression(n) && isMediaUrlCall(n, localMediaWrappers)) return;
      if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n)) {
        if (isApiV1LiteralText(n.text)) {
          raw = true;
          return;
        }
      }
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
        const callee = n.expression.text;
        if (importedRawBuilders.has(callee) || localRawBuilders.has(callee)) {
          raw = true;
          return;
        }
      }
      if (ts.isIdentifier(n) && localRawUrlVars.has(n.text)) {
        raw = true;
        return;
      }
      ts.forEachChild(n, walkExpr);
    };
    walkExpr(expr);
    return raw;
  };

  if (checkDirectApiUrls) {
    // 1단계: `serverMediaUrl`/`mediaUrl`을 감싸는 로컬 비-JSX 헬퍼(예: `resolveObjectiveMediaUrl`)를 먼저 수집한다.
    const collectWrappers = (node: ts.Node): void => {
      if (ts.isFunctionDeclaration(node) && node.name && node.body) {
        if (containsMediaUrlCall(node.body) && !containsJsx(node.body)) {
          localMediaWrappers.add(node.name.text);
        }
      } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        const init = node.initializer;
        if ((ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && containsMediaUrlCall(init.body) && !containsJsx(init.body)) {
          localMediaWrappers.add(node.name.text);
        }
      }
      ts.forEachChild(node, collectWrappers);
    };
    collectWrappers(sf);

    const collectLocals = (node: ts.Node): void => {
      if (ts.isFunctionDeclaration(node) && node.name && node.body) {
        if (containsApiV1Literal(node.body) && !containsServerTransportCall(node.body) && !containsMediaUrlCall(node.body, localMediaWrappers)) {
          localRawBuilders.add(node.name.text);
        }
      } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        const init = node.initializer;
        if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
          if (containsApiV1Literal(init.body) && !containsServerTransportCall(init.body) && !containsMediaUrlCall(init.body, localMediaWrappers)) {
            localRawBuilders.add(node.name.text);
          }
        } else if (ts.isArrayLiteralExpression(init) || (ts.isAsExpression(init) && ts.isArrayLiteralExpression(init.expression))) {
          const arr = ts.isAsExpression(init) ? (init.expression as ts.ArrayLiteralExpression) : init;
          if (arr.elements.some((el) => (ts.isStringLiteral(el) || ts.isNoSubstitutionTemplateLiteral(el)) && isApiV1LiteralText(el.text))) {
            localRawPrefixVars.add(node.name.text);
          }
        } else if (isRawApiExpr(init)) {
          localRawUrlVars.add(node.name.text);
        }
      }
      ts.forEachChild(node, collectLocals);
    };
    collectLocals(sf);
  }

  let hasStartsWithApiV1Prefix = false;
  let firstDomUrlSinkLine: number | null = null;

  const visit = (node: ts.Node): void => {
    // ── 1. 직접 네트워크/전송 API ───────────────────────────────────────
    if (!isInsideTypePosition(node)) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "fetch") {
        network.push({ file: relPath, line: lineOf(sf, node.getStart(sf)), detail: "global fetch()" });
      } else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && NETWORK_CONSTRUCTORS.has(node.expression.text)) {
        network.push({ file: relPath, line: lineOf(sf, node.getStart(sf)), detail: `new ${node.expression.text}()` });
      } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const key = propertyKeyName(node);
        if (key !== null && ts.isIdentifier(node.expression)) {
          const obj = node.expression.text;
          if (GLOBAL_OBJECTS.has(obj) && NETWORK_GLOBAL_PROPS.has(key)) {
            network.push({ file: relPath, line: lineOf(sf, node.getStart(sf)), detail: `${obj}.${key}` });
          } else if (obj === "navigator" && key === "sendBeacon") {
            network.push({ file: relPath, line: lineOf(sf, node.getStart(sf)), detail: "navigator.sendBeacon" });
          }
        }
      }
    }

    // ── 2. 플랫폼 판별·데스크톱/모바일 전용 코드 ────────────────────────
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const key = propertyKeyName(node);
      if (key !== null) {
        let alreadyLoggedPlatformProp = false;
        if (ts.isIdentifier(node.expression)) {
          const obj = node.expression.text;
          if (obj === "navigator" && PLATFORM_NAVIGATOR_PROPS.has(key)) {
            platform.push({ file: relPath, line: lineOf(sf, node.getStart(sf)), detail: `navigator.${key}` });
            alreadyLoggedPlatformProp = true;
          } else if (GLOBAL_OBJECTS.has(obj) && PLATFORM_GLOBAL_PROPS.has(key)) {
            platform.push({ file: relPath, line: lineOf(sf, node.getStart(sf)), detail: `${obj}.${key}` });
            alreadyLoggedPlatformProp = true;
          }
        }
        if (!alreadyLoggedPlatformProp && NATIVE_BRIDGE_PROPS.has(key)) {
          platform.push({ file: relPath, line: lineOf(sf, node.getStart(sf)), detail: `.${key}` });
        }
        if (key === "userAgent" || key === "userAgentData") {
          const alreadyLoggedNavigator = ts.isIdentifier(node.expression) && node.expression.text === "navigator";
          if (!alreadyLoggedNavigator) {
            platform.push({ file: relPath, line: lineOf(sf, node.getStart(sf)), detail: `.${key}` });
          }
        }
        if (
          ts.isPropertyAccessExpression(node.expression)
          && node.expression.name.text === "dataset"
          && (/^desktop[A-Z]/.test(key) || /^coversNative/.test(key))
        ) {
          platform.push({ file: relPath, line: lineOf(sf, node.getStart(sf)), detail: `dataset.${key}` });
        }
      }
    } else if (ts.isIdentifier(node) && PLATFORM_SHELL_IDENTIFIERS.has(node.text)) {
      platform.push({ file: relPath, line: lineOf(sf, node.getStart(sf)), detail: node.text });
    } else if (
      ts.isStringLiteral(node)
      || ts.isNoSubstitutionTemplateLiteral(node)
      || ts.isTemplateHead(node)
      || ts.isTemplateMiddle(node)
      || ts.isTemplateTail(node)
    ) {
      if (node.text.includes("data-desktop-")) {
        platform.push({ file: relPath, line: lineOf(sf, node.getStart(sf)), detail: "data-desktop-" });
      }
      if (
        node.text.includes("data-covers-native-view")
        || node.text.includes("covers-native")
        || node.text.includes("native-view")
      ) {
        platform.push({ file: relPath, line: lineOf(sf, node.getStart(sf)), detail: "native-view marker" });
      }
      if (/^__fleet(?:Mobile|Desktop)/.test(node.text)) {
        platform.push({ file: relPath, line: lineOf(sf, node.getStart(sf)), detail: node.text });
      }
    }

    // ── 3. 문서가 계약 경로("/api/v1/...")를 직접 여는 곳 ───────────────
    if (checkDirectApiUrls && !isInsideTypePosition(node)) {
      // (a) JSX 내장 DOM 요소의 src/href/srcSet/poster
      if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && DOM_URL_JSX_ATTRS.has(node.name.text)) {
        const jsxParent = node.parent?.parent;
        const tag = jsxParent && (ts.isJsxOpeningElement(jsxParent) || ts.isJsxSelfClosingElement(jsxParent))
          ? jsxParent.tagName
          : null;
        if (tag && ts.isIdentifier(tag) && /^[a-z]/.test(tag.text) && node.initializer) {
          const attrLine = lineOf(sf, node.getStart(sf));
          if (firstDomUrlSinkLine === null) firstDomUrlSinkLine = attrLine;
          const valueNode = ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer;
          if (valueNode && isRawApiExpr(valueNode)) {
            directApiUrl.push({ file: relPath, line: attrLine, detail: `<${tag.text} ${node.name.text}=/api/v1/...>` });
          }
        }
      }

      // (b) DOM 속성 대입(`el.src = ...`, `el.href = ...`)
      if (
        ts.isBinaryExpression(node)
        && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
        && ts.isPropertyAccessExpression(node.left)
        && DOM_URL_PROP_NAMES.has(node.left.name.text)
        && isRawApiExpr(node.right)
      ) {
        directApiUrl.push({ file: relPath, line: lineOf(sf, node.getStart(sf)), detail: `.${node.left.name.text} = /api/v1/...` });
      }

      // (c) `el.setAttribute("src"|"href"|"srcset"|"poster", ...)` / `window.open(...)`
      if (ts.isCallExpression(node)) {
        if (
          ts.isPropertyAccessExpression(node.expression)
          && node.expression.name.text === "setAttribute"
          && node.arguments.length >= 2
        ) {
          const [attrArg, valArg] = node.arguments;
          if (
            attrArg
            && valArg
            && (ts.isStringLiteral(attrArg) || ts.isNoSubstitutionTemplateLiteral(attrArg))
            && DOM_URL_PROP_NAMES.has(attrArg.text)
            && isRawApiExpr(valArg)
          ) {
            directApiUrl.push({ file: relPath, line: lineOf(sf, node.getStart(sf)), detail: `setAttribute("${attrArg.text}", /api/v1/...)` });
          }
        }
        if (
          ts.isPropertyAccessExpression(node.expression)
          && ts.isIdentifier(node.expression.expression)
          && GLOBAL_OBJECTS.has(node.expression.expression.text)
          && node.expression.name.text === "open"
          && node.arguments[0]
          && isRawApiExpr(node.arguments[0])
        ) {
          directApiUrl.push({ file: relPath, line: lineOf(sf, node.getStart(sf)), detail: "window.open(/api/v1/...)" });
        }
        if (
          ts.isPropertyAccessExpression(node.expression)
          && node.expression.name.text === "startsWith"
          && isApiV1PrefixCallbackArg(node, localRawPrefixVars)
        ) {
          hasStartsWithApiV1Prefix = true;
        }
      }

      // (d) `new URL("/api/v1/...", ...)`
      if (
        ts.isNewExpression(node)
        && ts.isIdentifier(node.expression)
        && node.expression.text === "URL"
        && node.arguments?.[0]
        && isRawApiExpr(node.arguments[0])
      ) {
        directApiUrl.push({ file: relPath, line: lineOf(sf, node.getStart(sf)), detail: "new URL(/api/v1/...)" });
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);

  // `/api/v1/` 접두 검증으로 통과시킨 URL을 `serverMediaUrl`/`mediaUrl` 없이 DOM URL 속성에 바로 꽂는 패턴 차단.
  if (hasStartsWithApiV1Prefix && firstDomUrlSinkLine !== null && !fileHasMediaUrlCall) {
    directApiUrl.push({
      file: relPath,
      line: firstDomUrlSinkLine,
      detail: "/api/v1/ prefix-checked URL passed to DOM src/href without serverMediaUrl",
    });
  }

  return { network, platform, directApiUrl };
}

function stripCssCommentsPreservingLines(css: string): string {
  let out = "";
  let i = 0;
  while (i < css.length) {
    if (css[i] === "/" && css[i + 1] === "*") {
      out += "  ";
      i += 2;
      while (i < css.length && !(css[i] === "*" && css[i + 1] === "/")) {
        out += css[i] === "\n" ? "\n" : " ";
        i += 1;
      }
      if (i < css.length) {
        out += "  ";
        i += 2;
      }
      continue;
    }
    out += css[i];
    i += 1;
  }
  return out;
}

function scanCssFile(relPath: string, source: string): Finding[] {
  if (
    !source.includes("data-desktop-")
    && !source.includes("data-covers-native-view")
    && !source.includes("covers-native")
    && !source.includes("native-view")
  ) {
    return [];
  }
  const cleaned = stripCssCommentsPreservingLines(source);
  const findings: Finding[] = [];
  const lines = cleaned.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (line.includes("data-desktop-")) {
      findings.push({ file: relPath, line: i + 1, detail: "CSS data-desktop-" });
    }
    if (line.includes("data-covers-native-view") || line.includes("covers-native") || line.includes("native-view")) {
      findings.push({ file: relPath, line: i + 1, detail: "CSS native-view marker" });
    }
  }
  return findings;
}

function scanAllScreenProductionFiles(): {
  readonly files: readonly string[];
  readonly networkByFile: Map<string, Finding[]>;
  readonly platformByFile: Map<string, Finding[]>;
  readonly directApiUrlByFile: Map<string, Finding[]>;
} {
  const files = walkProductionFiles(SCREEN_ROOT);
  const fileSet = new Set(files);
  const codeSources = new Map<string, string>();
  const networkByFile = new Map<string, Finding[]>();
  const platformByFile = new Map<string, Finding[]>();
  const directApiUrlByFile = new Map<string, Finding[]>();

  for (const relPath of files) {
    const source = readFileSync(path.join(SCREEN_ROOT, relPath), "utf8");
    if (relPath.endsWith(".css")) {
      const hits = scanCssFile(relPath, source);
      if (hits.length > 0) platformByFile.set(relPath, hits);
      continue;
    }
    codeSources.set(relPath, source);
  }

  const exportedRawApiBuilders = collectExportedRawApiBuilders(codeSources);
  const rawBuilderNames = new Set<string>();
  for (const names of exportedRawApiBuilders.values()) {
    for (const name of names) rawBuilderNames.add(name);
  }
  const builderPrefilterRe = rawBuilderNames.size > 0
    ? new RegExp(`\\b(?:${[...rawBuilderNames].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`)
    : null;

  for (const [relPath, source] of codeSources) {
    if (!BASE_PREFILTER_RE.test(source) && !(builderPrefilterRe !== null && builderPrefilterRe.test(source))) {
      continue;
    }
    const { network, platform, directApiUrl } = scanCodeFile(relPath, source, fileSet, exportedRawApiBuilders);
    if (network.length > 0) networkByFile.set(relPath, network);
    if (platform.length > 0) platformByFile.set(relPath, platform);
    if (directApiUrl.length > 0) directApiUrlByFile.set(relPath, directApiUrl);
  }

  return { files, networkByFile, platformByFile, directApiUrlByFile };
}

function assertShrinkingRatchet(input: {
  readonly label: string;
  readonly permanentAllow: ReadonlySet<string>;
  readonly remainingAllow: ReadonlySet<string>;
  readonly findingsByFile: ReadonlyMap<string, readonly Finding[]>;
}): void {
  const unlisted: string[] = [];
  for (const [file, hits] of input.findingsByFile) {
    if (input.permanentAllow.has(file) || input.remainingAllow.has(file)) continue;
    const summary = hits.slice(0, 4).map((h) => `L${h.line}(${h.detail})`).join(", ");
    unlisted.push(`  - ${file}: ${summary}`);
  }

  const staleRemaining: string[] = [];
  for (const file of input.remainingAllow) {
    if (!input.findingsByFile.has(file)) {
      staleRemaining.push(`  - ${file}`);
    }
  }

  const errors: string[] = [];
  if (unlisted.length > 0) {
    errors.push(`[${input.label}] 허용되지 않은 파일에서 금지 호출이 발견됨:\n${unlisted.join("\n")}`);
  }
  if (staleRemaining.length > 0) {
    errors.push(`[${input.label}] 더 이상 걸리지 않는 파일은 남은 목록에서 빼라:\n${staleRemaining.join("\n")}`);
  }
  expect(errors, errors.join("\n\n")).toEqual([]);
}

describe("fleet-screen Criterion 1 boundary (direct network, platform detection, direct /api/v1/ document URLs)", () => {
  const scan = scanAllScreenProductionFiles();

  it("forbids global fetch/WebSocket/EventSource outside public-read.ts and the shrinking remaining list", () => {
    expect(scan.files.length).toBeGreaterThan(50);
    for (const file of PERMANENT_NETWORK_ALLOW) {
      expect(existsSync(path.join(SCREEN_ROOT, file)), `영구 허용 파일이 없음: ${file}`).toBe(true);
    }
    assertShrinkingRatchet({
      label: "직접 네트워크",
      permanentAllow: PERMANENT_NETWORK_ALLOW,
      remainingAllow: REMAINING_NETWORK_FILES,
      findingsByFile: scan.networkByFile,
    });
  });

  it("keeps public-read.ts strictly limited to credential-free PUBLIC_READ_ADDRESSES GET and device cache", () => {
    const relPath = "core/client/src/runtime/public-read.ts";
    const source = readFileSync(path.join(SCREEN_ROOT, relPath), "utf8");
    const sf = ts.createSourceFile(relPath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

    const imports: string[] = [];
    ts.forEachChild(sf, (node) => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        imports.push(node.moduleSpecifier.text);
      }
    });

    expect(imports).toContain("@fleet-console/protocol/api/public-addresses");
    for (const spec of imports) {
      expect(spec).not.toMatch(/server-store|integration\/api|connection/);
    }
    expect(source).toContain('method: "GET"');
    expect(source).toContain('credentials: "omit"');
    expect(source).not.toMatch(/\b(?:requestServer|serverRequest|serverSocket|serverEvents|new WebSocket|new EventSource)\b/);
  });

  it("forbids platform sniffing and desktop/mobile shell markers outside keyboard-convention.ts and the shrinking remaining list", () => {
    for (const file of PERMANENT_PLATFORM_ALLOW) {
      expect(existsSync(path.join(SCREEN_ROOT, file)), `영구 허용 파일이 없음: ${file}`).toBe(true);
    }
    assertShrinkingRatchet({
      label: "플랫폼 판별·전용 표식",
      permanentAllow: PERMANENT_PLATFORM_ALLOW,
      remainingAllow: REMAINING_PLATFORM_FILES,
      findingsByFile: scan.platformByFile,
    });
  });

  it("keeps keyboard-convention.ts a standalone leaf module reading only OS keyboard platform", () => {
    const relPath = "core/client/src/runtime/keyboard-convention.ts";
    const source = readFileSync(path.join(SCREEN_ROOT, relPath), "utf8");
    const sf = ts.createSourceFile(relPath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

    const imports: string[] = [];
    ts.forEachChild(sf, (node) => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        imports.push(node.moduleSpecifier.text);
      }
    });
    expect(imports).toEqual([]);
    expect(scan.platformByFile.get(relPath) ?? []).toEqual([]);
    expect(source).not.toMatch(/\b(?:userAgent|userAgentData|isDesktopShell|data-desktop-|dataset\.desktop)\b/);
  });

  it("forbids passing raw /api/v1/ contract paths directly to DOM src/href/srcSet/poster, window.open, or new URL", () => {
    assertShrinkingRatchet({
      label: "계약 경로 직접 열기",
      permanentAllow: PERMANENT_DOCUMENT_API_URL_ALLOW,
      remainingAllow: REMAINING_DOCUMENT_API_URL_FILES,
      findingsByFile: scan.directApiUrlByFile,
    });
  });

  it("forbids any import of the deleted runtime/transitional module across fleet-screen", () => {
    expect(
      existsSync(path.join(SCREEN_ROOT, "core/client/src/runtime/transitional")),
      "삭제된 core/client/src/runtime/transitional 폴더가 다시 생기면 안 된다",
    ).toBe(false);

    const walkAllCode = (dir: string, relPrefix = "", acc: string[] = []): string[] => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === "dist" || entry.name === "node_modules" || entry.name === "coverage" || entry.name === ".turbo") continue;
          walkAllCode(full, rel, acc);
          continue;
        }
        if (entry.isFile() && CODE_FILE_RE.test(entry.name) && !/\.d\.[cm]?ts$/.test(entry.name)) {
          acc.push(rel);
        }
      }
      return acc;
    };

    const TRANSITIONAL_SPEC_RE = /(?:^|\/)transitional(?:\/|$)/;
    const violations: string[] = [];
    for (const relPath of walkAllCode(SCREEN_ROOT).sort()) {
      const source = readFileSync(path.join(SCREEN_ROOT, relPath), "utf8");
      if (!source.includes("transitional")) continue;
      const sf = ts.createSourceFile(relPath, source, ts.ScriptTarget.Latest, true, scriptKindFor(relPath));
      const checkSpec = (spec: string, pos: number): void => {
        if (TRANSITIONAL_SPEC_RE.test(spec)) {
          violations.push(`  - ${relPath}:L${lineOf(sf, pos)} (${spec})`);
        }
      };
      const visit = (node: ts.Node): void => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
          checkSpec(node.moduleSpecifier.text, node.moduleSpecifier.getStart(sf));
        } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
          checkSpec(node.moduleSpecifier.text, node.moduleSpecifier.getStart(sf));
        } else if (ts.isCallExpression(node)) {
          const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
          const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
          if ((isDynamicImport || isRequire) && node.arguments.length >= 1) {
            const first = node.arguments[0]!;
            if (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first)) {
              checkSpec(first.text, first.getStart(sf));
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }

    expect(
      violations,
      `삭제된 runtime/transitional 임포트가 발견됨:\n${violations.join("\n")}`,
    ).toEqual([]);
  });

  it("forbids raw createPortal() outside PopupPortal and the documented non-popup portals", () => {
    for (const file of PERMANENT_CREATE_PORTAL_ALLOW) {
      expect(existsSync(path.join(SCREEN_ROOT, file)), `영구 허용 createPortal 파일이 없음: ${file}`).toBe(true);
    }

    const portalByFile = new Map<string, Finding[]>();
    for (const relPath of scan.files) {
      if (!CODE_FILE_RE.test(relPath)) continue;
      const source = readFileSync(path.join(SCREEN_ROOT, relPath), "utf8");
      if (!source.includes("createPortal")) continue;
      const sf = ts.createSourceFile(relPath, source, ts.ScriptTarget.Latest, true, scriptKindFor(relPath));
      const aliasedCreatePortalNames = new Set<string>(["createPortal"]);
      const findings: Finding[] = [];

      ts.forEachChild(sf, (stmt) => {
        if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) return;
        if (stmt.moduleSpecifier.text !== "react-dom") return;
        const bindings = stmt.importClause?.namedBindings;
        if (!bindings || !ts.isNamedImports(bindings)) return;
        for (const el of bindings.elements) {
          const imported = el.propertyName?.text ?? el.name.text;
          if (imported === "createPortal") aliasedCreatePortalNames.add(el.name.text);
        }
      });

      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node)) {
          const expr = node.expression;
          if (ts.isIdentifier(expr) && aliasedCreatePortalNames.has(expr.text)) {
            findings.push({ file: relPath, line: lineOf(sf, node.getStart(sf)), detail: `${expr.text}(...)` });
          } else if (ts.isPropertyAccessExpression(expr) && expr.name.text === "createPortal") {
            findings.push({ file: relPath, line: lineOf(sf, node.getStart(sf)), detail: `${expr.getText(sf)}(...)` });
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
      if (findings.length > 0) portalByFile.set(relPath, findings);
    }

    const unlisted: string[] = [];
    for (const [file, hits] of portalByFile) {
      if (PERMANENT_CREATE_PORTAL_ALLOW.has(file)) continue;
      const summary = hits.slice(0, 4).map((h) => `L${h.line}(${h.detail})`).join(", ");
      unlisted.push(`  - ${file}: ${summary}`);
    }
    const staleAllow: string[] = [];
    for (const file of PERMANENT_CREATE_PORTAL_ALLOW) {
      if (!portalByFile.has(file)) staleAllow.push(`  - ${file}`);
    }

    const errors: string[] = [];
    if (unlisted.length > 0) {
      errors.push(`[createPortal 경계] PopupPortal 관문·허용 목록 밖에서 createPortal() 호출이 발견됨:\n${unlisted.join("\n")}`);
    }
    if (staleAllow.length > 0) {
      errors.push(`[createPortal 경계] 더 이상 createPortal()을 쓰지 않는 파일은 허용 목록에서 빼라:\n${staleAllow.join("\n")}`);
    }
    expect(errors, errors.join("\n\n")).toEqual([]);
  });
});
