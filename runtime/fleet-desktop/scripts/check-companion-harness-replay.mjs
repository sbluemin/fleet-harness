#!/usr/bin/env node
// Run against the private dev server described in console-e2e/references/companion-harness.md.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const [flag, raw, ...extra] = process.argv.slice(2);
if (flag !== "--url" || !raw || extra.length) {
  throw Error("Usage: node check-companion-harness-replay.mjs --url http://127.0.0.1:<port>/companion-harness/");
}
const url = new URL(raw);
if (url.protocol !== "http:" || !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)
    || !url.port || url.port === "47470" || url.username || url.password || url.search || url.hash
    || url.pathname !== "/companion-harness/") throw Error("Expected a dedicated loopback companion harness URL");

const session = `fleet-console-e2e-companion-${randomUUID()}`;
const helper = (name) => fileURLToPath(new URL(`../../../.claude/skills/console-e2e/scripts/${name}`, import.meta.url));
const call = (bin, args) => execFileSync(bin, args, { encoding: "utf8", timeout: 30_000 });
const browser = (...args) => call("agent-browser", ["--session", session, ...args]);
const evaluate = (js) => JSON.parse(browser("--json", "eval", js)).data.result;
const selector = (id) => `[data-testid="harness-${id}"]`;
const text = (id) => browser("get", "text", selector(id)).trim();
const click = (id) => browser("click", selector(id));
const wait = (condition) => browser("wait", "--fn", condition, "--timeout", "8000");
const perf = "window.__fleetCompanionPerf?.()";
const isHovered = `${perf}?.hoveredCommodoreId === 'companion-b' && ${perf}.pointerPassthrough === false`;
const isClear = `${perf}?.hoveredCommodoreId === null && ${perf}.pointerPassthrough === true`;

function pointAt(actor) {
  const point = evaluate(`(() => {
    const c = document.querySelector('.companion-overlay-canvas'), r = c.getBoundingClientRect();
    const actors = ${perf}.actors;
    const b = actors.find(a => a.commodoreId === 'companion-b');
    const w = c.clientWidth, h = c.clientHeight;
    const local = ${actor ? "[b.hitX, b.hitY]" : "[[24,24],[w-24,24],[24,h-24],[w-24,h-24]].find(([x,y]) => actors.every(a => Math.hypot(a.hitX-x,a.hitY-y) > a.hitRadius+20))"};
    if (!local) return null;
    const x = r.left+local[0]*r.width/w, y = r.top+local[1]*r.height/h;
    return document.elementFromPoint(x,y) === c ? [x,y] : null;
  })()`);
  assert.ok(point, "expected an unobstructed point on the overlay canvas");
  browser("mouse", "move", ...point.map(String));
}
function pressAndRelease() {
  browser("mouse", "down", "left");
  browser("mouse", "up", "left");
}

function round() {
  click("reset");
  wait(`${perf}?.actors.length === 2 && ${perf}.actors[0].moving === false && ${perf}.actors[1].moving === true`);
  assert.equal(text("selection-count"), "0");
  assert.equal(text("last-selected-id"), "none");

  // Listen at the same two DOM boundaries as the real renderer, not just to the replay control.
  evaluate(`(() => {
    window.__companionExitTrace = [];
    for (const [target,name] of [[document.documentElement,'mouseleave'],[window,'blur']]) {
      target.addEventListener(name, e => window.__companionExitTrace.push([e.type,e.relatedTarget === null]), {once:true});
    }
  })()`);
  click("replay-run");
  wait(`document.querySelector('${selector("replay-status")}').dataset.replayResult === 'pass'`);
  assert.deepEqual(evaluate("window.__companionExitTrace"), [["mouseleave", true], ["blur", true]]);
  assert.equal(evaluate(isHovered), true, "DOM leave must not clear the host-tracked hover");
  assert.equal(text("selection-count"), "0", "replay alone must not select");

  pointAt(true);
  assert.equal(evaluate(isHovered), true);
  pointAt(true); // B can still be walking; hit-test again immediately before pressing.
  pressAndRelease();
  wait(`document.querySelector('${selector("selection-count")}').textContent === '1'`);
  assert.equal(text("last-selected-id"), "companion-b");
  assert.equal(evaluate(`${perf}.selectedCommodoreId`), "companion-b");
  pointAt(false);
  pressAndRelease();
  assert.equal(text("selection-count"), "1", "empty canvas must not select again");
  assert.equal(text("last-selected-id"), "companion-b");
  assert.equal(evaluate(isClear), true, "moving away must restore passthrough");
}

let closed = false;
function close() {
  if (!closed) { closed = true; call(process.execPath, [helper("close-owned-session.mjs"), session]); }
}
for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
  process.once(signal, () => { close(); process.exit(code); });
}
try {
  browser("--headed", "false", "--args", "--use-angle=swiftshader,--enable-unsafe-swiftshader", "open", "--init-script", helper("page-diagnostics.js"), url.href);
  browser("set", "viewport", "1440", "900");
  round();
  browser("select", selector("monitor-select"), "2560x1440");
  assert.ok(evaluate(`(() => {
    const c = document.querySelector('.companion-overlay-canvas'), r = c.getBoundingClientRect();
    return c.clientWidth === 2560 && r.width < c.clientWidth &&
      [r.left+8, r.right-8].every(x => [r.top+8, r.bottom-8].every(y => document.elementFromPoint(x,y) === c));
  })()`), "all four corners of the scaled monitor must be visible");
  round();
  const {errors, rejections, consoleErrors} = evaluate("window.__fleetE2E");
  assert.deepEqual([...errors, ...rejections, ...consoleErrors], []);
} finally { close(); }
console.log("PASS (2 rounds): A idle / B moving; leave + blur retained B; B click = 1; empty click = 1; reset = 0.");
