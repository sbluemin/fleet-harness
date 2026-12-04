# Remote access and pairing E2E

Remote access is the one Console surface the browser cannot reach on its own. The remote listener speaks TLS with a self-signed certificate, refuses every request without a session, and hands out `fleet://join?code=…` links that no browser follows. So the pairing checks below keep the browser on the **owner's side** — Settings, the control curtain, the standing bar — while the **guest device is simulated from Node** over real HTTPS. Standing away from home is the exception: the browser loads the remote origin itself, in [Standing away from home](#standing-away-from-home).

Read the base workflow first. This file covers only what it does not describe.

## The shape of a run

One isolated Console plays the host. A short Node script plays every remote device. The browser watches the host's screen. That shape is the pairing checks below, not registration of a second owned Console ([Register the link on a second owned Console](#register-the-link-on-a-second-owned-console)).

```
node script  --https-->  remote listener (LAN addr : remote port)  <- the "other device"
browser      --http-->   loopback listener (127.0.0.1 : port)      <- the owner's screen
```

Both listeners come from the one isolated server the base workflow already starts; nothing extra is launched. The remote listener has its own port (`remoteAccess.listenPort`), separate from the loopback Console port. Take the remote origin from `/api/v1/access-links`, never from the loopback port.

## Turn the listener on

The listener binds a real address of this machine (`remoteAccess.listenAddress`); loopback names are rejected on purpose.

```bash
BIND=$(ipconfig getifaddr "$(route -n get default | awk '/interface:/{print $2}')")   # macOS, default-route interface; on Linux read the LAN address of the active interface
[ -n "$BIND" ] || { echo "no LAN address: stop"; exit 1; }   # an empty listenAddress is refused with 400 invalid_remote_access
```

Enable it through the settings API with an `Origin` header, then read `/api/v1/access-links` back. That route reports the **live** listener, not the setting, so it is the only honest answer to "is remote access actually on". The write takes the whole `remoteAccess` object, so start from the current value: the server rejects the retired `bindHost` field, and a public endpoint (`publicEndpointEnabled: true`) also needs a matching `acknowledgment`, which this LAN-only run leaves off.

