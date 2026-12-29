/**
 * 몇 초 앞의 제독을 한꺼번에 그려 두었다가 제시간에 넘기는 그림들.
 *
 * - 3D 캔버스에 쉬지 않고 그리면 Apple 드라이버가 16MB 블록을 24개쯤 붙들고 있다가 마지막으로 그린 1초쯤 뒤에 놓는다.
 *   그래서 몰아서 그리고, 넘기는 동안에는 GPU를 쓰지 않는다(CPU 2D 캔버스에 옮기기만 한다).
 * - 그림은 화면에 나갈 3D 캔버스에서 그대로 읽는다. 셰이더, 배율, 톤이 지금 화면과 같다.
 * - 몸이 있는 자리만 잘라 둔다.
 */

export interface TapeRect {
  readonly left: string;
  readonly top: string;
  readonly width: string;
  readonly height: string;
}

export interface TapePicture {
  readonly rect: TapeRect;
  readonly width: number;
  readonly height: number;
  /** 아직 GPU에서 돌아오지 않았으면 null이다. */
  image: ImageData | null;
  x: number;
  y: number;
  bytes: number;
}

/** 쉬지 않고 그리면 드라이버가 큰 블록을 붙드는 GPU인가. 다른 GPU에서는 줄어들 것이 없고 그림의 메모리만 더 든다. */
export function holdsDriverBlocks(gl: WebGL2RenderingContext): boolean {
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  return /\bApple\b/u.test(String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)));
}

/** 한 번에 받아 오는 크기. 크게 잡으면 렌더러와 GPU 프로세스가 그만큼을 계속 쥐고 있는다. */
const READ_BYTES = 4 * 1024 * 1024;

function freeBytes(buffer: ArrayBufferLike): void {
  // 큰 버퍼는 가비지 수집을 기다리면 수백 MB까지 쌓인다. 넘겨받아 바로 놓는다.
  (buffer as { transfer?: (length: number) => ArrayBuffer }).transfer?.(0);
}

/** 다시 쓰지 않을 그림의 메모리를 바로 놓는다. */
export function freePicture(picture: TapePicture | null): void {
  if (!picture?.image) return;
  freeBytes(picture.image.data.buffer);
  picture.image = null;
  picture.bytes = 0;
}

/** 아래에서 위로 쌓인 곱해진 알파 픽셀에서 몸이 있는 네모만 잘라 `putImageData`가 받는 꼴로 옮긴다. */
function cutPicture(source: Uint8Array, offset: number, width: number, height: number, picture: TapePicture): void {
  const words = new Uint32Array(source.buffer, source.byteOffset + offset, width * height);
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let first = 0;
    while (first < width && words[row + first] === 0) first += 1;
    if (first === width) continue;
    let last = width - 1;
    while (words[row + last] === 0) last -= 1;
    if (first < minX) minX = first;
    if (last > maxX) maxX = last;
    if (minY === height) minY = y;
    maxY = y;
  }
  if (maxX < 0) {
    picture.image = new ImageData(1, 1);
    picture.bytes = 4;
    return;
  }
  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  const image = new ImageData(w, h);
  const out = image.data;
  for (let y = 0; y < h; y += 1) {
    let from = offset + ((maxY - y) * width + minX) * 4;
    let to = y * w * 4;
    for (let x = 0; x < w; x += 1, from += 4, to += 4) {
      const alpha = source[from + 3]!;
      if (alpha === 0) continue;
      if (alpha === 255) {
        out[to] = source[from]!;
        out[to + 1] = source[from + 1]!;
        out[to + 2] = source[from + 2]!;
      } else {
        const gain = 255 / alpha;
        out[to] = source[from]! * gain;
        out[to + 1] = source[from + 1]! * gain;
        out[to + 2] = source[from + 2]! * gain;
      }
      out[to + 3] = alpha;
    }
  }
  picture.image = image;
  picture.x = minX;
  picture.y = height - 1 - maxY;
  picture.bytes = w * h * 4;
}

/** 3D 캔버스와 같은 자리에 겹쳐 두고 둘 가운데 하나만 보이는 그림 캔버스. */
export class TapeScreen {
  private readonly surface: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D;
  private drawn: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null = null;

  constructor(private readonly live: HTMLCanvasElement) {
    this.surface = live.ownerDocument.createElement("canvas");
    this.surface.className = live.className;
    this.surface.setAttribute("aria-hidden", "true");
    this.surface.dataset.companionTape = "";
    this.surface.style.display = "none";
    this.context = this.surface.getContext("2d", { willReadFrequently: true })!;
    live.after(this.surface);
  }

