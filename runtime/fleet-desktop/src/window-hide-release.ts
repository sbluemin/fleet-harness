import type { BaseWindow, Rectangle } from "electron";

/** 투명한 작은 창이 새 크기로 한 번 그려져 큰 창 버퍼가 놓이기까지 기다리는 시간. */
export const HIDE_RELEASE_MS = 250;
/** 다시 열 때 첫 프레임을 기다리는 상한. 렌더러가 답하지 않아도 창은 이 안에 보인다. */
export const REVEAL_TIMEOUT_MS = 300;
/** 숨기기 전에 빈 화면이 그려지기를 기다리는 상한. */
export const BLANK_TIMEOUT_MS = 150;
/** 불투명해진 창이 화면에 실제로 나타날 때까지 두는 틈. */
const REVEAL_SETTLE_MS = 50;
const RELEASE_SIZE = 200;

export interface WindowVisibility {
  show(inactive?: boolean): void;
  hide(): void;
  /** 사람에게 보이는 창인가. 버퍼를 놓느라 투명하게 떠 있는 동안은 숨은 창으로 답한다. */
  isVisible(): boolean;
  /** 버퍼를 놓느라 창을 잠시 줄여 둔 동안 참이다. 이때의 resize·move는 사람이 바꾼 크기가 아니다. */
  isReleasing(): boolean;
  /** 아래 값들은 줄여 둔 동안에도 줄이기 전 값을 돌려준다. */
  getBounds(): Rectangle;
  getContentBounds(): Rectangle;
  getNormalBounds(): Rectangle;
  isMaximized(): boolean;
  onVisibilityChange(listener: (visible: boolean) => void): void;
}

export interface WindowHideReleaseOptions {
  /** 창을 채우는 Console 뷰. 줄이는 동안 가려 두지 않으면 작은 창에 맞춘 화면 타일이 한 벌 더 생긴다. */
  readonly view: { setVisible(visible: boolean): void };
  /** 줄인 창을 같은 모니터 안에 둔다. 배율이 바뀌면 화면을 다시 배치하게 된다. */
  readonly displayBounds: (bounds: Rectangle) => Rectangle;
  /** 화면을 비우거나 되돌린다. 배치·초점·스크롤은 그대로 두어야 한다. 비운 화면이 그려지면 끝난다. */
  readonly setBlank: (blank: boolean) => Promise<unknown>;
  /** 다시 보인 창이 첫 프레임을 그리면 끝난다. */
  readonly painted: () => Promise<unknown>;
}

interface Resting {
  readonly bounds: Rectangle;
  readonly contentBounds: Rectangle;
  readonly normalBounds: Rectangle;
  readonly maximized: boolean;
  readonly minimumSize: readonly number[];
}

/**
 * 숨은 창은 그리기를 멈추면서도 마지막 크기의 창 버퍼를 계속 잡는다(6400×2606이면 약 186MB). 숨긴 뒤에 줄이면
 * 새로 그리지 않아 놓이지 않으므로, 숨기기 직전에 투명하게 하고 작게 한 번 그린 다음 숨기고 원래 크기로 되돌린다.
 * Console 뷰는 가리기만 하고 크기는 건드리지 않아 화면 배치·초안·스크롤이 그대로 남는다.
 *
 * 숨은 화면은 마지막으로 그린 타일과 캔버스 그림도 계속 잡는다. 화면이 스스로 그림을 버려도 새로 그리지 않아 놓이지 않는다.
 * 그래서 창이 투명해진 뒤 빈 화면을 한 번 그리고 숨긴다.
 *
 * `release`가 없거나 전체 화면·최소화·이미 숨은 창이면 곧바로 숨긴다.
 */
