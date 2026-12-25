/**
 * 미리 그린 프레임 시트. 한 바퀴의 프레임을 캔버스 한 장에 늘어놓고 `transform`만 넘겨 보여 준다.
 *
 * 화면이 GPU로 새로 그리기를 계속하면 Apple GPU 드라이버가 수백 MB를 잡아 둔다. 시트는 만든 뒤에 다시 그리지 않으므로
 * 움직이면서도 그 몫이 없다. 시트는 비싸니 전체 상한을 두고, 쓰지 않는 것은 오래된 순서로 버린다.
 */

/** 화면에 둔 것과 다시 쓰려고 들고 있는 것을 합친 상한. */
export const SHEET_BUDGET_BYTES = 256 * 1024 * 1024;
/** 한 장의 상한. 이보다 크면 만들지 않고 지금처럼 그린다. */
export const SHEET_MAX_BYTES = 96 * 1024 * 1024;
const SHEET_MAX_SIDE = 8192;
/** 한 번에 시트로 그리는 픽셀 수. 화면이 끊기지 않게 나눠 그린다. */
const PIXELS_PER_STEP = 256 * 1024;
/** 그림이 있는 자리를 찾을 때 그리는 크기와, 건너뛰는 프레임 수. */
const PROBE_RES = 32;
const PROBE_STEP = 4;