  show(picture: TapePicture): void {
    if (!picture.image) return;
    if (this.surface.width !== picture.width || this.surface.height !== picture.height) {
      this.surface.width = picture.width;
      this.surface.height = picture.height;
      this.drawn = null;
    }
    if (this.drawn) this.context.clearRect(this.drawn.x, this.drawn.y, this.drawn.width, this.drawn.height);
    this.context.putImageData(picture.image, picture.x, picture.y);
    this.drawn = { x: picture.x, y: picture.y, width: picture.image.width, height: picture.image.height };
    const { style } = this.surface;
    if (style.left !== picture.rect.left) style.left = picture.rect.left;
    if (style.top !== picture.rect.top) style.top = picture.rect.top;
    if (style.width !== picture.rect.width) style.width = picture.rect.width;
    if (style.height !== picture.rect.height) style.height = picture.rect.height;
    if (style.display === "none") {
      style.display = "";
      this.live.style.display = "none";
    }
  }

  hide(): void {
    if (this.surface.style.display === "none") return;
    this.surface.style.display = "none";
    this.live.style.display = "";
  }

  dispose(): void {
    this.hide();
    this.surface.remove();
    this.surface.width = 0;
    this.surface.height = 0;
  }
}

/** 방금 3D 캔버스에 그린 한 장을 바로 읽는다. 3D에서 그림으로 넘어가는 순간에만 쓴다. */
export function readPicture(gl: WebGL2RenderingContext, rect: TapeRect, width: number, height: number): TapePicture {
  const bytes = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
  const picture: TapePicture = { rect, width, height, image: null, x: 0, y: 0, bytes: 0 };
  cutPicture(bytes, 0, width, height, picture);
  return picture;
}

/**
 * 그린 그림을 기다리지 않고 GPU에서 받아 온다. 한 묶음씩 쓴다.
 * 그리는 2초쯤 동안 블록이 40개로 늘지만, 한 장씩 바로 읽는 쪽(24개)은 화면이 50ms 넘게 멈춘다.
 */
export class TapeReader {
  private buffer: WebGLBuffer | null = null;
  private pictures: TapePicture[] = [];
  private width = 0;
  private height = 0;
  private bytes: Uint8Array | null = null;

  constructor(private readonly gl: WebGL2RenderingContext) {}

  /** 이번 묶음에 담을 수 있는 장수를 준다. */
  begin(most: number, width: number, height: number): number {
    const { gl } = this;
    const count = Math.max(1, Math.min(most, Math.floor(READ_BYTES / (width * height * 4))));
    this.width = width;
    this.height = height;
    this.pictures = [];
    this.buffer = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buffer);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, count * width * height * 4, gl.STREAM_READ);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    return count;
  }

  read(rect: TapeRect): TapePicture {
    const { gl, width, height } = this;
    const picture: TapePicture = { rect, width, height, image: null, x: 0, y: 0, bytes: 0 };
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buffer);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, this.pictures.length * width * height * 4);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.pictures.push(picture);
    return picture;
  }

  /** 묶음이 다 돌아오면 그림을 채우고 `true`로 끝난다. */
  async finish(alive: () => boolean): Promise<boolean> {
    const { gl, width, height, buffer, pictures } = this;
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    let ok = fence !== null;
    while (fence && ok) {
      const status = gl.clientWaitSync(fence, 0, 0);
      if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) break;
      if (status === gl.WAIT_FAILED || !alive()) ok = false;
      else await new Promise((resolve) => setTimeout(resolve, 2));
    }
    if (fence) gl.deleteSync(fence);
    // 기다리는 사이 재생을 그만뒀다면 GPU가 끝냈어도 그림을 가져오지 않는다.
    const ready = ok && alive();
    if (ready) {
      const size = pictures.length * width * height * 4;
      if (!this.bytes || this.bytes.length < size) this.bytes = new Uint8Array(size);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.bytes, 0, size);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      pictures.forEach((picture, index) => cutPicture(this.bytes!, index * width * height * 4, width, height, picture));
    }
    gl.deleteBuffer(buffer);
    if (this.buffer === buffer) this.buffer = null;
    return ready;
  }

  rest(): void {
    if (this.bytes) freeBytes(this.bytes.buffer);
    this.bytes = null;
  }
}
