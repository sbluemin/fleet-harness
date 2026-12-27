/**
 * Desktop 자기 화면 문서(`fleet-desktop://app`) 전용 샌드박스 preload 진입점.
 *
 * `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false` 환경에서
 * Electron의 `contextBridge`, `ipcRenderer`, `webFrame`의 줌 값만 사용해 `window.fleetDesktop`을 노출한다.
 * 페이지 뷰와 서버가 내려 주는 문서에는 이 preload를 붙이지 않는다.
 */

import { contextBridge, ipcRenderer, webFrame } from "electron";

import { createScreenPreloadApi } from "./api.js";

const api = createScreenPreloadApi(ipcRenderer, () => webFrame.getZoomFactor());
contextBridge.exposeInMainWorld("fleetDesktop", api);
