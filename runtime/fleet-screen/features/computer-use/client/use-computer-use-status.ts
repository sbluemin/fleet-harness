import { useEffect, useState } from "react";
import type { ComputerUseSettingsStatus } from "@fleet-console/protocol/features/computer-use/shared/status";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";

export type ComputerUseReadStatus = ComputerUseSettingsStatus | "pending" | "remote" | "failed";

export function useComputerUseStatus(activeServer: ServerStore | null, pollMs: number) {
  const [result, setResult] = useState<{ server: ServerStore; status: ComputerUseReadStatus } | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  useEffect(() => {
    setResult(null);
    if (!activeServer) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const response = await activeServer.request("/api/v1/computer-use", { signal: controller.signal });
        const next: ComputerUseReadStatus = response.ok
          ? await response.json() as ComputerUseSettingsStatus
          : response.status === 404 ? "remote" : "failed";
        if (!controller.signal.aborted) setResult({ server: activeServer, status: next ?? "failed" });
      } catch { if (!controller.signal.aborted) setResult({ server: activeServer, status: "failed" }); }
      finally { if (!controller.signal.aborted) timer = setTimeout(() => void refresh(), pollMs); }
    };
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [activeServer, pollMs, refreshKey]);
  const status: ComputerUseReadStatus = result?.server === activeServer ? result.status : "pending";
  return { status, retry: () => setRefreshKey((key) => key + 1) };
}

export function computerUseNotice(status: ComputerUseReadStatus) {
  if (status === "pending") return "checking";
  if (status === "remote") return "remote";
  if (status === "failed") return "connectionFailed";
  // 헬퍼는 이 Console을 관리하는 Desktop이 띄운다. 비관리·끊김·옛 Desktop을 먼저 가른다.
  if (status.host === "unmanaged") return "unmanaged";
  if (!status.supported) return "unsupported";
  if (status.host === "manager_disconnected") return "managerDisconnected";
  if (status.host === "desktop_outdated" || !status.helperAvailable) return "missing";
  // Windows에는 TCC가 없어 권한 안내 행이 서지 않는다.
  if (status.os === "win32") return status.selfCheckFailed ? "selfCheckFailed" : null;
  const missing = status.missingPermissions ?? [];
  if (missing.includes("accessibility")) return missing.includes("screenRecording") ? "permissionsBoth" : "permissionAccessibility";
  if (missing.includes("screenRecording")) return "permissionScreenRecording";
  return status.selfCheckFailed ? "selfCheckFailed" : null;
}
