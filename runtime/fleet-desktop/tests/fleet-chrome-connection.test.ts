import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { FleetChromeCommand, FleetChromeResult } from "@fleet-console/protocol/desktop";
import type { FleetChromeHost } from "../src/fleet-chrome/host.js";

vi.mock("../src/fleet-chrome/record.js", () => ({
  createChromeRecorder: (host: FleetChromeHost) => ({ run: host.run, dispose() {} }),
}));
const { connectFleetChrome } = await import("../src/fleet-chrome-connection.js");

describe("Chrome for a Console on another machine", () => {
  it("uploads only files that Console offers, keeps its tabs apart, and ends with the machine", async () => {
    const results = new Map<string, FleetChromeResult>();
    let stream: http.ServerResponse | undefined;
    const server = http.createServer(async (req, res) => {
      if (req.headers.authorization !== "Bearer lock") return void res.writeHead(401).end();
      if (req.method === "GET") {
        stream = res;
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        return void res.write('event: ready\ndata: "ch"\n\n');
      }
      let text = "";
      for await (const chunk of req) text += chunk;
      const body = JSON.parse(text) as { file?: string; id?: string; result?: FleetChromeResult };
      if (body.file) {
        return void (body.file === "f1" ? res.writeHead(200, { "Content-Length": 5 }).end("hello") : res.writeHead(404).end());
      }
      if (body.id) results.set(body.id, body.result!);
      res.writeHead(204).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const ran: FleetChromeCommand[] = [];
    const chrome = connectFleetChrome({
      status: () => ({ installed: true, connected: true, version: "0.1.17", availableVersion: "0.1.17", platform: "darwin", error: null, activeGroup: null }),
      run: async (command) => {
        ran.push(command);
        if (command.action === "tabs_context") return { value: { currentTabId: "t0" } };
        const steps = command.input.actions as { name: string; input: { tabId?: string } }[] | undefined;
        return { value: steps ? { results: steps.map(({ name, input }, index) => ({ index, name, value: { tabId: input.tabId } })) } : { tabId: command.input.tabId } };
      },
      dispose: async () => {},
    }, async () => { throw new Error("off"); });
    const send = async (id: string, action: string, input: object, uploads?: object[]) => {
      stream!.write(`event: request\ndata: ${JSON.stringify({ id, command: { action, input, uploads, owner: "o", participant: "p", groupKey: "admiral:primary" } })}\n\n`);
      return vi.waitFor(() => { const result = results.get(id); if (!result) throw new Error("pending"); return result; });
    };
    const upload = (id: string, file: string, uploads?: object[]) => send(id, "act", { action: "upload", tabId: "t1", files: [file] }, uploads);
    try {
      chrome.sync([{ key: "ssh:box", origin, token: "lock", ownerId: "me", accessPath: "ssh" }]);
      await vi.waitFor(() => expect(stream).toBeDefined());

      expect(await upload("1", "/etc/hosts")).toEqual({ error: "browser_upload_path_denied" });
      expect(await upload("2", "gone", [{ id: "gone", name: "x.txt" }])).toEqual({ error: "browser_file_stage_failed" });
      expect(ran).toHaveLength(0);

      await upload("3", "f1", [{ id: "f1", name: "../note.txt" }]);
      const [first] = ran.at(-1)!.input.files as string[];
      expect(path.basename(first!)).toBe("note.txt");
      expect(fs.readFileSync(first!, "utf8")).toBe("hello");
      expect(ran.at(-1)!.groupKey).not.toBe("admiral:primary");
      await send("4", "tabs_close", { tabId: "t1" });
      expect(fs.existsSync(first!)).toBe(false);

      // The files stay with the tab that was selected, not the one the batch moved to.
      await send("6", "browser_batch", { actions: [
        { name: "act", input: { action: "upload", files: ["f1"] } }, { name: "tabs_select", input: { tabId: "t9" } },
      ] }, [{ id: "f1", name: "note.txt" }]);
      const [batched] = (ran.at(-1)!.input.actions as { input: { files: string[] } }[])[0]!.input.files;
      await send("7", "tabs_close", { tabId: "t9" });
      expect(fs.existsSync(batched!)).toBe(true);
      await send("8", "tabs_close", { tabId: "t0" });
      expect(fs.existsSync(batched!)).toBe(false);

      await upload("5", "f1", [{ id: "f1", name: "note.txt" }]);
      const [second] = ran.at(-1)!.input.files as string[];
      expect(fs.existsSync(second!)).toBe(true);
      chrome.sync([]);
      expect(fs.existsSync(second!)).toBe(false);
      await vi.waitFor(() => expect(stream!.destroyed).toBe(true));
      await vi.waitFor(() => expect(ran.at(-1)!.action).toBe("release"));
    } finally {
      await chrome.stop();
      server.closeAllConnections();
      server.close();
    }
  });
});
