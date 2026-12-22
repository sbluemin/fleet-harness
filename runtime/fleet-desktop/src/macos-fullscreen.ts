import { execFile } from "node:child_process";

export interface MacDisplayBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 화면에 있는 창 하나. `[층, x, y, 폭, 높이]`이며 이름과 주인은 읽지 않는다. */
export type MacWindowRow = readonly [layer: number, x: number, y: number, width: number, height: number];

const DESKTOP_ICON_LAYER = -2_147_483_603;
const MENU_BAR_LAYER = 24;
const NORMAL_LAYER = 0;
const PROBE_TIMEOUT_MS = 1_500;

const PROBE_SCRIPT = [
  "function run(argv) {",
  '  ObjC.import("CoreGraphics");',
  "  const self = Number(argv[0]);",
  // 1 = kCGWindowListOptionOnScreenOnly
  "  const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1, 0))) || [];",
  "  return JSON.stringify(list.filter((w) => w.kCGWindowOwnerPID !== self && w.kCGWindowAlpha > 0).map((w) => {",
  "    const b = w.kCGWindowBounds;",
  "    return [w.kCGWindowLayer, b.X, b.Y, b.Width, b.Height];",
  "  }));",
  "}",
].join("\n");

/**
 * 이 모니터가 지금 전체 화면 앱의 Space를 보이고 있는가.
 *
 * 전체 화면 Space에는 바탕화면 아이콘 창도 메뉴 막대도 없고 앱 창만 있다. 화면을 채운 보통 창은
 * 둘 중 하나가 남아 있어 구분된다. 확실하지 않으면 제독을 숨기지 않는 쪽으로 답한다.
 */
export function isMacFullScreenSpace(windows: readonly MacWindowRow[], display: MacDisplayBounds): boolean {
  let appWindow = false;
  for (const [layer, x, y, width, height] of windows) {
    const overlapX = Math.min(x + width, display.x + display.width) - Math.max(x, display.x);
    const overlapY = Math.min(y + height, display.y + display.height) - Math.max(y, display.y);
    if (overlapX <= 0 || overlapY <= 0) continue;
    const spansWidth = overlapX >= display.width - 2;
    if (layer === DESKTOP_ICON_LAYER && spansWidth) return false;
    if (layer === MENU_BAR_LAYER && spansWidth && Math.abs(y - display.y) <= 2) return false;
    if (layer === NORMAL_LAYER && overlapX * overlapY >= display.width * display.height * 0.1) appWindow = true;
  }
  return appWindow;
}

/** Space가 바뀔 때 한 번씩 부른다. 창의 층과 좌표만 읽어 권한을 묻지 않는다. 알 수 없으면 `null`이다. */
export function detectMacFullScreenSpace(display: MacDisplayBounds, selfPid = process.pid): Promise<boolean | null> {
  return new Promise((resolve) => {
    execFile(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", PROBE_SCRIPT, String(selfPid)],
      { encoding: "utf8", windowsHide: true, timeout: PROBE_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        try {
          resolve(isMacFullScreenSpace(JSON.parse(stdout) as MacWindowRow[], display));
        } catch {
          resolve(null);
        }
      },
    );
  });
}