```js
const current = (await (await fetch(`${origin}/api/v1/settings/global`)).json()).remoteAccess;
await fetch(`${origin}/api/v1/settings/global`, {
  method: "PUT",
  headers: { "Content-Type": "application/json", Origin: origin },
  body: JSON.stringify({ remoteAccess: { ...current, enabled: true, publicEndpointEnabled: false, listenAddress: BIND, acknowledgment: null } }),
});
const status = await (await fetch(`${origin}/api/v1/access-links`)).json();
// status.listener.listening === true; status.listener.origin === `https://${BIND}:<remote port>`
// (the body is { listener: { listening, origin, lastError }, interfaces, links, devices, … })
const remotePort = Number(new URL(status.listener.origin).port || 443); // URL drops the default HTTPS port
```

Recheck the input contract in `runtime/fleet-core/features/settings/host/settings-domain.ts` (`isValidRemoteAccessInput`) when the request is refused; a `400 invalid_remote_access` is a fixture error, not a product result.

`listener.listening: false` with a `listener.lastError` means the bind failed; the console stays up and the UI must say so. Never read the setting and call it proof.

## Issue a link and decode it

Link creation needs the lock token. The link is an encoded envelope, not a URL to fetch — decode it to get the grant token:

```js
const issued = await (await fetch(`${origin}/api/v1/access-links?access=full`, {
  method: "POST", headers: { Authorization: `Bearer ${token}` },
})).json();
const code = new URL(issued.link).searchParams.get("code");
const envelope = JSON.parse(Buffer.from(code, "base64url").toString("utf8"));
// { v, endpoint, token, fingerprint, label }
```

Use `access=monitoring` for a read-only guest. Never print the lock token or the grant.

## Register the link on a second owned Console

Pairing uses one Console and a Node guest; registration uses two owned Consoles.

After `issue-access-link.mjs` writes `<remote-e2e-dir>/link.txt`:

```bash
node <worktree>/.claude/skills/console-e2e/scripts/add-remote-host.mjs <remote-e2e-dir> http://127.0.0.1:<home port>
```

The second argument is that owned home's loopback origin, from its lock port only. Stdout `{status,id,label,origin,error}` is the helper. A 2xx is not the on-screen host and not a certificate result — read those on the Settings > Remote access card (browser) or the sidebar console section (Desktop). The helper does not join; for an authenticated Desktop roster check, switch to the owned remote once to join if not already paired, then return home, and do not join again when that remote is already paired or a received link already switched to it. Do not print `link.txt`. No `rejectUnauthorized`: the product checks the certificate when it stores the link. The helper refuses a non-absolute path, anything under the user `~/.fleet`, and a home origin that is not loopback `http` or that is the user Console.

`prepare-owned-pair.mjs prepare|stop --worktree <worktree> --home <repo-root>/.fleet/e2e-<id>-h --remote <repo-root>/.fleet/e2e-<id>-r [--remote <repo-root>/.fleet/e2e-<id>-r2]` starts the home and one or two remote-role `serve` Consoles and registers each remote link; it neither joins nor launches Desktop. `stop` removes each caller-owned run directory only after its Console and wrapper stop. Each `remotes[].register.status` has the same evidence limits as `add-remote-host` above and does not prove local discovery. Other run directories follow [Run lifetime](setup.md#run-lifetime-and-reclamation). This pair helper's scoped create and `stop` route is the exception, and its existing gates stay.

A link stored on a `serve` process keeps its one-time credential in that process. Replacing the process (Desktop then serving the same data dir) drops it (`remote_host_not_paired`). Issue and register again against the origin that is actually up. A toggle is not that case.

## Speak to the remote listener

`fetch` will not do: the certificate is self-signed and the `Host` header must match the listener. Use `node:https` with the check disabled and the header set by hand. This is the pin's job in production, and the test stands in for it.

```js
https.request({
  host: BIND, port: remotePort, path: "/api/v1/join", method: "POST",
  rejectUnauthorized: false, checkServerIdentity: () => undefined,
  headers: { host: `${BIND}:${remotePort}`, "content-type": "application/json", cookie },
});
```

**Host casing matters.** curl preserves what you write; browsers lowercase it. A hostname bind that passes with a capitalized `Host` can still 403 every real request — verify header contracts at real-client fidelity.

## Pairing versus session — the distinction under test

A join answers with **two** cookies and they mean different things:

| Cookie | Lives | Ends when |
|---|---|---|
| `fleet_console_session_<port>` | the current connection | control reclaimed, idle timeout, console restart |
| `fleet_console_pairing_<port>` | until revoked | the device is removed, or the identity is rotated |

Grab both. Taking only `set-cookie[0]` gets the session and makes the resume path untestable:

```js
const jar = res.headers["set-cookie"].map((c) => c.split(";")[0]).join("; ");
const pairingOnly = jar.split("; ").filter((c) => c.startsWith("fleet_console_pairing_")).join("; ");
```

The contract worth pinning, in this order:

1. `POST /api/v1/join {token, device}` -> `204`, both cookies set. The device now appears in Settings.
2. Ordinary request with the pairing cookie **alone** -> `401`. A pairing is permission to reopen a session, not a session.
3. `DELETE /api/v1/access-sessions/:handle` (from loopback) -> `204`. The row survives; only the connection ended.
4. `POST /api/v1/join {}` with the pairing cookie -> `204`. **No link, no token.** This is the return path.
5. `DELETE /api/v1/paired-devices/:id` -> `204`. Now the same resume answers `401` and clears the cookie with `Max-Age=0`.

Step 4 is the fragile one: if the session is treated as the credential, every way it ends also destroys the device's way back, and the link has already burned.

## What the owner's screen must show

The browser side is where the guest becomes visible. Settings -> Remote access -> "Links and devices" holds one table mixing paired devices and unused links.

```js
[...document.querySelectorAll('.remote-table tbody tr')].map((tr) => ({
  cells: [...tr.querySelectorAll('td')].map((td) => td.textContent.trim()),
  buttons: [...tr.querySelectorAll('button')].map((b) => b.textContent.trim()),
}))
```

A connected device reads `Connected now` and carries **two** buttons — disconnect (reversible) and remove (permanent). After a disconnect the row stays, its time cell becomes relative, and only remove is left. A row that vanishes on disconnect is a regression.

Check `remote/paired-devices.json` under the isolated `FLEET_CONSOLE_DATA_DIR` too: it must contain the device but never the cookie secret.

## The curtain will block your clicks

A full remote session takes control, so the owner's screen raises the control curtain and the standing bar. That is correct behavior, and it will swallow clicks on anything behind it.

Follow the shared [Pointer target preflight](verification.md#pointer-target-preflight) before owner-side pointer input rather than concluding a covered button is broken. A hit on `control-curtain-scrim` means a remote device holds control (expected); `commissioning-card` means the first-run card still covers the screen (see [Fresh-window chrome preflight](verification.md#fresh-window-chrome-preflight)).

Dismiss the curtain with "Keep watching" to reach the standing bar; dismiss again if reload raises it, then repeat the shared preflight before continuing.

## Restarting and rotating

- Toggling remote access off and on **keeps** pairings. Sessions and unused links die with the listener; the devices come back with the same cookie.
- `POST /api/v1/remote-identity/rotations` unpairs everyone by design — the fingerprint those devices trusted is gone, so a pairing that could never connect again would be a lie in the list. Expect `devices: []` afterwards and a new fingerprint on the wire. Read `/api/v1/access-links` again afterwards instead of assuming the remote origin or port survived. To make an owned remote Console's stored fingerprint stale, run `rotate-remote-identity.mjs <remote-e2e-dir>` ([Register the link on a second owned Console](#register-the-link-on-a-second-owned-console)); its `rotate` status is the helper, not the certificate or recovery result on the Settings > Remote access card (browser) or the sidebar console section (Desktop).

**A toggle is not a restart, and the difference is the whole bug class.** The console port is dynamic by default, so a real process restart hands the loopback listener a new port while a toggle freezes it. Anything keyed to the port — the origin a peer console saved, the `fleet_console_pairing_<port>` cookie name — passes a toggle and fails a restart. Stop the process and start it again on the same `FLEET_CONSOLE_DATA_DIR`:

```js
// the loopback port MUST differ across the two boots, or the run proves nothing
const before = (await status()).origin;   // https://<bind>:<published>
// … kill, relaunch, read the new lock …
const after = (await status()).origin;    // must still be `before`
```

The remote listener keeps its own remembered port (`remoteAccess.listenPort`, persisted in `remote/listener.json`) rather than following the console port, so `origin` survives while the loopback port moves. A resume against the **old saved origin** with the pairing cookie alone must answer `204`; `ECONNREFUSED` means the listener followed the console port again, and `401` means the cookie name did.

Confirm the wire, not the state: read the certificate the listener actually presents and compare it to the reported fingerprint. A rotation that changes state while the listener keeps the old key breaks every pin.


## Standing away from home

Away is whether this window is standing on a remote Console rather than home (it is not the public endpoint — `publicEndpointEnabled` does not enter the predicate; [Turn the listener on](#turn-the-listener-on) leaves it off — and in a browser it is not a second loopback Console). The dock dot reads `useStandingAway` in `runtime/fleet-screen/core/client/src/chrome/components/command-band-system-cluster.tsx`:

- With no Desktop shell (standalone browser), home is a loopback `http` origin (`127.0.0.1`, `localhost`, or `[::1]`). The remote listener's `https://<LAN>:<remotePort>` is away. Another isolated Console at `http://127.0.0.1:<other port>` is still home.
- With the bundled-screen Desktop shell (`fleet-desktop://app`, default), the window stays on `fleet-desktop://app` across all servers and away is determined by the active `ServerStore` having `kind === "remote"` while `controlHolder === null`. On legacy Desktop `0.49.x`, home is `location.origin` equal to the shell's published `homeOrigin` (`GET /api/v1/desktop/shell`), and a neighbor Console is away once `location.origin` differs.

