import { API_CONTRACT_PATH, judgeApiContract, type ApiContractInfo } from "@fleet-console/protocol/api/contract";
import { CONSOLE_UPDATE_CAPABILITY, isUpdateId, isUpdateVersion } from "@fleet-console/protocol/features/updates/shared/contract";
import { parseApiContractInfo, REQUIRED_API_MINOR } from "../../../../connection/create-connection.js";
import { getActiveServer } from "../runtime/server-bucket.js";
import { getScreenSlots } from "../runtime/screen-runtime.js";
import type { ServerStore } from "../runtime/server-store.js";

export const SERVED_VERSION_RETAIN_KEY = "core:served-version";

/** 손상·미확인은 구 계약이 아니다. */
export function updateContract(info: ApiContractInfo | null): "current" | "legacy" | null {
  if (!info || judgeApiContract(info, REQUIRED_API_MINOR) !== "compatible" || !isUpdateId(info.server.id)
    || !isUpdateVersion(info.server.version)) return null;
  return info.capabilities.includes(CONSOLE_UPDATE_CAPABILITY) ? "current" : "legacy";
}

export async function readCurrentContract(server: ServerStore, signal?: AbortSignal) {
  const response = await server.request(API_CONTRACT_PATH, { cache: "no-store", signal });
  return response.status === 200 ? parseApiContractInfo(await response.json()) : null;
}

function documentVersion(server: ServerStore) {
  return server.retain(SERVED_VERSION_RETAIN_KEY, () => ({
    source: server.connection.contract.get()?.server ?? null,
    watching: false, reloading: false, checking: false, latest: "",
  }), () => undefined);
}

export function deferConsoleReload(server: ServerStore, watching: boolean): void {
  documentVersion(server).watching = watching;
}

/** 이 문서를 제공한 연결만 다시 받는다. 설치 도중에는 작업 검증과 확인 기록을 먼저 끝낸다. */
export function observeConsoleVersion(version: string, reload = () => location.reload(), server: ServerStore,
  verified = server.connection.contract.get()): boolean {
  const slots = getScreenSlots();
  if (!version || slots?.shell.screenSource !== "served" || slots.connections.home !== server.connection
    || server !== getActiveServer() || !server.isOpen()) return false;
  const doc = documentVersion(server);
  doc.source ??= server.connection.contract.get()?.server ?? null;
  doc.latest = version;
  if (!doc.source || !verified || !updateContract(verified) || doc.watching || doc.reloading
    || doc.source.version === version || doc.source.id !== verified.server.id
    || server.connection.contract.get()?.server.id !== doc.source.id) return false;
  if (verified.server.version !== version) {
    // 외부 업데이트: 슬롯이 아직 옛 세대면 한 번만 실제 대상을 확인한다.
    if (!doc.checking) {
      doc.checking = true;
      void readCurrentContract(server).then((fresh) => {
        if (fresh?.server.version === doc.latest) observeConsoleVersion(doc.latest, reload, server, fresh);
      }).catch(() => undefined).finally(() => { doc.checking = false; });
    }
    return false;
  }
  doc.reloading = true;
  reload();
  return true;
}
