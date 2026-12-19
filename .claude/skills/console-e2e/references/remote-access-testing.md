# Remote access: test both ends

## Register two test Consoles

On macOS, [prepare-owned-pair](../scripts/prepare-owned-pair.mjs) starts fake-backed Consoles and registers the remote on the home server. Build as in [setup](setup.md#isolate-the-console), but pass **new, not yet created** absolute `<repo>/.fleet/e2e-…` paths. Add a second `--remote` for a three-host case.

```bash
node "$S/prepare-owned-pair.mjs" prepare --worktree "$W" --home "$H" --remote "$R"
```

Repeat with `stop` instead of `prepare` to stop and remove this pair. For existing isolated servers use `BIND=<LAN-IP> node "$S/issue-access-link.mjs" "$R" full` then `node "$S/add-remote-host.mjs" "$R" "$H"`. The arguments are run directories, **not** a pasted URL. `link.txt` contains a one-use credential; read it in the client, never print it. A 2xx registration doesn't mean a connected guest.

## Why a listener looks enabled but fails

- Settings accepted the change but bind failed. On the test owner read `GET /api/v1/access-links`: `listener.listening`, `lastError` and `origin` describe the actual HTTPS listener. `400 invalid_remote_access` often means an empty address or retired `bindHost` field. Merge the current `remoteAccess` with `listenAddress`, `enabled: true`, `publicEndpointEnabled: false`, `acknowledgment: null`; use the loopback Origin.
- The remote port is not the local Console port (an omitted HTTPS port means 443). Use the issued endpoint, matching `Host` as a browser sends it. A capitalized hostname worked in curl but the lowercased browser header got 403. The test certificate is self-signed: compare the presented certificate with the issued fingerprint, not just Settings. Keep trust changes local to the test client.
- Full control raises a curtain on the owner and swallows clicks behind it. Use **Keep watching** and [check the hit target](verification.md#pointer-target-preflight) again after reload. Access administration belongs on loopback; a full remote session should still get 401 on those routes.

## Pairing versus session

`POST /api/v1/join` with `{token, device}` returns 204 and two cookies, `fleet_console_session_<port>` and `fleet_console_pairing_<port>`. Keep both in a private test jar. Ordinary requests with pairing alone return 401. Use the owner's `devices[].sessionHandle` to `DELETE /api/v1/access-sessions/:handle`: the connection ends, but **the device row stays**, now with only Remove. Pairing alone plus `POST /api/v1/join` with `{}` resumes with 204. After `DELETE /api/v1/paired-devices/:id` that resume returns 401 and clears the cookie. Check `remote/paired-devices.json` for the record, not cookie secrets.

A toggle missed a restart bug. Restart the remote Console on a different loopback port; the saved listener origin in `remote/listener.json` should survive. Retrying the **old** origin with the pairing cookie gave `ECONNREFUSED` when the listener moved, or `401` when the cookie name followed the wrong port. [Rotating identity](../scripts/rotate-remote-identity.mjs) on a disposable remote intentionally unpairs every device. Compare the new certificate on the wire and reload listener status.

## Separate guest profile

Use [Fleet Browser](fleet-browser.md) for ordinary web checks. Joining the remote listener requires a separate test profile to isolate guest cookies. Use the [agent-browser session and cleanup](agent-browser.md#open-with-instrumentation). For the self-signed test endpoint only, start `agent-browser --session "$A" --idle-timeout 5m --headed false --ignore-https-errors open about:blank`, load the private test jar with `cookies set --curl "$R/away-cookies.json" --url "$ORIGIN"`, then open the listener’s `/console/objectives` in that session. Compare `location.origin` and `.sidebar-emblem-status[data-connection="live"]`. The dot represents being away; a home owner under the control curtain is not away. End the guest session and check the handle returns to null. [Close the driver immediately](agent-browser.md#cleanup).

## Desktop shell

The [bundled Desktop](desktop.md) stays at `fleet-desktop://app` while switching. Add the issued link through the native server UI, compare the fingerprint and switch via the server section. Check the active remote store, live dot and its disappearance on returning home. Cookies and tokens stay out of renderer bootstrap and DOM. Legacy 0.49.x switches origin via its remote Commodore row; synthesizing a picker URL didn't exercise switching.

Local discovery scans `<checkout>/.fleet/console`, not arbitrary run directories. For that test use `--canonical-console-dir` on a dedicated secondary checkout with the same wrapper on start and stop. For remote Fleet Browser availability use **two** Desktops: on B connected to A check `/s/<remoteConnectionId>/api/v1/browser` for both `available: true` and `surfaceMode: "remote"`. A standalone `serve` doesn't supply A's Browser engine. [Quit each test Desktop](desktop/setup.md#shutdown) through its own launcher.
