import fs from "node:fs";
import path from "node:path";
import {
  DESKTOP_OWNER_ID_ENV, DESKTOP_OWNER_KIND_ENV, DESKTOP_PROTOCOL_VERSION_ENV, DESKTOP_RESOURCE_ROOT_ENV,
  DESKTOP_RESOURCE_ROOT_MARKER, hasDesktopGithubReleaseConsoleSource, type DesktopProtocolEnvironment,
} from "@fleet-console/protocol/desktop";
import { UPDATE_MANAGER_ENV, type UpdateManagerRole } from "@fleet-console/protocol/features/updates/shared/manager";

export interface UpdateInstallation {
  protected: boolean;
  verified: boolean;
  role: UpdateManagerRole | null;
  homeSource: boolean;
}

// A layout or marker may deny a global install, never confer management authority.
function protectedRoot(root: string): boolean {
  if (/(?:^|[\\/])console[\\/]latest(?:[\\/]|$)/i.test(root)) return true;
  try {
    fs.lstatSync(path.join(root, DESKTOP_RESOURCE_ROOT_MARKER));
    return true; // even a damaged marker or a dangling symlink
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

export function classifyUpdateInstallation(packageRoot: string | undefined, desktop: DesktopProtocolEnvironment | null = null, env = process.env): UpdateInstallation {
  const unknown: UpdateInstallation = { protected: true, verified: false, role: null, homeSource: false };
  if (!packageRoot || !path.isAbsolute(packageRoot)) return unknown;
  const hint = env[UPDATE_MANAGER_ENV];
  try {
    const root = fs.realpathSync(packageRoot);
    if (desktop) {
      if (root !== desktop.resourceRoot || hint !== undefined && hint !== "home-v1" && hint !== "wsl-v1" && hint !== "ssh-v1") return unknown;
      return { protected: true, verified: true, role: hint === "home-v1" ? "home" : hint === "wsl-v1" ? "wsl" : hint === "ssh-v1" ? "ssh" : null,
        homeSource: hasDesktopGithubReleaseConsoleSource(env) };
    }
    if ([DESKTOP_RESOURCE_ROOT_ENV, DESKTOP_OWNER_ID_ENV, DESKTOP_OWNER_KIND_ENV, DESKTOP_PROTOCOL_VERSION_ENV, UPDATE_MANAGER_ENV]
      .some((key) => env[key] !== undefined) || protectedRoot(packageRoot) || protectedRoot(root) || !fs.statSync(root).isDirectory()) return unknown;
    return { protected: false, verified: true, role: null, homeSource: false };
  } catch {
    return unknown;
  }
}
