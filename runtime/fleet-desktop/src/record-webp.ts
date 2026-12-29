import { hash, randomUUID } from "node:crypto";
import type { DesktopRecordRegion } from "@fleet-console/protocol/desktop";
import { session, WebContentsView } from "electron";

interface WebpOptions {
  signal: AbortSignal;
  maxBytes: number;
  maxEdge: number;
  region?: DesktopRecordRegion;
}

interface Patch extends DesktopRecordRegion {
  webp: Uint8Array;
}

// An unattached, empty document runs only our codec. It has no preload, page or
// Console session, persistent storage, network access, or path back to the UI.
const codecPartition = `fleet-record-codec-${randomUUID()}`;
function codecView() {
  const isolated = session.fromPartition(codecPartition, { cache: false });
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
  isolated.webRequest.onBeforeRequest((request, respond) => respond({ cancel: request.url !== "about:blank" }));
  const view = new WebContentsView({
    webPreferences: {
      session: isolated, sandbox: true, nodeIntegration: false, contextIsolation: true,
      devTools: false, backgroundThrottling: false,
    },
  });
  view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  view.webContents.on("will-navigate", (event) => event.preventDefault());
  return view;
}

// Decode and compare *before* lossy compression. Keep just the previous pixels
// and encode the changed rectangle; WebP stores offsets in units of two pixels.
const installCodec = `(() => {
  let originalWidth, originalHeight, canvas, context, previous;
  globalThis.encode = async (base64, region, maxEdge) => {
    const image = await createImageBitmap(new Blob([Uint8Array.fromBase64(base64)]));
    try {
      const { x, y, width, height } = region ?? { x: 0, y: 0, width: image.width, height: image.height };
      if (!canvas) {
        originalWidth = image.width;
        originalHeight = image.height;
        if (x + width > originalWidth || y + height > originalHeight) return 'record_invalid_region';
        const scale = Math.min(1, maxEdge / Math.max(width, height));
        canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
        context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
        context.imageSmoothingQuality = 'high';
      } else if (image.width !== originalWidth || image.height !== originalHeight) {
        return 'record_target_resized';
      }
      // Crop first so the resampling filter cannot read outside the requested region.
      const source = region ? await createImageBitmap(image, x, y, width, height) : image;
      try {
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.drawImage(source, 0, 0, canvas.width, canvas.height);
      } finally {
        if (source !== image) source.close();
      }
    } finally {
      image.close();
    }

    const { width, height } = canvas;
    const pixels = new Uint32Array(context.getImageData(0, 0, width, height).data.buffer);
    let x = 0, y = 0, right = width, bottom = height;
    if (previous) {
      x = width;
      y = height;
      right = bottom = 0;
      for (let row = 0; row < height; row++) {
        const start = row * width;
        let left = 0, end = width;
        while (left < width && pixels[start + left] === previous[start + left]) left++;
        if (left === width) continue;
        while (pixels[start + end - 1] === previous[start + end - 1]) end--;
        x = Math.min(x, left & ~1);
        y = Math.min(y, row & ~1);
        right = Math.max(right, end);
        bottom = row + 1;
      }
      if (!right) return null;
    }
    previous = pixels;
    let patch = canvas;
    if (x || y || right !== width || bottom !== height) {
      patch = new OffscreenCanvas(right - x, bottom - y);
      patch.getContext('2d', { alpha: false }).drawImage(canvas, -x, -y);
    }
    const blob = await patch.convertToBlob({ type: 'image/webp', quality: 0.82 });
    return { x, y, width: patch.width, height: patch.height, webp: await blob.bytes() };
  };
})()`;

// RIFF WebP extended header (12) + VP8X (18) + ANIM (14). Loop forever.
const headerBytes = 44;
function animationHeader(bytes: number, width: number, height: number) {
  const header = Buffer.alloc(headerBytes);
  header.write("RIFF");
  header.writeUInt32LE(bytes - 8, 4);
  header.write("WEBPVP8X", 8);
  header.writeUInt32LE(10, 16);
  header[20] = 0x02; // animation
  header.writeUIntLE(width - 1, 24, 3);
  header.writeUIntLE(height - 1, 27, 3);
  header.write("ANIM", 30);
  header.writeUInt32LE(6, 34);
  return header;
}

// Chromium may prefix the opaque canvas's VP8 chunk with VP8X and an sRGB
// profile. ANMF takes only the image chunk, including its even-byte padding.
function imageChunk(webp: Uint8Array) {
  const still = Buffer.from(webp.buffer, webp.byteOffset, webp.byteLength);
  for (let pos = 12; pos + 8 <= still.length; ) {
    const size = still.readUInt32LE(pos + 4);
    const end = pos + 8 + size + (size % 2);
    if (end > still.length) break;
    if (still.toString("ascii", pos, pos + 4) === "VP8 ") return still.subarray(pos, end);
    pos = end;
  }
  throw new Error("record_encode_failed");
}

