import crypto from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { sanitizeAgentOptionsData } from "@fleet-console/infra";
import { migrateFontSettings, readFontSettings } from "@fleet-console/protocol/features/settings/shared/fonts";
import { isConsoleMotionLevel, migrateLegacyMotionLevel } from "@fleet-console/protocol/features/settings/shared/motion";
import { SEEN_GUIDE_KEYS } from "@fleet-console/protocol/features/settings/shared/seen-guides";

import {
  canonicalizeRemoteBindHost, isBindablePort, isValidRemoteBindHost, randomAutoPort, sanitizeConsoleSettingsData,
  type ConsoleRemoteAccessSettings, type RemotePortSetting,
} from "./settings-domain.js";

type Fields = Record<string, unknown>;
const object = (value: unknown): Fields | undefined => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Fields : undefined;

export interface ConsoleSettingsUpgrade {
  /** 새 모양의 설정. 저장할 것이 없으면 받은 값 그대로다. */
  readonly settings: Fields | undefined;
  readonly adoptedFleetAgent: boolean;
}

/** 옛 설정에 섞여 있던 화면 배치. */
export function layoutInConsoleSettings(raw: Fields | undefined): { readonly sidebar?: Fields; readonly fleetSidebar?: unknown } {
  if (raw?.version !== 1) return {};
  const sidebar = { ...(Array.isArray(raw.commodoreOrder) ? { order: raw.commodoreOrder } : {}), ...object(raw.commodoreSidebar) };
  return { ...(Object.keys(sidebar).length > 0 ? { sidebar } : {}), ...(raw.unifiedSidebar !== undefined ? { fleetSidebar: raw.unifiedSidebar } : {}) };
}

/** 옛 `settings.json`을 지금 모양으로 바꾼다. `core/host/bootstrap/data-upgrade.ts`만 부르고, 그 파일과 함께 지운다. */
export function upgradeConsoleSettings(raw: Fields | undefined, sources: {
  readonly remoteListener: Fields | undefined;
  /** 실행 옵션이 Fleet 루트에 살던 시절의 `settings.json`. */
  readonly fleetAgentOptions: Fields | undefined;
}): ConsoleSettingsUpgrade {
  // 모르는 판은 더 새로운 Console의 것이다. 고치지 않는다.
  if (raw && raw.version !== 1) return { settings: raw, adoptedFleetAgent: false };
  const fleetAgent = sanitizeAgentOptionsData(sources.fleetAgentOptions).data;
  const adoptedFleetAgent = raw?.agent === undefined && Object.keys(fleetAgent).length > 0;
  if (!raw && !adoptedFleetAgent) return { settings: undefined, adoptedFleetAgent };

  const { plugins, ...rest } = raw ?? {};
  const { reduceMotion, calmAvatars, lightMotion, lowerUnfocusedFrameRate, uiFont, ...general } = object(rest.general) ?? {};
  const hasLegacyMotion = lightMotion !== undefined || lowerUnfocusedFrameRate !== undefined || reduceMotion !== undefined || calmAvatars !== undefined;
  const experiments = object(general.experiments);
  const upgraded = sanitizeConsoleSettingsData({
    ...rest,
    version: 1,
    ...(adoptedFleetAgent ? { agent: fleetAgent } : {}),
    ...(rest.quota === undefined && object(object(plugins)?.quota) ? { quota: object(plugins)!.quota } : {}),
    ...(experiments?.admiral === false ? { admiralPausePending: true } : {}),
    general: {
      ...general,
      ...(!isConsoleMotionLevel(general.motion) && hasLegacyMotion
        ? { motion: migrateLegacyMotionLevel({ lightMotion, lowerUnfocusedFrameRate, reduceMotion, calmAvatars }) }
        : {}),
      ...(uiFont !== undefined && !readFontSettings(general.fonts) ? { fonts: migrateFontSettings(uiFont) } : {}),
      ...upgradeRemoteAccess(object(general.remoteAccess), sources.remoteListener),
    },
  });
  const seen = upgraded.general?.seenFeatureTours;
  // 옛 모양을 바꾸는 김에 한 번만 거른다. 기동마다 거르면 퇴역한 안내를 아직 가진 옛 앱에서 같은 안내가 계속 다시 뜬다.
  const settings = (seen && !isDeepStrictEqual(upgraded, raw)
    ? { ...upgraded, general: { ...upgraded.general, seenFeatureTours: seen.filter((key) => (SEEN_GUIDE_KEYS as readonly string[]).includes(key)) } } : upgraded) as unknown as Fields;
  return { settings, adoptedFleetAgent };
}

/** 바인드 주소 하나만 두던 원격 접속 설정. 듣던 포트는 리스너의 기록에 있다. */
function upgradeRemoteAccess(previous: Fields | undefined, listener: Fields | undefined): { remoteAccess?: ConsoleRemoteAccessSettings } {
  if (!previous || !isValidRemoteBindHost(previous.bindHost)) return {};
  const host = canonicalizeRemoteBindHost(previous.bindHost);
  const port = listener?.version === 1 && isBindablePort(listener.port) ? listener.port : null;
  const setting = (): RemotePortSetting => port === null ? { mode: "auto", value: randomAutoPort(crypto.randomInt) } : { mode: "custom", value: port };
  return { remoteAccess: { enabled: previous.enabled === true, publicEndpointEnabled: false, listenAddress: host, advertisedHost: host, listenPort: setting(), advertisedPort: setting(), acknowledgment: null } };
}
