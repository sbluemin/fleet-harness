import { setTimeout as delay } from "node:timers/promises";
import { FLEET_CHROME_LIMIT, FLEET_CHROME_PATH, isFleetChromeRequest, type FleetChromeResult } from "@fleet-console/protocol/desktop";
import { FLEET_CHROME_TUNNEL, type HomeTunnel } from "@fleet-console/protocol/desktop/home-use";
import { managedBrowserHeaders, type ManagedBrowserConnection } from "./browser-connection.js";
import { isLoopbackConsoleOrigin } from "./console-links.js";
import { consumeDesktopSse, parseDesktopSseEvent } from "./desktop-event-stream.js";
import { createChromeRecorder } from "./fleet-chrome/record.js";
import type { FleetChromeHost } from "./fleet-chrome/host.js";
import { createChromeUploads } from "./fleet-chrome/uploads.js";

/** One native host serves only proven managers: the local Console and those in WSL and on SSH servers. Never forward a Console token to Chrome. */
export function connectFleetChrome(host: FleetChromeHost, openTunnel: (connection: ManagedBrowserConnection, port: unknown) => Promise<HomeTunnel>) {
  const sessions = new Map<string, { connection: ManagedBrowserConnection; abort: AbortController }>();
  let stopped = false;

  async function serve(connection: ManagedBrowserConnection, lifetime: AbortSignal) {
    const url = new URL(FLEET_CHROME_PATH, connection.origin);
    const headers = { ...managedBrowserHeaders(connection), Origin: connection.origin };
    const onThisSystem = connection.accessPath === "loopback";
    // Kept across reconnects: the person may still be about to submit the form.
    const uploads = createChromeUploads({ allowPaths: onThisSystem });
    lifetime.addEventListener("abort", uploads.dispose, { once: true });
    while (!lifetime.aborted) {
      const controller = new AbortController();
      const signal = AbortSignal.any([lifetime, controller.signal]);
      // The extension can outlive a Console restart. Release only this stream's participants.
      const recorder = createChromeRecorder(host);
      const active = new Map<string, string>();
      let channel: string | undefined;
      let lastStatus = "";
      let reporting = false;
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      const reset = () => controller.abort();
      function arm() {
        clearTimeout(watchdog);
        watchdog = setTimeout(reset, 30_000);
      }
      async function post(payload: object) {
        if (signal.aborted) return;
        try {
          const response = await fetch(url, {
            method: "POST", headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({ channel, ...payload }), redirect: "error",
            signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
          });
          await response.body?.cancel();
          if (!response.ok) reset();
        } catch { reset(); }
      }
      async function fetchFile(file: string, limit: number): Promise<Buffer> {
        const response = await fetch(url, {
          method: "POST", headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ channel, file }), redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
        });
        if (!response.ok || !(Number(response.headers.get("content-length")) <= limit)) {
          await response.body?.cancel();
          throw new Error(response.ok ? "stage_file_too_large" : "browser_file_stage_failed");
        }
        return Buffer.from(await response.arrayBuffer());
      }
      async function report() {
        if (!channel || reporting || signal.aborted) return;
        const status = { ...host.status(), receivesFiles: true };
        const key = JSON.stringify(status);
        if (key === lastStatus) return;
        reporting = true;
        lastStatus = key;
        try { await post({ status }); } finally { reporting = false; }
      }
      function onFrame(frame: string) {
        const event = parseDesktopSseEvent(frame);
        if (!event || signal.aborted) return;
        if (event.event === "ready" && typeof event.payload === "string" && !channel) {
          channel = event.payload;
          void report();
          heartbeat = setInterval(() => void report(), 1000);
          return;
        }
        if (!channel || event.event !== "request" || !isFleetChromeRequest(event.payload)) return reset();
        const { id, command } = event.payload;
        if (command.action === FLEET_CHROME_TUNNEL) {
          void openTunnel(connection, command.input.port).then((value): FleetChromeResult => ({ value }), (): FleetChromeResult => ({ error: "ssh_tunnel_failed" }))
            .then((result) => post({ id, result }));
          return;
        }
        const scoped = (id: string) => JSON.stringify([connection.key, id]);
        const owner = scoped(command.owner);
        const participant = scoped(command.participant);
        if (command.action === "cleanup") {
          for (const [id, current] of active) if (current === owner) active.delete(id);
        } else if (command.action === "release") active.delete(participant);
        else if (command.action !== "setup" && command.action !== "copy") active.set(participant, owner);
        // Another machine can use the same group key, for example its own Admiral. Its tabs stay apart.
        const groupKey = onThisSystem || command.groupKey === undefined ? command.groupKey : scoped(command.groupKey);
        const request = { ...command, owner, participant, groupKey };
        void uploads.run(request, { fetchFile, isCurrent: () => !signal.aborted && active.get(participant) === owner, next: recorder.run })
          .catch((): FleetChromeResult => ({ error: "chrome_command_failed" }))
          .then(async (result) => { await report(); await post({ id, result }); });
      }
      let retryMs = 1500;
      try {
        arm();
        const response = await fetch(url, { headers: { ...headers, Accept: "text/event-stream" }, signal, redirect: "error" });
        if (response.ok && response.body && response.headers.get("content-type")?.startsWith("text/event-stream")) {
          await consumeDesktopSse(response.body, signal, FLEET_CHROME_LIMIT, onFrame, arm);
        } else {
          if (response.status === 404) retryMs = 60_000;
          await response.body?.cancel();
        }
      } catch { /* The manager restarted or revoked its proof. Never replay a request. */ }
      finally {
        reset();
        recorder.dispose();
        clearInterval(heartbeat);
        clearTimeout(watchdog);
        for (const [participant, owner] of active) {
          void host.run({ action: "release", input: { reason: "manager_disconnected" }, owner, participant }).catch(() => undefined);
        }
      }
      await delay(retryMs, undefined, { signal: lifetime }).catch(() => undefined);
    }
  }

  return {
    sync(connections: readonly ManagedBrowserConnection[]) {
      if (stopped) return;
      const next = new Map(connections.filter(c => isLoopbackConsoleOrigin(c.origin)).map(c => [c.key, c]));
      for (const [key, { connection, abort }] of sessions) {
        const current = next.get(key);
        if (current && current.origin === connection.origin && current.token === connection.token && current.ownerId === connection.ownerId) {
          next.delete(key);
        } else {
          sessions.delete(key);
          abort.abort();
        }
      }
      for (const [key, connection] of next) {
        const abort = new AbortController();
        sessions.set(key, { connection, abort });
        void serve(connection, abort.signal);
      }
    },
    /** Ends one Console's use of Chrome now, before the next look at the machines. */
    drop(key: string) {
      sessions.get(key)?.abort.abort();
      sessions.delete(key);
    },
    async stop() {
      stopped = true;
      for (const session of sessions.values()) session.abort.abort();
      sessions.clear();
      await host.dispose();
    },
  };
}