function animationFrame({ x, y, width, height, webp }: Patch) {
  const payload = imageChunk(webp);
  const header = Buffer.alloc(24);
  header.write("ANMF");
  header.writeUInt32LE(16 + payload.length, 4);
  header.writeUIntLE(x / 2, 8, 3);
  header.writeUIntLE(y / 2, 11, 3);
  header.writeUIntLE(width - 1, 14, 3);
  header.writeUIntLE(height - 1, 17, 3);
  header[23] = 0x02;
  return { header, payload };
}

/** Supply captures sequentially. Timestamps are elapsed milliseconds, not frame intervals. */
export async function createWebpEncoder({ signal, maxBytes, region, maxEdge }: WebpOptions) {
  if (signal.aborted) throw new Error("record_cancelled");
  if (!Number.isSafeInteger(maxEdge) || maxEdge < 1 || !Number.isSafeInteger(maxBytes)) throw new Error("record_encode_failed");
  if (region && (![region.x, region.y, region.width, region.height].every(Number.isSafeInteger)
    || region.x < 0 || region.y < 0 || region.width < 1 || region.height < 1)) {
    throw new Error("record_invalid_region");
  }
  const view = codecView();
  const contents = view.webContents;
  const chunks: Buffer[] = [];
  let total = headerBytes;
  let width = 0, height = 0;
  let last: Buffer | undefined;
  let lastDigest: string | undefined;
  let lastTime = 0, elapsed = 0, leadTrimMs = 0;
  let disposed = false;
  let cancelPending: (() => void) | undefined;
  function dispose() {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", dispose);
    cancelPending?.();
    chunks.length = 0;
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }
  // Electron may not settle executeJavaScript if its renderer disappears.
  async function run<T>(operation: () => Promise<T>): Promise<T> {
    if (disposed || cancelPending) throw new Error(signal.aborted ? "record_cancelled" : "record_encode_failed");
    const stopped = new Promise<never>((_, reject) => { cancelPending = reject; });
    try {
      return await Promise.race([operation(), stopped]);
    } catch {
      dispose();
      throw new Error(signal.aborted ? "record_cancelled" : "record_encode_failed");
    } finally {
      cancelPending = undefined;
    }
  }
  signal.addEventListener("abort", dispose, { once: true });
  contents.once("render-process-gone", dispose);
  contents.once("destroyed", dispose);
  await run(() => contents.loadURL("about:blank"));
  await run(() => contents.executeJavaScript(installCodec));

  // Trim lead-in and trailing stills, but never shorten pauses between actions.
  function endPrevious(atMs: number, final: boolean) {
    const hold = Math.max(1, Math.round(atMs) - lastTime);
    const duration = final || chunks.length === 2 ? Math.min(hold, 700) : hold;
    if (!final && chunks.length === 2) leadTrimMs = hold - duration;
    last?.writeUIntLE(duration, 20, 3);
    return duration;
  }
  return {
    async addFrame(image: Buffer, atMs: number) {
      // Skip the renderer round trip on an idle screen without retaining the full source.
      const patch: Patch | string | null = await run(async () => {
        const digest = hash("sha256", image);
        if (digest === lastDigest) return null;
        lastDigest = digest;
        return contents.executeJavaScript(`encode('${image.toString("base64")}', ${JSON.stringify(region ?? null)}, ${maxEdge})`);
      });
      if (typeof patch === "string") throw new Error(patch);
      if (!patch) return; // Extend the previous frame until the next actual change.
      const { header, payload } = animationFrame(patch);
      if (total + header.length + payload.length > maxBytes) throw new Error("record_too_large");
      total += header.length + payload.length;
      if (!last) {
        width = patch.width;
        height = patch.height;
      } else {
        elapsed += endPrevious(atMs, false);
        lastTime = Math.round(atMs);
      }
      last = header;
      chunks.push(header, payload);
    },
    finish(atMs: number, options?: { readonly allowPending?: boolean }) {
      if (signal.aborted) throw new Error("record_cancelled");
      if (disposed || (cancelPending && !options?.allowPending)) throw new Error("record_encode_failed");
      if (!last) throw new Error("record_no_frames");
      const durationMs = elapsed + endPrevious(atMs, true);
      const frames = chunks.length / 2;
      const bytes = Buffer.concat([animationHeader(total, width, height), ...chunks], total);
      if (options?.allowPending) dispose();
      return { bytes, frames, width, height, durationMs, leadTrimMs };
    },
    dispose,
  };
}
