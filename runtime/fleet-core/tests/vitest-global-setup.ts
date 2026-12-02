import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * `@fleet-console/core` 테스트 실행마다 Claude 홈과 임시 폴더를 `os.tmpdir()` 아래 새 경로로 격리한다.
 *
 * 격리 없이 테스트를 돌리면 `writeGatewayModelCacheForHome` 같은 경로가 실행 기계의 실제
 * `~/.claude/cache/gateway-models.json`을 덮어쓴다. 셸에서 물려받은 `CLAUDE_CONFIG_DIR`·
 * `CLAUDE_CODE_TMPDIR`도 실제 사용자 홈을 가리킬 수 있으므로 항상 임시 경로로 덮어쓰고,
 * 스위트 종료 시 `teardown`에서 원래 환경 변수 복원과 함께 임시 폴더를 지운다.
 */
export function setup(): () => void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-core-test-claude-"));
  const configDir = path.join(root, "config");
  const tmpDir = path.join(root, "tmp");
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });

  const previousConfigDir = process.env.CLAUDE_CONFIG_DIR;
  const previousTmpDir = process.env.CLAUDE_CODE_TMPDIR;

  process.env.CLAUDE_CONFIG_DIR = configDir;
  process.env.CLAUDE_CODE_TMPDIR = tmpDir;

  return () => {
    if (previousConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previousConfigDir;

    if (previousTmpDir === undefined) delete process.env.CLAUDE_CODE_TMPDIR;
    else process.env.CLAUDE_CODE_TMPDIR = previousTmpDir;

    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  };
}
