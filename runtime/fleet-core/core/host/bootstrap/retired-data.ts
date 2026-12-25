import fs from "node:fs";
import path from "node:path";

/**
 * durable writer만 호출한다. 플러그인 시절의 `plugins` 트리를 회수한다. 이어받을 값은 남아 있지 않다.
 * 루트가 링크이거나 디렉터리가 아니면 우리 것이 아니므로 그대로 둔다.
 */
export function retireConsoleData(dataDir: string, warn: (message: string) => void = console.warn): void {
  const root = path.join(dataDir, "plugins");
  try {
    if (!fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return;
    // rm은 내부 링크를 따라가지 않는다. 다른 사용자 디렉터리를 가리키는 링크도 링크만 걷힌다.
    fs.rmSync(root, { recursive: true, force: true });
  } catch (error) {
    warn(`[fleet-console] Retired tree not removed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
