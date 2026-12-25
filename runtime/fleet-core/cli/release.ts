import { createRequire } from "node:module";

import { isExperimentConsoleVersion, releaseAssetsOf } from "@fleet-console/protocol/release";

export type FleetCliChannel = "stable" | "local";

export interface FleetCliRelease {
  readonly channel: FleetCliChannel;
  readonly latestVersion?: string;
  readonly version: string;
  /** The published package this `fleet` came from. Absent on a workspace build, which reads as the Console package. */
  readonly packageName?: string;
}

export function readFleetCliRelease(): FleetCliRelease {
  const requireFromHere = createRequire(import.meta.url);
  const pkg = requireFromHere("../package.json") as { name?: string; private?: boolean; version?: string };
  const version = pkg.version ?? "";
  // 미게시 워크스페이스 빌드는 package.json의 private:true로 식별해 local 채널로 분류한다.
  // 게시된 빌드는 모두 단일 stable 채널로 통일하며, 별도 prerelease 채널은 운영하지 않는다.
  if (pkg.private === true) {
    return { channel: "local", version };
  }
  return { channel: "stable", version, packageName: releaseAssetsOf(pkg.name).package };
}

/** The label beside the version. An experiment prerelease is published, but it is not a stable release. */
export function formatFleetCliReleaseLabel(release: FleetCliRelease): string {
  return release.channel === "stable" && isExperimentConsoleVersion(release.version) ? "experiment" : release.channel;
}
