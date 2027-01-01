/**
 * 미리 그린 프레임 시트. 한 바퀴의 프레임을 캔버스 한 장에 늘어놓고 `transform`만 넘겨 보여 준다.
 *
 * 화면이 GPU로 새로 그리기를 계속하면 Apple GPU 드라이버가 수백 MB를 잡아 둔다. 시트는 만든 뒤에 다시 그리지 않으므로
 * 움직이면서도 그 몫이 없다. 시트는 비싸니 전체 상한을 두고, 쓰지 않는 것은 오래된 순서로 버린다.
 */

/** 화면에 둔 것과 다시 쓰려고 들고 있는 것을 합친 상한. */
export const SHEET_BUDGET_BYTES = 512 * 1024 * 1024;
/** 한 장의 상한. 이보다 크면 만들지 않고 직접 그린다. 가장 큰 것은 제독 채팅의 큰 제독(112px, 약 183MB)이다. */
export const SHEET_MAX_BYTES = 192 * 1024 * 1024;
/** 자리를 떠난 시트를 다시 쓰려고 들고 있는 상한. 만드는 동안에도 직접 그리므로 많이 남겨 둘 까닭이 없다. */
const SHEET_IDLE_BYTES = 64 * 1024 * 1024;
const SHEET_MAX_SIDE = 8192;
/** 한 번에 시트로 그리는 픽셀 수. 화면이 끊기지 않게 나눠 그린다. */
const PIXELS_PER_STEP = 256 * 1024;
/** 그림이 있는 자리를 찾을 때 그리는 크기와, 건너뛰는 프레임 수. */
const PROBE_RES = 32;
const PROBE_STEP = 4;
/** 한 장이 이보다 짧으면(초당 120장) 화면 갱신과 겹치지 않게 시점을 맞춘다. */
const ALIGN_BELOW_MS = 12;
const ALIGN_EVERY_MS = 1000;
const ALIGN_SAMPLES = 8;
/** 장의 한가운데에서 이만큼(장 길이에 대한 비율) 벗어나면 옮긴다. */
const ALIGN_TOLERANCE = 0.15;

