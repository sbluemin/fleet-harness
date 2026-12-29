import type * as http from "node:http";
import type { ConsoleTheaterFolderListResponse } from "../../../../core/host/transport/console-contract-types.js";
import { listTheaterFolders, TheaterFolderListError, type createFolderGrantStore } from "./theater-domain.js";

interface TheaterFolderRouteDeps {
  readonly folderGrants: ReturnType<typeof createFolderGrantStore>;
  readonly isTerminalAuthorized: (req: http.IncomingMessage) => boolean;
  readonly readJsonBody: <T>(req: http.IncomingMessage) => Promise<T | null>;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
}

/** 작전 구역으로 삼을 폴더를 고르는 경로. 고른 절대 경로는 한 번 쓰는 허가로 바꿔 돌려준다. */
export function createTheaterFolderRoutes(deps: TheaterFolderRouteDeps) {
  const { folderGrants, isTerminalAuthorized, readJsonBody, writeJson } = deps;

  function rejectUnlessAuthorizedPost(req: http.IncomingMessage, res: http.ServerResponse): boolean {
    if (req.method !== "POST") {
      writeJson(res, 405, { error: "Method not allowed" });
      return true;
    }
    if (!isTerminalAuthorized(req)) {
      writeJson(res, 401, { error: "unauthorized" });
      return true;
    }
    return false;
  }

  async function handleTheaterFoldersList(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (rejectUnlessAuthorizedPost(req, res)) return;
    const body = await readJsonBody<{ readonly path?: unknown }>(req);
    if (!isPlainObject(body) || (body.path !== undefined && body.path !== null && typeof body.path !== "string")) {
      writeJson(res, 400, { error: "invalid_path" });
      return;
    }
    try {
      const payload: ConsoleTheaterFolderListResponse = await listTheaterFolders(body.path === undefined ? null : body.path);
      writeJson(res, 200, payload);
    } catch (error) {
      if (error instanceof TheaterFolderListError) {
        writeJson(res, theaterFolderListStatus(error), { error: error.code });
        return;
      }
      throw error;
    }
  }

  async function handleTheaterFolderGrants(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (rejectUnlessAuthorizedPost(req, res)) return;
    const body = await readJsonBody<{ readonly path?: unknown }>(req);
    if (!isPlainObject(body) || typeof body.path !== "string") {
      writeJson(res, 400, { error: "invalid_folder" });
      return;
    }
    try {
      writeJson(res, 200, { folderGrantId: folderGrants.issue(body.path) });
    } catch {
      writeJson(res, 400, { error: "invalid_folder" });
    }
  }

  return { handleTheaterFoldersList, handleTheaterFolderGrants };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function theaterFolderListStatus(error: TheaterFolderListError): number {
  if (error.code === "forbidden") return 403;
  if (error.code === "not_found") return 404;
  return 400;
}
