import { isUpdateId, isUpdateVersion } from "@fleet-console/protocol/features/updates/shared/contract";
import { consumeDesktopSse, parseDesktopSseEvent } from "./desktop-event-stream.js";

/** Only a compatible, freshly proven pre-capability home. Never execute a reconnect snapshot. */
export async function followLegacyHomeUpdate(origin: string, fetcher: typeof fetch, signal: AbortSignal, request: (version: string) => void) {
  const response = await fetcher(`${origin}/api/v1/desktop/update/events`, {
    headers: { Origin: origin, Accept: "text/event-stream" }, signal, redirect: "error", credentials: "omit",
  });
  if (response.status !== 200 || !response.body) { await response.body?.cancel(); return; }
  const seen = new Set<string>();
  let snapshot = true;
  await consumeDesktopSse(response.body, signal, 8192, (frame) => {
    const event = parseDesktopSseEvent(frame);
    if (event?.event !== "desktop:update") return;
    const data = event.payload as { requestId?: unknown; requestedVersion?: unknown } | null;
    const initial = snapshot;
    snapshot = false;
    if (!isUpdateId(data?.requestId) || !isUpdateVersion(data.requestedVersion) || seen.has(data.requestId)) return;
    seen.add(data.requestId);
    if (!initial && !signal.aborted) request(data.requestedVersion);
  });
}