export function createWindowVisibility(base: BaseWindow, release?: WindowHideReleaseOptions): WindowVisibility {
  const listeners = new Set<(visible: boolean) => void>();
  let resting: Resting | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let released = false;
  let revealing = 0;
  let revealPending = false;

  const notify = (visible: boolean): void => { for (const listener of listeners) listener(visible); };

  const restore = (): void => {
    const previous = resting;
    if (!previous) return;
    if (timer) clearTimeout(timer);
    timer = null;
    if (previous.maximized) {
      // 최대화를 풀 때 돌아갈 크기는 OS가 최대화 직전 창에서 읽는다. 숨긴 채 원래 크기로 되돌린 뒤 다시 최대화한다.
      // maximize()는 숨은 창을 띄우므로 부르는 쪽이 이어서 숨기거나 띄운다.
      base.hide();
      base.setBounds(previous.normalBounds);
      base.maximize();
    } else {
      base.setBounds(previous.bounds);
    }
    base.setMinimumSize(previous.minimumSize[0] ?? 0, previous.minimumSize[1] ?? 0);
    base.setIgnoreMouseEvents(false);
    resting = null;
    // 숨은 뒤에 되돌리면 새로 그리지 않아 놓은 그림이 돌아오지 않는다.
    void release?.setBlank(false).catch(() => undefined);
  };

  const shrink = (current: Resting, options: WindowHideReleaseOptions): void => {
    if (resting !== current || base.isDestroyed()) return;
    options.view.setVisible(false);
    base.setMinimumSize(1, 1);
    base.setBounds(releaseBounds(current.bounds, options.displayBounds(current.bounds)));
    timer = setTimeout(settle, HIDE_RELEASE_MS);
  };

  const settle = (): void => {
    timer = null;
    if (!resting || base.isDestroyed()) return;
    base.hide();
    const maximized = resting.maximized;
    restore();
    if (maximized) base.hide();
    base.setOpacity(1);
    released = true;
  };

  // 숨은 창에서 뷰를 다시 보이게 하면 화면이 보이는 줄 알고 계속 그릴 수 있다. 창을 띄울 때 함께 보이게 한다.
  const uncover = (): void => {
    released = false;
    release?.view.setVisible(true);
  };

  const reveal = async (painted: () => Promise<unknown>): Promise<void> => {
    const turn = ++revealing;
    revealPending = true;
    await settledWithin(painted, REVEAL_TIMEOUT_MS);
    if (turn !== revealing || base.isDestroyed()) return;
    base.setOpacity(1);
    // 듣는 쪽은 컴패니언 창을 닫는다. 같은 순간에 닫으면 그 창이 다 사라질 때까지 본창이 나타나지 않으므로 보인 뒤에 알린다.
    // macOS는 투명한 창을 숨겼다 띄울 때 보임 알림을 빼먹기도 해서 OS 알림에 맡기지 않는다.
    await new Promise((resolve) => { setTimeout(resolve, REVEAL_SETTLE_MS); });
    if (turn !== revealing || base.isDestroyed()) return;
    revealPending = false;
    notify(true);
  };

  return {
    show(inactive) {
      const covered = release && (resting !== null || released) ? release : null;
      restore();
      if (covered) {
        // 버퍼를 놓은 창은 첫 프레임까지 빈 바탕이다. 그동안 투명하게 두어 빈 창이 번쩍이지 않게 한다.
        base.setOpacity(0);
        uncover();
      }
      if (inactive) base.showInactive(); else base.show();
      if (covered) void reveal(covered.painted);
    },
    hide() {
      if (resting) return;
      // 첫 프레임을 기다리느라 아직 투명한 창도 떠 있는 창이다.
      const shown = revealPending || base.isVisible();
      revealing += 1;
      revealPending = false;
      if (!release || !shown || base.isMinimized() || base.isFullScreen()) {
        base.hide();
        if (release) base.setOpacity(1);
        return;
      }
      const bounds = base.getBounds();
      const current: Resting = {
        bounds,
        contentBounds: base.getContentBounds(),
        normalBounds: base.getNormalBounds(),
        maximized: base.isMaximized(),
        minimumSize: base.getMinimumSize(),
      };
      resting = current;
      base.setOpacity(0);
      base.setIgnoreMouseEvents(true);
      // 브라우저 뷰를 보조 창으로 옮긴 뒤에 줄인다.
      notify(false);
      void settledWithin(() => release.setBlank(true), BLANK_TIMEOUT_MS).then(() => shrink(current, release));
    },
    isVisible: () => resting === null && base.isVisible(),
    isReleasing: () => resting !== null,
    getBounds: () => resting?.bounds ?? base.getBounds(),
    getContentBounds: () => resting?.contentBounds ?? base.getContentBounds(),
    getNormalBounds: () => resting?.normalBounds ?? base.getNormalBounds(),
    isMaximized: () => resting?.maximized ?? base.isMaximized(),
    onVisibilityChange(listener) {
      if (listeners.size === 0) {
        // 줄여 둔 동안의 OS 알림은 이미 알린 숨김을 되풀이하거나 거스른다.
        base.on("show", () => {
          if (resting || revealPending) return;
          if (released) {
            // 최대화를 되돌리느라 잠깐 띄운 창의 늦은 알림이다.
            if (!base.isVisible()) return;
            // OS가 직접 띄운 창도 비어 있지 않게 한다.
            uncover();
          }
          notify(true);
        });
        base.on("hide", () => { if (!resting) notify(false); });
      }
      listeners.add(listener);
    },
  };
}

/** 렌더러가 답하지 못하거나 실패해도 `limitMs` 안에 끝난다. */
async function settledWithin(work: () => Promise<unknown>, limitMs: number): Promise<void> {
  let limit: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([work(), new Promise((resolve) => { limit = setTimeout(resolve, limitMs); })]);
  } catch { /* 창을 숨기고 띄우는 일은 렌더러에 매이지 않는다. */ }
  if (limit) clearTimeout(limit);
}

/** 창과 그 모니터가 겹친 자리의 가운데. */
function releaseBounds(window: Rectangle, display: Rectangle): Rectangle {
  const middle = (start: number, size: number, displayStart: number, displaySize: number): number => {
    const from = Math.max(start, displayStart);
    const to = Math.min(start + size, displayStart + displaySize);
    return Math.round((from + to - RELEASE_SIZE) / 2);
  };
  return {
    x: middle(window.x, window.width, display.x, display.width),
    y: middle(window.y, window.height, display.y, display.height),
    width: RELEASE_SIZE,
    height: RELEASE_SIZE,
  };
}
