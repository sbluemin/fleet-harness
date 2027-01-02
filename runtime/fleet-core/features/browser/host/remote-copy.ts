import type { HomeUseReport } from "@fleet-console/protocol/desktop/home-use";

/**
 * What an agent is told when its Console runs on an SSH or WSL machine while the browsers run on the home computer. A
 * Console on the home computer never gets any of this: its instructions and answers stay as they are.
 *
 * The suffix is sent once, when a session opens, so it holds only what stays true. The switches and the tunnel can
 * change during a session, and the answers to calls speak about those.
 */
export type RemoteBrowserServer = "fleet-browser" | "fleet-chrome";
type Localized = Readonly<Record<"en" | "ko", string>>;
export interface RemoteNote { readonly agentInstruction: string; readonly message?: Localized; }
/** This Console as the home computer knows it, with the name this machine gives itself. */
export interface RemoteMachine {
  readonly use: HomeUseReport;
  /** The host name this machine gives itself. */
  readonly name: string | null;
  /** False until its Desktop has said what it may use. Nothing is known then but where this Console runs. */
  readonly reported: boolean;
}

const quoted = (name: string | null): string => name?.trim() ? ` ${JSON.stringify(name.trim())}` : "";

export function remoteBrowserCopy(server: RemoteBrowserServer, { use, name, reported }: RemoteMachine): { readonly suffix: string; readonly disabled: Required<RemoteNote>; readonly disconnected: Required<RemoteNote> } {
  const ssh = use.via === "ssh";
  // The person looks for the name Manage machines shows. The agent sees the host name in its shell.
  const shown = use.machine ?? name;
  const machine = `${ssh ? "the remote SSH machine" : "the WSL instance"}${quoted(shown)}`;
  const hostName = name && name !== shown ? ` (host name${quoted(name)})` : "";
  const home = `the home machine${quoted(use.home)}`;
  const machineKo = shown?.trim() ? `원격 머신${quoted(shown)}` : "이 원격 머신";
  const homeKo = `홈 머신${quoted(use.home)}`;
  const chrome = server === "fleet-chrome";
  const product = chrome ? "Fleet Chrome" : "Fleet Browser";
  const productKo = chrome ? "플릿 크롬" : "플릿 브라우저";
  return {
    suffix: [
      `You, your shell and your files are on ${machine}${hostName}. ${chrome ? "Google Chrome" : "Fleet Browser"} runs on ${home} and uses its network and localhost.`,
      chrome
        ? "You use the home user's regular Chrome profile and logins."
        : "Treat logins, cookies and history as shared with the home user. Verify sign-in on the page. tabs_context lists only your remote Core's tabs.",
      chrome
        ? 'For act(action:"upload"), target a file input. Pass absolute remote paths in files.'
        : 'For act(action:"upload"), pass absolute remote paths in files.',
      ssh
        ? "Before opening a remote dev server, check tabs_context for current SSH tunnel instructions."
        : "Windows may forward localhost to WSL. Verify the service before acting. If unsure, ask for a URL reachable from Windows.",
    ].join("\n"),
    disabled: {
      agentInstruction: `${server} is off for this machine. Only the user can enable it. Relay the message to the user. Do not retry or switch browsers.`,
      message: {
        en: `${product} is off for ${machine}. You can turn it on with the ${chrome ? "Chrome" : "Fleet Browser"} button in that machine's row in Manage machines.`,
        ko: `${machineKo}의 ${productKo} 사용이 꺼져 있습니다. ‘머신 관리’의 이 머신 줄에서 ${chrome ? "크롬" : "플릿 브라우저"} 단추로 켤 수 있습니다.`,
      },
    },
    disconnected: !reported ? {
      agentInstruction: "Home browser settings are unavailable. Relay the message to the user. Wait for Fleet Desktop to reconnect. Do not open localhost.",
      message: {
        en: `Fleet Desktop on ${home} has not told ${machine} yet whether it may use ${product}. Open Fleet Desktop there and check the connection.`,
        ko: `${homeKo}의 Fleet Desktop이 아직 연결되지 않아 ${machineKo}의 ${productKo} 설정을 확인하지 못했습니다. ${homeKo}에서 Fleet Desktop을 열고 연결을 확인해 주세요.`,
      },
    } : {
      agentInstruction: `${server} is enabled. Fleet Desktop on the home machine is unreachable. Relay the message to the user. Do not suggest a settings change. Wait for reconnection.`,
      message: {
        en: `${product} is enabled for ${machine}, but Fleet Desktop on ${home} is unreachable. Open Fleet Desktop there and check the connection.`,
        ko: `${machineKo}의 ${productKo} 사용은 켜져 있지만 Fleet Desktop과의 연결이 끊겼습니다. ${homeKo}에서 Fleet Desktop을 열고 연결을 확인해 주세요.`,
      },
    },
  };
}

/** Where localhost leads on an SSH machine. A WSL machine has no tunnel and gets none of these. */
export const SSH_DEV_SERVER = {
  off: { agentInstruction: "SSH tunnel off. localhost and 127.0.0.1 reach home. For remote dev servers, use the URL the user made reachable from home. Ask if missing. Do not set up a tunnel." },
  on: { agentInstruction: "SSH tunnel on. Use navigate or tabs_create with an HTTP or HTTPS URL for localhost:PORT or 127.0.0.1:PORT. Only ports you open are forwarded. Desktop may assign a different home port. Check the returned URL. Open each extra API port once." },
  homeLocal: { agentInstruction: "SSH tunnel off. This URL targets the home machine. Verify the service before acting. For the remote server, ask for its URL if needed." },
  forwarded: { agentInstruction: "SSH tunnel active. This home port forwards to the same remote port. Open any additional API port once." },
  remapped: (remotePort: number, actualUrl: string): Required<RemoteNote> => ({
    agentInstruction: `Desktop mapped remote port ${remotePort} to ${actualUrl}. Verify the tab's current URL and load result. Request the original remote port for new tunnels. Login redirects and API URLs may still use the original port.`,
    message: {
      en: `The tunnel URL for remote port ${remotePort} is ${actualUrl}.`,
      ko: `원격 머신의 ${remotePort}번 포트에 연결하는 터널 주소는 ${actualUrl}입니다.`,
    },
  }),
  failed: (remotePort: number): Required<RemoteNote> => ({
    agentInstruction: `SSH tunnel setup failed for remote port ${remotePort}. This navigation was blocked. Relay the message to the user. Do not retry automatically, fall back to home localhost or switch browsers.`,
    message: {
      en: `The SSH tunnel to remote port ${remotePort} failed. The browser did not open the home machine's localhost. Check the SSH connection or provide a URL reachable from home.`,
      ko: `원격 머신의 ${remotePort}번 포트로 SSH 터널을 열지 못했습니다. 홈 머신의 localhost는 열지 않았습니다. SSH 연결을 확인하거나 홈에서 접속할 수 있는 주소를 알려 주세요.`,
    },
  }),
} as const;