/** 프레임에서 실제로 그림이 있는 자리. 모두 기기 픽셀이다. */
export interface SheetCrop {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface FrameSheet {
  readonly key: string;
  readonly canvas: HTMLCanvasElement;
  readonly context: CanvasRenderingContext2D;
  readonly res: number;
  readonly crop: SheetCrop;
  readonly frames: number;
  readonly columns: number;
  readonly rows: number;
  /** 한 바퀴(ms). */
  readonly durationMs: number;
  readonly bytes: number;
}

export interface SheetPlacement {
  readonly sheet: FrameSheet;
  readonly clip: HTMLElement;
  readonly animation: Animation;
}

const inUse = new Set<FrameSheet>();
/** 자리를 떠난 시트. 상태가 되돌아오면 다시 그리지 않고 쓴다. 오래된 것이 앞이다. */
const idle = new Map<string, FrameSheet>();
let usedBytes = 0;

/** 이 캔버스 자리에 시트를 올릴 수 있는가. */
export function canPlaySheet(canvas: HTMLCanvasElement): boolean {
  return canvas.parentElement !== null && typeof canvas.animate === "function";
}

/**
 * 제 움직임을 지키는 자리(더 월드)인가. 그 안은 3D 장면이 늘 새로 그려져 시트로 줄어드는 것이 없으므로,
 * 바퀴에 맞추지 않은 원래 박자로 직접 그린다.
 */
export function keepsOwnMotion(canvas: HTMLCanvasElement): boolean {
  return canvas.closest?.('[data-motion-scope="independent"]') != null;
}

/** 시트의 장수를 정하는 것은 설정의 가벼운 모션뿐이다. 창이 뒤로 간 동안의 감속은 시트를 다시 만들 까닭이 아니다. */
export function prefersLightMotion(): boolean {
  return document.documentElement.hasAttribute("data-light-motion");
}

const PACING_ATTRIBUTES: ReadonlySet<string | null> = new Set(["data-state-motion", "data-avatar-pacing"]);

/** 직접 그리는 박자만 바뀌었는가. 그렇다면 시트는 그대로 두어도 된다. */
export function changesOnlyPacing(records: readonly MutationRecord[]): boolean {
  return records.every((record) => PACING_ATTRIBUTES.has(record.attributeName));
}

function discard(sheet: FrameSheet): void {
  usedBytes -= sheet.bytes;
  sheet.canvas.width = 0;
  sheet.canvas.height = 0;
}

/** 프레임이 들어갈 빈 시트. 상한을 넘거나 자리를 낼 수 없으면 null 이다. */
function createSheet(key: string, res: number, crop: SheetCrop, frames: number, durationMs: number): FrameSheet | null {
  const rows = Math.min(frames, Math.floor(SHEET_MAX_SIDE / crop.height), Math.ceil(Math.sqrt((frames * crop.width) / crop.height)));
  const columns = Math.ceil(frames / rows);
  const width = columns * crop.width;
  const height = rows * crop.height;
  const bytes = width * height * 4;
  if (width > SHEET_MAX_SIDE || bytes > SHEET_MAX_BYTES) return null;
  for (const [oldKey, old] of idle) {
    if (usedBytes + bytes <= SHEET_BUDGET_BYTES) break;
    idle.delete(oldKey);
    discard(old);
  }
  if (usedBytes + bytes > SHEET_BUDGET_BYTES) return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return null;
  usedBytes += bytes;
  const sheet = { key, canvas, context, res, crop, frames, columns, rows, durationMs, bytes };
  inUse.add(sheet);
  return sheet;
}

/** 시트 안에서 프레임이 놓이는 왼쪽 위(기기 픽셀). 위에서 아래로 채운다. */
function sheetCell(sheet: FrameSheet, frame: number): { readonly x: number; readonly y: number } {
  return { x: Math.floor(frame / sheet.rows) * sheet.crop.width, y: (frame % sheet.rows) * sheet.crop.height };
}

/** 자리를 떠난 같은 시트가 있으면 꺼내 온다. */
export function takeIdleSheet(key: string): FrameSheet | null {
  const sheet = idle.get(key);
  if (!sheet) return null;
  idle.delete(key);
  inUse.add(sheet);
  return sheet;
}

/** 다 쓴 시트를 돌려놓는다. `keep`이 거짓이면 버린다. */
export function releaseSheet(sheet: FrameSheet, keep: boolean): void {
  if (!inUse.delete(sheet)) return;
  if (!keep || idle.has(sheet.key)) discard(sheet);
  else idle.set(sheet.key, sheet);
}

export function clearIdleSheets(): void {
  for (const sheet of idle.values()) discard(sheet);
  idle.clear();
}

/**
 * 시트를 `host` 위에 올려 돌린다. `originMs`는 0번 프레임의 시각이다. 직접 그리는 쪽과 같은 시계를 쓰면
 * 바꿔 끼우는 순간에도 자세가 이어진다.
 */
export function playSheet(host: HTMLElement, sheet: FrameSheet, originMs: number): SheetPlacement {
  const { canvas, crop, res, rows, columns, frames, durationMs } = sheet;
  const clip = document.createElement("span");
  const percent = (value: number): string => `${value * 100}%`;
  Object.assign(clip.style, {
    position: "absolute",
    overflow: "hidden",
    pointerEvents: "none",
    left: percent(crop.x / res),
    top: percent(crop.y / res),
    width: percent(crop.width / res),
    height: percent(crop.height / res),
  });
  Object.assign(canvas.style, {
    position: "absolute",
    left: "0",
    top: "0",
    maxWidth: "none",
    width: percent(columns),
    height: percent(rows),
    willChange: "transform",
  });
  clip.append(canvas);
  host.append(clip);
  const keyframes = Array.from({ length: frames + 1 }, (_, index) => {
    const frame = index % frames;
    return {
      transform: `translate(${(-Math.floor(frame / rows) / columns) * 100}%, ${(-(frame % rows) / rows) * 100}%)`,
      easing: "step-end",
    };
  });
  const animation = canvas.animate(keyframes, { duration: durationMs, iterations: Number.POSITIVE_INFINITY });
  animation.startTime = originMs;
  return { sheet, clip, animation };
}

export function removePlacement(placement: SheetPlacement, keep: boolean): void {
  placement.animation.cancel();
  placement.clip.remove();
  placement.sheet.canvas.remove();
  releaseSheet(placement.sheet, keep);
}

/** 프레임 몇 장을 표면에 `columns` 칸씩 왼쪽 위부터 그린 결과. */
export interface DrawnFrames {
  /** 같은 배치의 그림. 시트로 옮긴 뒤 닫는다. */
  readonly source: () => CanvasImageSource;
  /** 왼쪽 위 `width`×`height`의 RGBA. 첫 줄이 맨 아래다(WebGL 순서). */
  readonly read: (width: number, height: number) => Uint8Array;
}

export interface SheetRequest {
  readonly key: string;
  readonly res: number;
  readonly frames: number;
  readonly durationMs: number;
  /** 표면이 커질 수 있는 한 변. */
  readonly surfaceMax: number;
  /** 그림에 함께 담을 그림자. CSS `filter`로 얹으면 시트가 넘어갈 때마다 화면을 GPU로 다시 합성한다. */
  readonly shadow?: SheetShadow | null;
  /** `frames`번째 프레임들을 `res` 크기로 그리고 `crop`만 남긴다. 지금 그릴 수 없으면 null 이다. */
  readonly draw: (frames: readonly number[], res: number, crop: SheetCrop, columns: number) => DrawnFrames | null;
}

/** CSS `drop-shadow(0 offsetY sigma color)`와 같은 그림자. 길이는 기기 픽셀이다. */
export interface SheetShadow {
  readonly offsetY: number;
  readonly sigma: number;
  readonly color: string;
}

/** 시트 한 장을 여러 프레임에 나눠 만든다. */
export interface SheetBuilder {
  readonly key: string;
  /** 조금 더 그린다. 다 되면 시트를, 만들 수 없으면 `"failed"`를, 아직이면 null 을 돌려준다. */
  step(): FrameSheet | "failed" | null;
  cancel(): void;
}

export function buildSheet(request: SheetRequest): SheetBuilder {
  const { key, res, frames, surfaceMax, shadow } = request;
  let sheet: FrameSheet | null = null;
  let next = 0;
  return {
    key,
    step() {
      if (!sheet) {
        const crop = findCrop(request);
        sheet = crop && createSheet(key, res, crop, frames, request.durationMs);
        return sheet ? null : "failed";
      }
      const { crop } = sheet;
      const columns = Math.max(1, Math.floor(surfaceMax / crop.width));
      const fits = columns * Math.max(1, Math.floor(surfaceMax / crop.height));
      const count = Math.min(frames - next, fits, Math.max(1, Math.floor(PIXELS_PER_STEP / (crop.width * crop.height))));
      const drawn = request.draw(Array.from({ length: count }, (_, index) => next + index), res, crop, columns);
      if (!drawn) {
        this.cancel();
        return "failed";
      }
      const source = drawn.source();
      for (let index = 0; index < count; index += 1) {
        const cell = sheetCell(sheet, next + index);
        if (shadow) {
          sheet.context.save();
          sheet.context.beginPath();
          sheet.context.rect(cell.x, cell.y, crop.width, crop.height);
          sheet.context.clip();
          sheet.context.shadowColor = shadow.color;
          sheet.context.shadowOffsetY = shadow.offsetY;
          sheet.context.shadowBlur = shadow.sigma * 2;
        }
        sheet.context.drawImage(
          source,
          (index % columns) * crop.width, Math.floor(index / columns) * crop.height, crop.width, crop.height,
          cell.x, cell.y, crop.width, crop.height,
        );
        if (shadow) sheet.context.restore();
      }
      if (typeof ImageBitmap !== "undefined" && source instanceof ImageBitmap) source.close();
      next += count;
      return next < frames ? null : sheet;
    },
    cancel() {
      if (sheet) releaseSheet(sheet, false);
      sheet = null;
    },
  };
}

/** 한 바퀴 동안 그림이 닿는 자리. 작은 크기로 드문드문 그려 알파를 읽는다. */
function findCrop(request: SheetRequest): SheetCrop | null {
  const frames = Array.from({ length: Math.ceil(request.frames / PROBE_STEP) }, (_, index) => index * PROBE_STEP);
  const columns = Math.floor(request.surfaceMax / PROBE_RES);
  const drawn = request.draw(frames, PROBE_RES, { x: 0, y: 0, width: PROBE_RES, height: PROBE_RES }, columns);
  if (!drawn) return null;
  const width = columns * PROBE_RES;
  const pixels = drawn.read(width, Math.ceil(frames.length / columns) * PROBE_RES);
  let left = PROBE_RES;
  let right = -1;
  let top = PROBE_RES;
  let bottom = -1;
  for (let index = 3; index < pixels.length; index += 4) {
    if (pixels[index] === 0) continue;
    const at = (index - 3) / 4;
    const x = (at % width) % PROBE_RES;
    const y = PROBE_RES - 1 - (Math.floor(at / width) % PROBE_RES);
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  if (right < left) return null;
  // 드문드문 읽은 만큼 한 칸 넉넉히 잡는다. 그림자가 있으면 번지는 만큼 더 잡는다.
  const scale = request.res / PROBE_RES;
  const spread = request.shadow ? Math.ceil(request.shadow.sigma * 3 + request.shadow.offsetY) : 0;
  const x = Math.max(0, Math.floor((left - 1) * scale) - spread);
  const y = Math.max(0, Math.floor((top - 1) * scale) - spread);
  return {
    x,
    y,
    width: Math.min(request.res, Math.ceil((right + 2) * scale) + spread) - x,
    height: Math.min(request.res, Math.ceil((bottom + 2) * scale) + spread) - y,
  };
}

/** 한 번 끼어드는 동작의 앞뒤를 섞는 시간. 동작의 처음과 끝은 바탕 자세와 거의 같다. */
const INTERLUDE_FADE_MS = 120;

/** 도는 시트 위에 다른 시트를 한 번 틀고 돌아온다. 끝나거나 그만두면 스스로 걷는다. */
export function playInterlude(base: SheetPlacement, sheet: FrameSheet): SheetPlacement {
  const host = base.clip.parentElement!;
  const placement = playSheet(host, sheet, 0);
  const now = document.timeline.currentTime;
  placement.animation.effect?.updateTiming({ iterations: 1, fill: "both" });
  placement.animation.startTime = typeof now === "number" ? now : null;
  const { durationMs } = sheet;
  const edge = Math.min(0.5, INTERLUDE_FADE_MS / durationMs);
  placement.clip.animate([{ opacity: 0 }, { opacity: 1, offset: edge }, { opacity: 1, offset: 1 - edge }, { opacity: 0 }], { duration: durationMs, fill: "forwards" });
  base.clip.animate(
    [{ opacity: 1 }, { opacity: 1, offset: edge }, { opacity: 0, offset: edge }, { opacity: 0, offset: 1 - edge }, { opacity: 1, offset: 1 - edge }, { opacity: 1 }],
    { duration: durationMs },
  );
  return placement;
}
