import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { inspectChatFile, resolveChatRoot, suggestChatFiles, validateChatFileReference } from "../features/workspace/host/chat-file.js";
import { createWorkspaceRoutes } from "../features/workspace/host/routes.js";
import { MAX_CHAT_FILE_SUGGEST_RESULTS } from "@fleet-console/protocol/features/workspace/shared/chat-file";
import { resolveTheaterRoot } from "../features/workspace/host/theaters/theater-domain.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("Theater root resolver", () => {
  it("returns the canonical real directory", async () => {
    const root = makeRoot();
    const alias = `${root}-alias`;
    fs.symlinkSync(root, alias);
    tempDirs.push(alias);
    await expect(resolveTheaterRoot(alias)).resolves.toEqual({ realRoot: fs.realpathSync(root) });
  });

  it("fails closed for missing and non-directory roots", async () => {
    const root = makeRoot();
    await expect(resolveTheaterRoot(path.join(root, "missing"))).rejects.toMatchObject({ code: "not_found" });
    const file = path.join(root, "file");
    fs.writeFileSync(file, "x");
    await expect(resolveTheaterRoot(file)).rejects.toMatchObject({ code: "invalid_path" });
  });
});

function makeRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-theater-root-"));
  tempDirs.push(root);
  return root;
}

it("previews only bounded regular files inside the real Theater, without sending document paths remotely", () => {
  const root = fs.realpathSync.native(makeRoot());
  const outside = fs.realpathSync.native(makeRoot());
  fs.writeFileSync(path.join(outside, "private.txt"), "outside");
  fs.symlinkSync(outside, path.join(root, "escape"), "junction");
  const paths = {
    listCommodoreTheaters: () => [{ id: "a" }, { id: "b" }],
    resolveCommodoreTheaterPath: (_owner: string, id: string) => id === "a" ? root : outside,
  } as unknown as Parameters<typeof resolveChatRoot>[0];
  expect(resolveChatRoot(paths, { commodoreId: "owner", theaterId: "a" }, "doc.pdf")).toBeNull();
  expect(resolveChatRoot(paths, { commodoreId: "owner" }, path.join(root, "doc.pdf"))).toBe(root);
  const inspect = (name: string) => inspectChatFile(root, name, false);
  for (const file of [path.relative(root, path.join(outside, "private.txt")), "escape/private.txt", path.join(outside, "private.txt")]) {
    expect(inspect(file)).toEqual({ kind: "error", reason: "outside_theater" });
  }
  expect(inspect(".")).toMatchObject({ reason: "unsupported" });
  expect(inspect("missing.txt")).toMatchObject({ reason: "not_found" });
  fs.writeFileSync(path.join(root, "doc.pdf"), "%PDF");
  expect(inspect("doc.pdf")).toEqual({ kind: "document" });
  expect(inspectChatFile(root, "doc.pdf", true)).toEqual({ kind: "document", canonicalPath: path.join(root, "doc.pdf") });
  fs.writeFileSync(path.join(root, "drawing.svg"), "<svg/>");
  expect(inspect("drawing.svg")).toEqual({ kind: "text", text: "<svg/>" });
  fs.writeFileSync(path.join(root, "image.png"), "image");
  expect(inspect("image.png")).toMatchObject({ kind: "image", mime: "image/png" });
  fs.writeFileSync(path.join(root, "script.sh"), Buffer.from([0, 1]));
  expect(inspect("script.sh")).toMatchObject({ reason: "unsupported" });
  fs.truncateSync(path.join(root, "script.sh"), 1024 * 1024 + 1);
  expect(inspect("script.sh")).toMatchObject({ reason: "too_large" });
});

