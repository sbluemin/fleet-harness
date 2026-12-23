/**
 * 배 명판에 뜨는 사령관 아바타의 셰이더를 입안을 고른 때부터 뒤에서 하나씩 준비한다.
 *
 * 명판이 뜰 때 처음 준비하면 군항을 그리는 일과 겹쳐 화면이 끊긴다. 임시 컨텍스트에서 준비한 결과를
 * 아바타 렌더러가 Chromium의 캐시에서 읽는다. 군항이 먼저라서, 군항을 준비하는 동안에는 새로 시작하지 않는다.
 */
import { unlinkedMongleShaders } from "../../../../foundation/ui/mongle-3d-renderer.js";
import { cacheStageProgram } from "./gl-program.js";

let wanted = 0;
let held = 0;
let running = false;
/** 한 번 맡긴 것은 실패해도 다시 하지 않는다. 렌더러가 스스로 준비한다. */
const tried = new Set<string>();

const once = (run: () => void) => {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    run();
  };
};

async function prepare(): Promise<void> {
  if (running) return;
  running = true;
  try {
    // 무대가 곧바로 열리면 입력창이 먼저 부른다. 같은 때에 군항이 미뤄 달라고 할 수 있게 한 박자 늦춘다.
    await null;
    while (wanted > 0 && held === 0) {
      const { attributes, sources } = unlinkedMongleShaders();
      const next = sources.find(([, fragment]) => !tried.has(fragment));
      if (!next) return;
      tried.add(next[1]);
      await cacheStageProgram(attributes, next, () => wanted > 0);
      if (wanted === 0) tried.delete(next[1]);
    }
  } finally {
    running = false;
  }
}

/** 입안을 고른 동안 준비한다. 돌려받은 함수를 부르면 그만둔다. */
export function wantAvatarShaders(): () => void {
  wanted += 1;
  void prepare();
  return once(() => { wanted -= 1; });
}

/** 군항이 준비되는 동안 미룬다. 하던 하나는 멈출 수 없어 끝낸다. 돌려받은 함수를 부르면 이어서 한다. */
export function holdAvatarShaders(): () => void {
  held += 1;
  return once(() => {
    held -= 1;
    void prepare();
  });
}
