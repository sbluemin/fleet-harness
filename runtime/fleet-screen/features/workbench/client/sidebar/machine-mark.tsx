import { IDENTITY_TONES } from "@fleet-console/protocol/features/commodore/shared/identity-tones";
import type { useT } from "../../../../core/client/src/i18n/index.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";

/** 머신 칩의 색 — 같은 보는 컴퓨터에서는 같은 머신이 늘 같은 톤으로 선다. 테마를 아는 기존 토큰만 쓴다. */
export function unifiedMachineTone(consoleId: string): string {
  let hash = 0;
  for (let index = 0; index < consoleId.length; index += 1) hash = (hash * 31 + consoleId.charCodeAt(index)) | 0;
  return IDENTITY_TONES[Math.abs(hash) % IDENTITY_TONES.length]!;
}

/** 다른 머신에 산다는 표시. 사이드바와 플로우가 같은 그림을 쓴다. */
export function MachineGlyph({ className }: { readonly className?: string }) {
  return <svg className={className} viewBox="0 0 12 12" aria-hidden="true">
    <rect x="1.2" y="1.8" width="9.6" height="6.4" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
    <path d="M4 10.4h4M6 8.2v2.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>;
}

/** 이 앱이 관리하는 콘솔에 닿는 길. 이 컴퓨터와 링크로 연결한 콘솔에는 표지가 없다. */
export function machineTag(store: ServerStore, t: ReturnType<typeof useT>): string | null {
  const path = store.connection.accessPath;
  return path === "wsl" ? t("chrome.consoles.wslTag") : path === "ssh" ? t("chrome.consoles.sshTag") : null;
}
