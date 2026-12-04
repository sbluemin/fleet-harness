// Opt-in native acceptance probe for a disposable, isolated GUI VM. Not a Console endpoint or a CI test.
// Two test-owned editor apps must already be open with the exact run-specific window titles below.
// Run with tsx from fleet-core. The helper path is fixed to this worktree's build; nothing is downloaded or opened.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { ComputerUseService } from "../../features/computer-use/host/computer-use.js";
import { createComputerUseMcpHost } from "../../features/computer-use/host/mcp.js";
import { createFleetComputerUsePlatform } from "../../features/computer-use/runtime/fleet-helper.js";
import type { ObjectiveRecord } from "@fleet-console/protocol/features/objectives/shared/records/types";

const [run, mode] = process.argv.slice(2);
assert(process.env.FLEET_DISPOSABLE_GUI_VM === "1" && /^[a-f0-9]{12}$/.test(run ?? ""), "Requires an opted-in disposable VM and 12-hex run marker");
assert(mode === "baseline" || mode === "concurrent");
const platform = process.platform;
assert(platform === "win32" || platform === "darwin");
const helper = fileURLToPath(new URL(`../../../fleet-desktop/dist/helpers/${platform === "win32" ? "fleet-computer-use/fleet-computer-use.exe" : "Fleet Computer Use.app/Contents/MacOS/fleet-computer-use"}`, import.meta.url));
await access(helper);
const clock = () => Math.round(performance.timeOrigin + performance.now());
const service = new ComputerUseService({ enabled: () => true, platform: createFleetComputerUsePlatform({
  host: () => ({status:"connected", platform, osRelease: os.release(), hostLabel: null}),
  hello: () => ({relayVersion:1, platform, osRelease:os.release(), hostLabel:null, accessPath:"loopback", helper:{available:true,platformVersion:1}}),
  spawn: (mode) => spawn(helper, mode === "session" ? [] : [mode === "platform" ? "--platform" : "--paste-lease"], {stdio:"pipe",windowsHide:true}),
}) });
const records: ObjectiveRecord[] = ["A", "B"].map((key) => ({id:randomUUID(), commodoreId:"fixture", theaterId:"fixture", type:"agent", pluginId:null, title:`Test ${key}`, geometry:null, ts:{createdAt:0,updatedAt:0}, computerUse:{ enabled:true, language:"en" }}));
const host = createComputerUseMcpHost({service, objectiveRecords:() => records, experimentEnabled:() => true});
const connection = host.connect();
let requestId = 0;
try {
  const endpoint = (await connection.getEndpoint()).servers[0]!.url;
  assert(["127.0.0.1", "localhost", "[::1]"].includes(new URL(endpoint).hostname));
  const clients = records.map((obj, index) => {
    const session = connection.issueSessionToken({label:obj.id,cwd:process.cwd()})[0];
    assert.ok(session, "The fixture did not receive an MCP session");
    const {token} = session;
    return async (name:string, args:Record<string,unknown>) => {
      const start = clock();
      const res = await fetch(endpoint, {method:"POST", headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:++requestId,method:"tools/call",params:{name,arguments:args}})});
      assert.equal(res.status,200);
      const envelope: unknown = await res.json();
      assert.ok(envelope && typeof envelope === "object" && "result" in envelope);
      const result = envelope.result;
      assert.ok(result && typeof result === "object" && "content" in result && Array.isArray(result.content));
      const end = clock();
      const text = String(result.content[0]?.text ?? "");
      const error = ("isError" in result && result.isError === true) ? (text.match(/computer_use_[a-z_]+/)?.[0] ?? "tool_error") : null;
      console.log(JSON.stringify({caller:index ? "B":"A", name, action:args.action ?? args.op, start,end,error}));
      return {text,error,start,end};
    };
  });
  const [a,b] = clients as [typeof clients[number],typeof clients[number]];
  const title = (k:string) => `Fleet CU ${run} ${k}`;
  const lookup = async (c: typeof a, k:string) => {
    const list = await c("computer_apps", {query:title(k)});
    if (list.error) return {error:list.error,id:""};
    const lines = list.text.split("\n").filter((s) => /^w\d+ /.test(s) && s.includes(` ${JSON.stringify(title(k))} — `));
    assert.equal(lines.length, 1, `Expected exactly one fixture ${k} window`);
    return {id:lines[0]!.split(" ")[0]!,error:null};
  };
  const wa=await lookup(a,"A"); assert.ifError(wa.error);
  const stateA=await a("computer_state",{window:wa.id}); assert.ifError(stateA.error);
  const wb=await lookup(b,"B");
  if(mode === "baseline") {
    assert.equal(wb.error,"computer_use_busy");
  } else {
    assert.ifError(wb.error);
    const stateB=await b("computer_state",{window:wb.id}); assert.ifError(stateB.error);
    const foreign=await lookup(b,"A"); assert.ifError(foreign.error);
    assert.match((await b("computer_state",{window:foreign.id})).text,/computer_use_(?:app_)?busy/);
    // An unmet, read-only predicate keeps each real native verify busy. Two serial waits cannot fit in this envelope.
    const verify=(c:typeof a,window:string) => c("computer_verify",{window,expect:[{label:`Missing ${run}`}],timeoutMs:2500});
    const [x,y]=await Promise.all([verify(a,wa.id),verify(b,wb.id)]);
    for (const result of [x,y]) { assert.ifError(result.error); assert.match(result.text,/unsatisfied.*after \d+ms/); }
    const nativeWait=(s:string)=>Number(s.match(/after (\d+)ms/)![1]);
    const nativeSum=nativeWait(x.text)+nativeWait(y.text), envelope=Math.max(x.end,y.end)-Math.min(x.start,y.start);
    console.log(JSON.stringify({nativeWaitMs:[nativeWait(x.text),nativeWait(y.text)],envelopeMs:envelope,minimumNativeOverlapMs:nativeSum-envelope}));
    assert.ok(nativeSum-envelope>250,"Native waits do not demonstrate overlap");
    await a("computer_session",{op:"end"});
    assert.ifError((await b("computer_state",{window:wb.id})).error);
    assert.ifError((await b("computer_state",{window:foreign.id})).error);
  }
  console.log(JSON.stringify({mode,platform,result:"pass"}));
} finally { await connection.dispose(); await host.dispose(); await service.stop(); }