it("resolves Commander project links from the owned Theater, not the Objective metadata directory", () => {
  const home = fs.realpathSync.native(makeRoot());
  const cwd = path.join(home, "commodore", "owner", "objectives");
  const project = path.join(home, "Alpha");
  const extra = path.join(home, "Granted");
  const unrelated = path.join(home, "Beta");
  for (const dir of [cwd, project, extra, unrelated]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(project, "view.tsx"), "project");
  fs.writeFileSync(path.join(cwd, "view.tsx"), "metadata");
  const paths = {
    resolveObjectiveOwner: (id: string) => id === "obj" ? "owner" : null,
    resolveObjectivePath: () => cwd,
    resolveObjectiveTheaterId: () => "alpha",
    resolveCommodoreTheaterPath: (owner: string, id: string) => owner === "owner" && id === "alpha" ? project : null,
    resolveObjectiveAdditionalDirectories: () => [extra],
  } as unknown as Parameters<typeof resolveChatRoot>[0];
  const source = { objectiveId: "obj" };
  const resolve = (file: string) => resolveChatRoot(paths, source, file);
  for (const file of ["view.tsx", path.join(project, "view.tsx")]) {
    expect(inspectChatFile(resolve(file)!, file, false)).toEqual({ kind: "text", text: "project" });
  }
  expect(resolve(path.join(cwd, "view.tsx"))).toBe(cwd);
  expect(resolve(path.join(extra, "view.tsx"))).toBe(extra);
  expect(resolve(path.join(unrelated, "view.tsx"))).toBeNull();
  expect(resolve(path.join(home, "private.txt"))).toBeNull();
  expect(resolveChatRoot(paths, { ...source, commodoreId: "other" }, "view.tsx")).toBeNull();
  expect(resolveChatRoot(paths, { ...source, theaterId: "beta" }, "view.tsx")).toBeNull();
  expect(resolveChatRoot({ ...paths, resolveObjectiveTheaterId: () => null }, source, "view.tsx")).toBe(cwd);
});