/** 프레임에서 실제로 그림이 있는 자리. 모두 기기 픽셀이다. */
export interface SheetCrop {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 그림이 자리보다 넓을 때 놓는 법. `extent`는 자리에 대한 배수, `lift`는 가운데에서 위로 옮기는 몫(자리 높이에 대한 비율)이다. */
export interface SheetFrame {
  readonly extent: number;
  readonly lift: number;
}
const WHOLE_FRAME: SheetFrame = { extent: 1, lift: 0 };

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

/** 시트의 장수를 정하는 것은 설정의 움직임 단계다. 창이 뒤로 간 동안의 감속은 시트를 다시 만들 까닭이 아니다. */
export function prefersLightMotion(): boolean {
  return document.documentElement.hasAttribute("data-light-motion");
}

/** 부드럽게 단계에서는 작은 아바타나 비포커스 여부와 무관하게 60fps로 고정한다. */
export function prefersSmoothMotion(): boolean {
  return document.documentElement.dataset.motionLevel === "smooth";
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
  if (!keep || idle.has(sheet.key) || sheet.bytes > SHEET_IDLE_BYTES) {
    discard(sheet);
    return;
  }
  idle.set(sheet.key, sheet);
  let held = 0;
  for (const old of idle.values()) held += old.bytes;
  for (const [key, old] of idle) {
    if (held <= SHEET_IDLE_BYTES) break;
    idle.delete(key);
    discard(old);
    held -= old.bytes;
  }
}

export function clearIdleSheets(): void {
  for (const sheet of idle.values()) discard(sheet);
  idle.clear();
}

/**
 * 시트를 `host` 위에 올려 돌린다. `originMs`는 0번 프레임의 시각이다. 직접 그리는 쪽과 같은 시계를 쓰면
 * 바꿔 끼우는 순간에도 자세가 이어진다. 그림이 `host`보다 넓으면 `frame`으로 맞춘다.
 */
export function playSheet(host: HTMLElement, sheet: FrameSheet, originMs: number, { extent, lift }: SheetFrame = WHOLE_FRAME): SheetPlacement {
  const { canvas, crop, res, rows, columns, frames, durationMs } = sheet;
  const clip = document.createElement("span");
  const percent = (value: number): string => `${value * 100}%`;
  Object.assign(clip.style, {
    position: "absolute",
    overflow: "hidden",
    pointerEvents: "none",
    left: percent(0.5 + (crop.x / res - 0.5) * extent),
    top: percent(0.5 - lift + (crop.y / res - 0.5) * extent),
    width: percent((crop.width / res) * extent),
    height: percent((crop.height / res) * extent),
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
  if (durationMs / frames < ALIGN_BELOW_MS) {
    aligned.set(animation, { originMs, stepMs: durationMs / frames, shiftMs: 0 });
    scheduleAlign(0);
  }
  return { sheet, clip, animation };
}

/** 화면에서만 걷는다. 시트는 그대로 남아 다시 틀 수 있다. */
export function detachPlacement(placement: SheetPlacement): void {
  aligned.delete(placement.animation);
  placement.animation.cancel();
  placement.clip.remove();
  placement.sheet.canvas.remove();
}

export function removePlacement(placement: SheetPlacement, keep: boolean): void {
  detachPlacement(placement);
  releaseSheet(placement.sheet, keep);
}

/**
 * 장이 넘어가는 순간이 화면 갱신과 겹치면, 갱신 시각의 작은 흔들림만으로 같은 장이 두 번 나오고 다음 장을 건너뛴다.
 * 120Hz 화면에서 초당 120장이 90장까지 떨어진다. 갱신 시각이 장의 한가운데에 오도록 시작 시각을 한 장 안에서 옮긴다.
 * 모니터의 갱신 주기는 정확히 1/120초가 아니어서 조금씩 밀리므로 가끔 다시 맞춘다.
 */
const aligned = new Map<Animation, { readonly originMs: number; readonly stepMs: number; shiftMs: number }>();
let alignPending = false;

function scheduleAlign(delayMs: number): void {
  if (alignPending) return;
  alignPending = true;
  const times: number[] = [];
  const sample = (time: number): void => {
    times.push(time);
    if (times.length < ALIGN_SAMPLES) {
      requestAnimationFrame(sample);
      return;
    }
    alignSheets(times);
    alignPending = false;
    if (aligned.size > 0) scheduleAlign(ALIGN_EVERY_MS);
  };
  setTimeout(() => {
    if (aligned.size === 0) alignPending = false;
    else requestAnimationFrame(sample);
  }, delayMs);
}

function alignSheets(times: readonly number[]): void {
  for (const [animation, pace] of aligned) {
    const { originMs, stepMs } = pace;
    const start = originMs + pace.shiftMs;
    // 갱신 시각들이 한 장 안의 어디에 오는지 원 위에서 평균한다.
    let x = 0;
    let y = 0;
    for (const time of times) {
      const angle = ((time - start) / stepMs) * Math.PI * 2;
      x += Math.cos(angle);
      y += Math.sin(angle);
    }
    // 갱신 주기가 장 길이와 맞아떨어지지 않는 화면(144Hz 등)에서는 맞출 자리가 없다.
    if (Math.hypot(x, y) / times.length < 0.5) continue;
    const turn = Math.atan2(y, x) / (Math.PI * 2);
    const off = turn < 0 ? turn + 0.5 : turn - 0.5;
    if (Math.abs(off) < ALIGN_TOLERANCE) continue;
    let shift = pace.shiftMs + off * stepMs;
    // 직접 그리는 쪽의 시계에서 한 장 넘게 멀어지지 않는다.
    if (Math.abs(shift) > stepMs * 0.75) shift -= Math.sign(shift) * stepMs;
    pace.shiftMs = shift;
    animation.startTime = originMs + shift;
  }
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
  /** 메시가 많은 그림의 동기 픽셀 읽기 전에 한꺼번에 그릴 표본 상한. */
  readonly maxProbes?: number | undefined;
  readonly maxBatch?: number | undefined;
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
      const columns = Math.min(request.maxBatch ?? frames, Math.max(1, Math.floor(surfaceMax / crop.width)));
      const fits = columns * Math.max(1, Math.floor(surfaceMax / crop.height));
      const count = Math.min(frames - next, fits, request.maxBatch ?? frames, Math.max(1, Math.floor(PIXELS_PER_STEP / (crop.width * crop.height))));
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
  const step = request.maxProbes ? Math.max(PROBE_STEP, Math.ceil(request.frames / request.maxProbes)) : PROBE_STEP;
  const frames = Array.from({ length: Math.ceil(request.frames / step) }, (_, index) => index * step);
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
  const { durationMs } = sheet;
  const now = document.timeline.currentTime;
  // 갱신 시각이 장의 한가운데에 오게 반 장 앞서 시작한다.
  const placement = playSheet(host, sheet, (typeof now === "number" ? now : performance.now()) - durationMs / sheet.frames / 2);
  placement.animation.effect?.updateTiming({ iterations: 1, fill: "both" });
  const edge = Math.min(0.5, INTERLUDE_FADE_MS / durationMs);
  placement.clip.animate([{ opacity: 0 }, { opacity: 1, offset: edge }, { opacity: 1, offset: 1 - edge }, { opacity: 0 }], { duration: durationMs, fill: "forwards" });
  base.clip.animate(
    [{ opacity: 1 }, { opacity: 1, offset: edge }, { opacity: 0, offset: edge }, { opacity: 0, offset: 1 - edge }, { opacity: 1, offset: 1 - edge }, { opacity: 1 }],
    { duration: durationMs },
  );
  return placement;
}