On `/objectives`, while the connection is live:

| Where | `.conversation-dock-status` |
|---|---|
| Home, no guest holding control | absent |
| Away, this browser on the remote listener | present, `data-connection="live"` |
| Owner loopback while a full guest holds control | absent |
| Desktop window on its home Console | absent |
| Desktop window on a remote/neighbor Console | present, `data-connection="live"` |
| Desktop window back on its home Console | absent |

`data-connection="offline"` is the coral disconnect dot. It is not away. A throwaway Theater is not required: with no Theater the sidebar is the starter (`[data-testid=side-bar-starter]`) and the dock still renders.

**Legacy `0.49.x` note — a synthesized shell URL is not away.** On legacy Desktop `0.49.x`, `desktopPickerUrl` (`/console/?desktop-surface=host-picker`, including `place=side`) only asks the shell to draw the host picker over the home page, keeping the window origin at home and the dot absent. The bundled-screen shell has no overlay host-picker navigation URL.

### Browser: load the remote listener

Seed the first-run state before the first navigation ([First-load commissioning state](setup.md#first-load-commissioning-state)), or the commissioning card covers the dock in a screenshot. Turn the listener on with [`issue-access-link.mjs`](../scripts/issue-access-link.mjs) as in [Turn the listener on](#turn-the-listener-on). Its stdout line `link written to <path> (listener <origin>)` is the origin to open. Do not print `link.txt`.

Join from one Node process, as in [Speak to the remote listener](#speak-to-the-remote-listener). Have that process write a mode-0600 JSON array of `{name,value}` for the `Set-Cookie` pairs, and print the status and the cookie names only (`fleet_console_session_<remotePort>` and `fleet_console_pairing_<remotePort>`). A `204` is the join. Never pass the cookie value or the lock token on a command line.

```bash
agent-browser --session <id> --headed false --ignore-https-errors open
agent-browser --session <id> cookies set --curl "$E2E_DIR/away-cookies.json" --url "<listener origin>"
agent-browser --session <id> open "<listener origin>/console/objectives"
```

`--ignore-https-errors` is required: the listener certificate is self-signed, and a normal navigation stops on it. `--headed false` keeps the window from taking OS focus. Wait until the page has connected, then read:

```js
({
  origin: location.origin,
  dot: document.querySelector(".conversation-dock-status")?.getAttribute("data-connection") ?? null,
})
```

Away is reproduced when `origin` is the listener origin and `dot` is `"live"`. Then `DELETE /api/v1/access-sessions/:handle` from the owner side (the lock token stays inside the Node process). The handle is `devices[].sessionHandle` on `GET /api/v1/access-links` for the owner origin, the same body as [Turn the listener on](#turn-the-listener-on); it is null when that device is not connected. After the delete, that device's `sessionHandle` is `null` on the same route, and the same Console's loopback `/console/objectives` in another browser session has `dot` `null` and no `.control-curtain-scrim`. While the full guest still holds control, `sessionHandle` is set and the owner's page carries the scrim; that is not a home reading.

Delete the cookie file with the run directory. It holds the session secret.

### Desktop shell

The bundled-screen shell (`fleet-desktop://app`) is the default; legacy Desktop `0.49.x` (`/console/`) remains supported by the same scripts. Use [Desktop's authorization and owned environment](desktop/setup.md#preflight-and-ownership) for a shell claim, not to repeat the browser check. The gate's owned `TMPDIR` and a dedicated worktree isolate local discovery. For discovery-isolation claims, with no prepared neighbor or saved host, confirm `/api/v1/local-consoles` returns `{ consoles: [] }`, capture zero other machines in the shell, and open the new-Commodore dialog without a machine selector. Never select, probe, or stop an unrecorded Console.

Choose the remote owner before launching. Use an independent `serve` remote for registration, switching, or away checks that do not require a Desktop-managed remote Console. If the remote target needs its own managing Desktop (for example, its Fleet Browser engine), use the [two-Desktop setup](#two-desktops-one-managed-remote-target) instead.

#### Desktop with an independent `serve` remote

Desktop owns home; do not `serve` its slot. Start a separate remote-role Console through [isolated setup](setup.md#isolate-the-console), seed onboarding, and [issue](../scripts/issue-access-link.mjs) its `fleet://join?code=…` link (never print `link.txt`).

- **Bundled-screen shell (default):** Do not load the remote origin in the window. Add the issued `fleet://` link through Desktop's own-screen add path (`connections.add` / `AddServerForm` / OS `fleet://` protocol) — main verifies the live TLS certificate fingerprint over a plain socket first and opens the native confirmation dialog with **0 HTTP/SSE/WS requests sent before approval**. After confirming the dialog, main posts `POST /api/v1/join`, persists the connection and encrypted relay cookies in main (`desktop-connections.json` / `desktop-relay-cookies.json`, mode `0600`), and exposes only an opaque `connectionId` to the screen. Wait until the sidebar renders `[data-server-section]` for both home and the remote server with `.side-console-head[data-status="open"]` (label in `.side-console-name b`), then switch via a remote Commodore row (`[data-roster-commodore]` / `.side-bar-theater-activate` when a roster is loaded), Settings → Remote Access **Open** (`.remote-host-open`), or `.screen-status-switch-btn` on a stopped server screen — the sidebar app menu holds only Archive, Help, and Settings — and verify:
  - `location.origin === "fleet-desktop://app"` throughout with **0 document reloads** (`performance.timeOrigin` and a planted `window` marker stay intact, `Page.frameNavigated` and `Target.targetCreated` stay 0).
  - `document.cookie === ""` and zero server origin, port, fingerprint, pair token, or cookie secrets appear in `window.fleetDesktop.bootstrap` or DOM.
  - `.conversation-dock-status` carries `data-connection="live"` when the remote server section is active and is absent when returning to home.
- **Legacy Desktop `0.49.x`:** [Register](#register-the-link-on-a-second-owned-console) the link against the running Desktop home's loopback origin, reload the home renderer, and switch via the remote's Commodore row or **Switch to this console / 이 콘솔로 전환** button (never raw `location` navigation). Verify `location.origin` matches the remote `https://<LAN>:<remotePort>`, `GET /api/v1/desktop/shell` returns `homeOrigin` equal to the home loopback origin, and `.conversation-dock-status` is `data-connection="live"` until returning to home.

Stop Desktop with [its owned stop helper](desktop/setup.md#stopping-the-owned-desktop), never the Console CLI. Stop the remote-role `serve` through `isolated-env.mjs` with its own original `--run-dir`; delete its link file with the owned run directory. Leave every other process and directory untouched.

#### Two Desktops, one managed remote target

Desktop A manages Console A. Desktop B manages its own home Console B and connects to Console A as a remote server. Use two separately owned Desktop slots and the [Desktop preflight and launch authorization](desktop/setup.md#preflight-and-ownership) for both (separate worktrees for local dev launches); do not run `serve` in either slot. Record the build identity for each. If the target build or isolated slots are unavailable, report the managed topology as unverified, not as an independent `serve` pass.

1. On A, verify Console A is A's running managed child (`console.lock` PID) and issue a full `fleet://` link from A's slot on an approved isolated local bind ([issue-access-link.mjs](../scripts/issue-access-link.mjs)); do not expose the link or credentials.
2. On B (bundled-screen shell), add A's `fleet://` link through B's native fingerprint approval flow, switch the active server section to A inside `fleet-desktop://app` (zero reload, `location.origin` stays `fleet-desktop://app`), and recheck that A still manages Console A. (On legacy `0.49.x`, register A's link on B's home loopback, reload B, switch via the shell so `location.origin` matches A's listener and `homeOrigin` stays B's loopback.)
3. From B's screen while A is active, read the relayed `/s/<remoteConnectionId>/api/v1/browser` (or same-origin `GET /api/v1/browser` on legacy `0.49.x`). Require `available === true` **and** `surfaceMode === "remote"` in the same response: the engine is available and B is attached to A's remote Desktop surface. Registration, the away dot, and either field alone do not establish the setup. These are readiness observations, not a pass for the feature being tested.

Stop each Desktop with [the owned Desktop stop helper](desktop/setup.md#stopping-the-owned-desktop), targeting its own slot; neither endpoint uses the `serve` stop path. Reclaim both slots and the link file through [run lifetime and reclamation](setup.md#run-lifetime-and-reclamation).

## Administration stays on loopback

Every Access route is owner-side. From the remote listener, with a valid full session, these must all answer `401`: reading `/api/v1/access-links`, creating one, revoking a link, revoking a session, removing a paired device, rotating the identity. That list carries the fingerprint, other devices' names, and every address this machine has — it is not a guest's to read, and `Origin` alone does not gate it, because a remote browser sends the remote origin.