it("suggests bounded Theater-relative files without following symlinks or leaking ambiguous/outside roots", async () => {
  const root = fs.realpathSync.native(makeRoot());
  const second = fs.realpathSync.native(makeRoot());
  const outside = fs.realpathSync.native(makeRoot());
  fs.writeFileSync(path.join(outside, "secret.txt"), "top-secret");
  fs.mkdirSync(path.join(root, "src", "nested"), { recursive: true });
  fs.mkdirSync(path.join(root, ".git"), { recursive: true });
  fs.mkdirSync(path.join(root, "node_modules", "pkg"), { recursive: true });
  fs.mkdirSync(path.join(root, "dist"), { recursive: true });
  fs.writeFileSync(path.join(root, ".git", "HEAD"), "ref: refs/heads/main");
  fs.writeFileSync(path.join(root, "node_modules", "pkg", "index.js"), "x");
  fs.writeFileSync(path.join(root, "dist", "bundle.js"), "x");
  fs.writeFileSync(path.join(root, "README.md"), "# readme");
  fs.writeFileSync(path.join(root, "src", "App.tsx"), "app");
  fs.writeFileSync(path.join(root, "src", "nested", "app-helper.ts"), "helper");
  fs.symlinkSync(outside, path.join(root, "escape-dir"), "junction");
  fs.symlinkSync(path.join(outside, "secret.txt"), path.join(root, "escape-file.txt"));

  const multiPaths = {
    listCommodoreTheaters: (id: string) => id === "multi" ? [{ id: "a", label: "A" }, { id: "b", label: "B" }] : id === "single" ? [{ id: "a", label: "A" }] : [],
    resolveCommodoreTheaterPath: (_owner: string, id: string) => id === "a" ? root : id === "b" ? second : null,
    resolveObjectiveOwner: (id: string) => id === "obj" ? "multi" : null,
    resolveObjectiveTheaterId: (id: string) => id === "obj" ? "a" : null,
    resolveObjectivePath: () => root,
  } as unknown as Parameters<typeof suggestChatFiles>[0];

  // 경계가 모호(다중 작전 구역 미지정)하거나 없는 화면(태스크포스 등)은 available: false.
  expect(suggestChatFiles(multiPaths, {})).toEqual({ available: false, files: [] });
  expect(suggestChatFiles(multiPaths, { commodoreId: "multi" })).toEqual({ available: false, files: [] });
  expect(suggestChatFiles(multiPaths, { commodoreId: "multi", theaterId: "unknown" })).toEqual({ available: false, files: [] });
  expect(suggestChatFiles(multiPaths, { objectiveId: "obj", theaterId: "a" })).toEqual({ available: false, files: [] });
  expect(suggestChatFiles(multiPaths, { objectiveId: "obj", commodoreId: "other" })).toEqual({ available: false, files: [] });

  // 단일 작전 구역 사령관, 명시적 theaterId, 소유 검증된 objectiveId는 정상 조회.
  const listed = suggestChatFiles(multiPaths, { commodoreId: "single" });
  expect(listed.available).toBe(true);
  expect(listed.files.map((f) => f.path)).toEqual(["README.md", "src/App.tsx", "src/nested/app-helper.ts"]);
  expect(listed.files.every((f) => !path.isAbsolute(f.path) && !f.path.includes("escape") && !f.path.includes(".git") && !f.path.includes("node_modules") && !f.path.includes("dist"))).toBe(true);

  // 대소문자 무시 + basename 우선 정렬.
  const queried = suggestChatFiles(multiPaths, { commodoreId: "multi", theaterId: "a" }, "APP");
  expect(queried.available).toBe(true);
  expect(queried.files.map((f) => f.path)).toEqual(["src/App.tsx", "src/nested/app-helper.ts"]);
  expect(queried.files[0]).toEqual({ path: "src/App.tsx", name: "App.tsx", dir: "src", ext: ".tsx" });

  // validateChatFileReference: 정상 상대 경로만 허용, 심볼릭 링크·이탈·모호 루트·디렉터리 거부.
  expect(validateChatFileReference(multiPaths, { objectiveId: "obj" }, "src/App.tsx")).toEqual({ ok: true, path: "src/App.tsx", name: "App.tsx" });
  expect(validateChatFileReference(multiPaths, { commodoreId: "single" }, "escape-file.txt").ok).toBe(false);
  expect(validateChatFileReference(multiPaths, { commodoreId: "single" }, "escape-dir/secret.txt").ok).toBe(false);
  expect(validateChatFileReference(multiPaths, { commodoreId: "single" }, "../secret.txt").ok).toBe(false);
  expect(validateChatFileReference(multiPaths, { commodoreId: "single" }, path.join(root, "README.md")).ok).toBe(false);
  expect(validateChatFileReference(multiPaths, { commodoreId: "single" }, "src").ok).toBe(false);
  expect(validateChatFileReference(multiPaths, { commodoreId: "multi" }, "README.md").ok).toBe(false);
  expect(validateChatFileReference(multiPaths, { commodoreId: "multi", theaterId: "a" }, "README.md")).toEqual({ ok: true, path: "README.md", name: "README.md" });

  // 결과 상한(40) 및 truncated 표시.
  const manyDir = path.join(root, "many");
  fs.mkdirSync(manyDir);
  for (let i = 0; i < MAX_CHAT_FILE_SUGGEST_RESULTS + 5; i += 1) {
    fs.writeFileSync(path.join(manyDir, `file-${String(i).padStart(2, "0")}.txt`), "x");
  }
  const capped = suggestChatFiles(multiPaths, { commodoreId: "single" });
  expect(capped.available).toBe(true);
  expect(capped.files).toHaveLength(MAX_CHAT_FILE_SUGGEST_RESULTS);
  expect(capped.truncated).toBe(true);

  // HTTP 라우트 인증·검증 경계.
  let responseStatus = 0;
  let responseBody = "";
  const routes = createWorkspaceRoutes({
    paths: multiPaths,
    localDesktop: () => false,
    folderGrants: {} as never,
    deletionCoordinator: { restore: async () => ({}) as never },
    isTerminalAuthorized: (req) => req.headers?.authorization === "ok",
    readJsonBody: async (req) => (req as unknown as { body: unknown }).body as never,
    writeJson: (_res, status, body) => { responseStatus = status; responseBody = JSON.stringify(body); },
  });
  const res = {
    writeHead: (status: number) => { responseStatus = status; },
    end: (chunk: string) => { responseBody = chunk; },
  } as never;
  await routes.handleChatFileSuggest({ method: "POST", headers: {}, body: { commodoreId: "single" } } as never, res);
  expect(responseStatus).toBe(401);
  await routes.handleChatFileSuggest({ method: "POST", headers: { authorization: "ok" }, body: { commodoreId: "single", query: "x".repeat(201) } } as never, res);
  expect(responseStatus).toBe(400);
  await routes.handleChatFileSuggest({ method: "POST", headers: { authorization: "ok" }, body: { commodoreId: "single", query: "readme" } } as never, res);
  expect(responseStatus).toBe(200);
  expect(JSON.parse(responseBody)).toEqual({
    available: true,
    files: [{ path: "README.md", name: "README.md", dir: "", ext: ".md" }],
  });
});
