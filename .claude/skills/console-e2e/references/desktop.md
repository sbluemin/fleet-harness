# Electron Desktop

A passing browser check missed the native view above the renderer. Choose the observation that can see the symptom:

- [Launch and shutdown](desktop/setup.md) on the target OS. The driver's OS doesn't identify Electron's. For Windows clients see [platform notes](platform-automation.md).
- [CDP](desktop/shell-cdp.md) shows the Console document, URL, DOM, bridge and renderer pixels. For SPA behavior use the [same scenarios](verification.md) in that renderer.
- [Native and packaged behavior](desktop/native-and-package.md): inspector snapshots show view order and bounds; a composited window capture shows pixels across views. Menus, dialogs, tray, focus, second-instance and close/show behavior need the actual shell. [OS mouse](desktop/os-mouse.md) addresses a physical cursor path, not ordinary page input.

For a remote Mac, prepare with `node runtime/fleet-desktop/scripts/prepare-remote-mac-package.mjs` in the build checkout. Set `FLEET_E2E_SSH_TARGET` to that Mac and run [launch-remote-desktop](../scripts/launch-remote-desktop.mjs) with `"$W" --package <zip> --package-sha256 <sha256> --package-revision <rev> --run-id <unique> --local-port <n> --remote-port <n>`. `--dry-run` checks local inputs. Keep the tunnel process alive after `READY`; attach to its loopback port. A dropped tunnel is not an app result. Terminating the launcher cleans up that remote run. A missing selector doesn't mean “launch locally”.
