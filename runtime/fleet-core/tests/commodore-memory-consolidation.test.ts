import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { MEMORY_BRANCHES, MEMORY_STALE_MS, type MemoryBranch, type MemoryEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";
import { renderMemoryIndex, writeFileAtomic } from "../features/commodore/host/memory.js";
import {
  createCommodoreMemoryConsolidation,
  MEMORY_CONSOLIDATION_MAX_CANDIDATES,
  MEMORY_CONSOLIDATION_RETRY_DELAY_MS,
  MEMORY_RECHECK_COOLDOWN_MS,
  type MemoryConsolidationPlan,
} from "../features/commodore/host/memory-consolidation-store.js";
import { MAX_WAKE_MEMORY_BYTES, QUIET_MEMORY_NOTE, renderWakeMemoryNote } from "../features/commodore/host/memory-wake-index.js";
import { memoryNote } from "../features/commodore/host/prompt.js";
import { createCommodoreStore } from "../features/commodore/host/store.js";
import { createCommodoreTools } from "../features/commodore/host/tools.js";

const dirs: string[] = [];

afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function createHarness(now: () => number = () => 10_000_000) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-memory-consolidation-"));
  dirs.push(root);
  const commodoreDir = path.join(root, "commodore", "c1");
  const theaterRoot = path.join(root, "theater");
  fs.mkdirSync(commodoreDir, { recursive: true });
  fs.mkdirSync(theaterRoot, { recursive: true });

  const events: unknown[] = [];
  const store = createCommodoreStore({
    dirOf: (id) => (id === "c1" ? commodoreDir : null),
    theatersOf: () => [{ path: theaterRoot }],
    theaterIdsOf: () => ["th1"],
    emit: (event) => { events.push(event); },
    now,
  });

  const objectives = new Map<string, { readonly id: string; readonly title: string }>([
    ["o1", { id: "o1", title: "Console e2e isolation" }],
    ["o2", { id: "o2", title: "Boundary verification" }],
  ]);

  const tools = Object.fromEntries(
    createCommodoreTools({
      commodoreId: "c1",
      theaterRoot,
      store,
      now,
      objective: (id) => objectives.get(id) ?? null,
    }).map((tool) => [tool.name, tool]),
  );

  const callMemory = async (args: Record<string, unknown>) =>
    await tools.memory!.execute(args, { cwd: theaterRoot }) as { isError: boolean; structuredContent: Record<string, any> };

  const saveMemory = async (input: {
    branch: MemoryBranch;
    topic: string;
    slug: string;
    title: string;
    description: string;
    why: string;
    how: string;
    sourceObjectiveIds?: string[];
    links?: string[];
  }) => {
    const saved = await callMemory({ action: "save", ...input });
    expect(saved.isError).toBe(false);
    const ref = saved.structuredContent.ref as string;
    return store.memory.inspect("c1", ref);
  };

  return {
    root,
    commodoreDir,
    theaterRoot,
    store,
    events,
    callMemory,
    saveMemory,
  };
}

/** 고정 합성 66개(32/9/25/0) 모양 — 운영 데이터 없이 크기·노출 계약을 검증한다. */
function buildSynthetic66Entries(): MemoryEntry[] {
  const topicsByBranch: Record<Exclude<MemoryBranch, "crew">, readonly string[]> = {
    person: ["색상 카드", "지도 기호", "점검 순서", "분류 표지", "기본 도형", "공간 배치", "기록 양식"],
    theater: ["색상 카드", "지도 기호", "점검 순서"],
    lessons: ["색상 카드", "지도 기호", "점검 순서", "분류 표지", "기본 도형"],
  };
  const titles = [
    "노란 원과 파란 선을 구분",
    "작은 표에서 행을 찾는 순서",
    "점과 선의 간격을 기록",
    "종이 지도의 범례를 읽는 법",
    "오른쪽 아래 상자의 번호",
    "겹친 카드의 방향을 표시",
    "가상의 예시로 색인 크기 측정",
  ];
  const slugs = [
    "amber-window",
    "blue-paper",
    "quiet-harbor",
    "round-stone",
    "copper-garden",
    "soft-shadow",
    "rising-arch",
  ];
  const counts: Record<Exclude<MemoryBranch, "crew">, number> = { person: 32, theater: 9, lessons: 25 };
  const entries: MemoryEntry[] = [];
  for (const branch of ["person", "theater", "lessons"] as const) {
    const topics = topicsByBranch[branch];
    const perTopic = branch === "theater" ? 3 : 5;
    for (let i = 0; i < counts[branch]; i += 1) {
      const n = String(i + 1).padStart(2, "0");
      const topic = topics[Math.min(topics.length - 1, Math.floor(i / perTopic))]!;
      const slug = `${slugs[i % slugs.length]!}-${n}`;
      const title = `${titles[i % titles.length]!} ${n}`;
      entries.push({
        ref: `${branch}/${topic}/${slug}`,
        branch,
        topic,
        slug,
        title,
        description: "노란 표지와 파란 점선이 나란히 놓인 작은 상자를 서로 다른 위치에 두고 살펴본다. 가상의 색상 카드에서 가로 폭과 기호를 확인한 뒤 차례대로 읽는다. A sample card records the width and count.",
        why: "Synthetic color-card example.",
        how: "Look up the sample by its ref.",
        links: [],
        sources: [],
        created: 1_796_169_600_000,
        updated: 1_796_169_600_000,
        verified: 1_796_169_600_000,
      });
    }
  }
  return entries;
}

describe("commodore wake memory index budget", () => {
  it("exposes all 66/66 synthetic entries under 4,096 UTF-8 bytes from MEMORY.md and preserves quiet/disk contracts", () => {
    const entries = buildSynthetic66Entries();
    const diskIndex = renderMemoryIndex(entries);
    expect(Buffer.byteLength(diskIndex, "utf8")).toBeGreaterThan(20_000);

    // O(1) MEMORY.md 호환 경로와 구조화 항목 경로가 동일한 결과를 만든다.
    const fromMarkdown = renderWakeMemoryNote(diskIndex);
    const fromEntries = renderWakeMemoryNote(entries);
    expect(fromMarkdown.text).toBe(fromEntries.text);
    expect(fromMarkdown.tier).toBe("title_key");
    expect(fromMarkdown.bytes).toBeLessThanOrEqual(MAX_WAKE_MEMORY_BYTES);
    expect(fromMarkdown.exposedEntries).toBe(66);
    expect(fromMarkdown.exposedBranches).toEqual(["person", "theater", "lessons"]);
    for (const entry of entries) {
      expect(fromMarkdown.text).toContain(`${entry.slug} ${entry.title}`);
    }
    expect(memoryNote(diskIndex)).toBe(fromMarkdown.text);
    // 조용한 TaskForce 턴은 기존 104바이트 생략 문구를 그대로 유지한다.
    expect(memoryNote(diskIndex, { omit: true })).toBe(QUIET_MEMORY_NOTE);
    expect(Buffer.byteLength(QUIET_MEMORY_NOTE, "utf8")).toBe(104);
  });

  it("degrades from title_key to key_only to branch_summary without cutting lines, surrogate pairs, or any non-empty branch", () => {
    const many: MemoryEntry[] = [];
    for (let i = 0; i < 200; i += 1) {
      const branch = MEMORY_BRANCHES[i % MEMORY_BRANCHES.length]!;
      const topic = `긴한국어주제그룹_${String(i % 20).padStart(2, "0")}_🧭`;
      const slug = `very-long-memory-entry-lookup-key-identifier-${String(i + 1).padStart(3, "0")}-abcdef`;
      many.push({
        ref: `${branch}/${topic}/${slug}`,
        branch,
        topic,
        slug,
        title: `긴 한글 제목과 이모지 🧪 테스트 항목 번호 ${i + 1} — 모든 갈래가 보여야 한다`,
        description: "desc",
        why: "why",
        how: "how",
        sources: [],
        links: [],
        created: 1_000,
        updated: 1_000,
        verified: 1_000,
      });
    }

    const overflow = renderWakeMemoryNote(many);
    expect(overflow.tier).toBe("branch_summary");
    expect(overflow.bytes).toBeLessThanOrEqual(MAX_WAKE_MEMORY_BYTES);
    expect(Buffer.byteLength(overflow.text, "utf8")).toBeLessThanOrEqual(MAX_WAKE_MEMORY_BYTES);
    for (const branch of MEMORY_BRANCHES) {
      expect(overflow.text).toContain(`- ${branch} (50):`);
    }
    expect(overflow.text).toContain("memory list");
    expect(overflow.text).toContain("memory view");
    expect(overflow.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);

    const medium = many.slice(0, 60).map((entry, idx) => ({
      ...entry,
      topic: `주제${idx % 6}`,
      slug: `entry-${idx + 1}`,
    }));
    const tier2 = renderWakeMemoryNote(medium);
    expect(tier2.tier).toBe("key_only");
    expect(tier2.bytes).toBeLessThanOrEqual(MAX_WAKE_MEMORY_BYTES);
    expect(tier2.exposedEntries).toBe(60);
  });
});

describe("commodore memory consolidation without protection exclusions", () => {
  it("includes person entries as consolidation candidates, allows updating and deleting them, and omits protected flags from memory view", async () => {
    const h = createHarness(() => 100);
    const ordinary = await h.saveMemory({ branch: "lessons", topic: "ci", slug: "runner", title: "Runner", description: "Isolated runner", why: "Green build", how: "Use a clean checkout" });
    const person = h.store.memory.save("c1", { branch: "person", topic: "maps", slug: "colors", title: "Colors", description: "Color choice", why: "Standing preference", how: "Use blue" });
    const original = h.store.memory.inspect("c1", person.ref);

    const viewed = await h.callMemory({ action: "view", ref: person.ref });
    expect(viewed.isError).toBe(false);
    expect(viewed.structuredContent).not.toHaveProperty("protected");
    expect(viewed.structuredContent).not.toHaveProperty("protectionReason");

    expect(h.store.memoryConsolidation.inspectCandidates("c1", { mode: "manual" }).candidates.map((c) => c.ref).sort())
      .toEqual([ordinary.entry.ref, person.ref].sort());

    const updated = h.store.memoryConsolidation.applyPlan({
      runId: "person-update",
      commodoreId: "c1",
      trigger: "manual",
      startedAt: 100,
      evaluatedAt: 100,
      candidates: [{ ref: person.ref, version: original.version }],
      citedEvidence: [{ id: "b", kind: "objective", locator: "o1", refs: [person.ref] }],
      actions: [{ op: "update", ref: person.ref, patch: { title: "Updated colors" }, reason: "Refined preference", evidenceIds: ["b"] }],
    });
    expect(updated.actions[0]).toMatchObject({ status: "applied", op: "update" });
    expect(h.store.memory.read("c1", person.ref).title).toBe("Updated colors");

    const updatedRecord = h.store.memory.inspect("c1", person.ref);
    const deleted = h.store.memoryConsolidation.applyPlan({
      runId: "person-delete",
      commodoreId: "c1",
      trigger: "manual",
      startedAt: 200,
      evaluatedAt: 200,
      candidates: [{ ref: person.ref, version: updatedRecord.version }],
      citedEvidence: [{ id: "b", kind: "objective", locator: "o1", refs: [person.ref] }],
      actions: [{ op: "delete", ref: person.ref, reason: "Retired one-off note", evidenceIds: ["b"] }],
    });
    expect(deleted.actions[0]).toMatchObject({ status: "applied", op: "delete" });
    expect(() => h.store.memory.read("c1", person.ref)).toThrow("unknown_memory");
  });

  it("applies recoverable merge/update/delete, enforces limits and evidence relevance, and exposes view/restore conflict guards via tools", async () => {
    let clock = 10_000_000;
    const h = createHarness(() => clock);

    const target = await h.saveMemory({
      branch: "crew", topic: "편성", slug: "desktop-pair",
      title: "Desktop verifier pairing", description: "Pair implementer and verifier.",
      why: "Catches real-app regressions.", how: "Plan verifier in parallel.",
      sourceObjectiveIds: ["o1"],
      links: ["person/원칙/keep-thin"],
    });

    clock += 10_000;
    const dupSource = await h.saveMemory({
      branch: "crew", topic: "편성", slug: "desktop-pair-dup",
      title: "Desktop pairing duplicate", description: "Duplicate crew note.",
      why: "Same workflow.", how: "Use parallel verifier.",
      sourceObjectiveIds: ["o2"],
      links: ["theater/환경/env-flag"],
    });

    const obsolete = await h.saveMemory({
      branch: "theater", topic: "임시", slug: "old-note",
      title: "Obsolete note", description: "No longer used.",
      why: "Old path removed.", how: "Stop using old flag.",
    });

    const targetRawBefore = target.raw;
    const dupRawBefore = dupSource.raw;
    const obsoleteRawBefore = obsolete.raw;

    clock += 50_000;
    const plan: MemoryConsolidationPlan = {
      runId: "run_apply_1",
      commodoreId: "c1",
      trigger: "manual",
      startedAt: clock,
      evaluatedAt: clock,
      candidates: [
        { ref: target.entry.ref, version: target.version },
        { ref: dupSource.entry.ref, version: dupSource.version },
        { ref: obsolete.entry.ref, version: obsolete.version },
      ],
      citedEvidence: [
        { id: "ev_merge", kind: "file", locator: "README.md", refs: [target.entry.ref, dupSource.entry.ref] },
        { id: "ev_del", kind: "file", locator: "README.md", refs: [obsolete.entry.ref] },
      ],
      actions: [
        {
          op: "update",
          ref: obsolete.entry.ref,
          patch: { title: "Wrong evidence" },
          reason: "cited unrelated evidence",
          evidenceIds: ["ev_merge"],
        },
        {
          op: "merge",
          targetRef: target.entry.ref,
          sourceRefs: [dupSource.entry.ref],
          patch: { title: "Desktop implementer + verifier pairing" },
          reason: "Semantic duplicate in crew/편성",
          evidenceIds: ["ev_merge"],
        },
        {
          op: "delete",
          ref: obsolete.entry.ref,
          reason: "Deprecated flag removed",
          evidenceIds: ["ev_del"],
        },
      ],
    };

    const applied = h.store.memoryConsolidation.applyPlan(plan);
    expect(applied.outcome).toBe("partial");
    expect(applied.actions[0]).toMatchObject({ status: "rejected", error: "irrelevant_evidence" });
    expect(applied.actions[1]).toMatchObject({ status: "applied", op: "merge" });
    expect(applied.actions[2]).toMatchObject({ status: "applied", op: "delete" });

    // 병합 결과: sources·links 합집합 보존, confirmVerified 미지정이라 verified는 보수적 min(verified) 유지.
    const mergedNow = h.store.memory.read("c1", target.entry.ref);
    expect(mergedNow.title).toBe("Desktop implementer + verifier pairing");
    expect(mergedNow.sources.map((s) => s.objectiveId)).toEqual(["o1", "o2"]);
    expect(mergedNow.links).toEqual(["person/원칙/keep-thin", "theater/환경/env-flag"]);
    expect(mergedNow.verified).toBe(target.entry.verified);
    expect(mergedNow.updated).toBe(clock);

    // scoped list 필터 동작 확인.
    const crewOnly = await h.callMemory({ action: "list", branch: "crew", topic: "편성" });
    expect(crewOnly.structuredContent.entries.map((e: { ref: string }) => e.ref)).toEqual([target.entry.ref]);

    // 병합/보관된 옛 ref를 실제 memory view 도구로 따라가면 대표 항목 + 복구용 archiveId + 원본에 도달한다.
    const viewedMergedOld = await h.callMemory({ action: "view", ref: dupSource.entry.ref });
    expect(viewedMergedOld.isError).toBe(false);
    expect(viewedMergedOld.structuredContent).toMatchObject({
      status: "merged",
      targetRef: target.entry.ref,
      archivedOriginal: { title: "Desktop pairing duplicate", why: "Same workflow." },
    });
    const dupArchiveId = viewedMergedOld.structuredContent.archiveId as string;

    const viewedDeleted = await h.callMemory({ action: "view", ref: obsolete.entry.ref });
    expect(viewedDeleted.structuredContent).toMatchObject({
      status: "archived",
      archivedOriginal: { title: "Obsolete note" },
    });
    const deletedArchiveId = viewedDeleted.structuredContent.archiveId as string;

    // 실제 memory restore 도구로 삭제(보관)·병합된 원본을 바이트 동일하게 복원한다.
    expect((await h.callMemory({ action: "restore", archiveId: deletedArchiveId, reason: "Need it back" })).isError).toBe(false);
    expect(h.store.memory.inspect("c1", obsolete.entry.ref).raw).toBe(obsoleteRawBefore);

    expect((await h.callMemory({ action: "restore", archiveId: dupArchiveId })).isError).toBe(false);
    expect(h.store.memory.inspect("c1", dupSource.entry.ref).raw).toBe(dupRawBefore);

    // 병합 대표 항목을 이후 정상 수정하면, 이전 스냅샷 복원은 memory_conflict로 자동 덮어쓰기를 중단한다.
    const viewedTarget = await h.callMemory({ action: "view", ref: target.entry.ref });
    const targetArchiveId = viewedTarget.structuredContent.lastArchiveId as string;
    expect(targetArchiveId).toMatch(/^arc_/);
    clock += 1_000;
    h.store.memory.update("c1", target.entry.ref, { title: "Edited by person turn" });
    const conflictRestore = await h.callMemory({ action: "restore", archiveId: targetArchiveId });
    expect(conflictRestore.isError).toBe(true);
    expect(conflictRestore.structuredContent.error).toBe("memory_conflict");
    expect(h.store.memory.read("c1", target.entry.ref).title).toBe("Edited by person turn");
    expect(h.store.memoryConsolidation.readArchive("c1", targetArchiveId).raw).toBe(targetRawBefore);

    // 합집합이 MAX_MEMORY_LINKS(10)를 넘으면 조용히 자르지 않고 작업을 보류(held)한다.
    const manyLinksA = await h.saveMemory({
      branch: "lessons", topic: "상한", slug: "links-a",
      title: "Links A", description: "d", why: "w", how: "h",
      links: Array.from({ length: 6 }, (_, i) => `theater/t/a-${i}`),
    });
    const manyLinksB = await h.saveMemory({
      branch: "lessons", topic: "상한", slug: "links-b",
      title: "Links B", description: "d", why: "w", how: "h",
      links: Array.from({ length: 6 }, (_, i) => `theater/t/b-${i}`),
    });
    const heldResult = h.store.memoryConsolidation.applyPlan({
      runId: "run_limit_hold",
      commodoreId: "c1",
      trigger: "manual",
      startedAt: clock,
      evaluatedAt: clock,
      candidates: [
        { ref: manyLinksA.entry.ref, version: manyLinksA.version },
        { ref: manyLinksB.entry.ref, version: manyLinksB.version },
      ],
      citedEvidence: [{ id: "ev_lim", kind: "file", locator: "README.md", refs: [manyLinksA.entry.ref, manyLinksB.entry.ref] }],
      actions: [{
        op: "merge",
        targetRef: manyLinksA.entry.ref,
        sourceRefs: [manyLinksB.entry.ref],
        patch: { title: "Should hold" },
        reason: "limit test",
        evidenceIds: ["ev_lim"],
      }],
    });
    expect(heldResult.actions[0]).toMatchObject({ status: "held", error: "memory_links_limit_exceeded" });
    expect(h.store.memory.read("c1", manyLinksA.entry.ref).links).toHaveLength(6);
    expect(h.store.memory.read("c1", manyLinksB.entry.ref).links).toHaveLength(6);

    // runs.jsonl / changes.jsonl 공용 로컬 기록에는 원문 본문이 복제되지 않는다.
    const runsRaw = fs.readFileSync(path.join(h.commodoreDir, "memory-maintenance", "runs.jsonl"), "utf8");
    const changesRaw = fs.readFileSync(path.join(h.commodoreDir, "memory-maintenance", "changes.jsonl"), "utf8");
    expect(runsRaw).not.toContain("Catches real-app regressions.");
    expect(changesRaw).not.toContain("Catches real-app regressions.");
  });

  it("self-reconciles interrupted inflight journals on restart/inspect without old runId, preserves human edits, avoids duplicate logs, and tracks cooldown/dirty/retry state", async () => {
    let clock = 50_000_000;
    const h = createHarness(() => clock);

    // baseline 초기화 직후 pendingChangedCount === 0.
    expect(h.store.memoryConsolidation.inspectCandidates("c1", { mode: "auto" }).pendingChangedCount).toBe(0);

    // 1) 일반 변경 카운트: 같은 ref 반복은 1건, 빈 update(verify)는 제외.
    const a = await h.saveMemory({
      branch: "lessons", topic: "공통", slug: "item-a",
      title: "Item A", description: "d", why: "w", how: "h",
    });
    h.store.memory.update("c1", a.entry.ref, {}); // verify -> dirty 카운트 증가 없음
    const peer = await h.saveMemory({
      branch: "lessons", topic: "공통", slug: "item-peer",
      title: "Item Peer", description: "d", why: "w", how: "h",
    });
    const toDelete = await h.saveMemory({
      branch: "lessons", topic: "공통", slug: "item-del",
      title: "Item Del", description: "d", why: "w", how: "h",
    });
    const humanEdited = await h.saveMemory({
      branch: "lessons", topic: "공통", slug: "item-human",
      title: "Item Human", description: "d", why: "w", how: "h",
    });
    expect(h.store.memoryConsolidation.inspectCandidates("c1", { mode: "auto" }).pendingChangedCount).toBe(4);

    // 2) 30일 초과 재확인 + 미확인 7일 쿨다운 + 새 근거 재노출.
    clock += MEMORY_STALE_MS + 10_000;
    const staleInspect = h.store.memoryConsolidation.inspectCandidates("c1", { mode: "auto" });
    expect(staleInspect.staleRecheckCount).toBe(4);
    expect(staleInspect.candidates.length).toBeLessThanOrEqual(MEMORY_CONSOLIDATION_MAX_CANDIDATES);

    const freshA = h.store.memory.inspect("c1", a.entry.ref);
    expect(h.store.memoryConsolidation.applyPlan({
      runId: "run_recheck_1",
      commodoreId: "c1",
      trigger: "idle",
      startedAt: clock,
      evaluatedAt: clock,
      candidates: [{ ref: a.entry.ref, version: freshA.version }],
      citedEvidence: [],
      actions: [{ op: "keep_unverified", ref: a.entry.ref, reason: "No evidence available right now" }],
    }).outcome).toBe("ok");
    expect(h.store.memory.inspect("c1", a.entry.ref).raw).toBe(freshA.raw);
    expect(h.store.memoryConsolidation.inspectCandidates("c1", { mode: "auto" }).candidates.some((c) => c.ref === a.entry.ref && c.reasons.includes("stale_recheck"))).toBe(false);
    expect(h.store.memoryConsolidation.inspectCandidates("c1", { mode: "auto", newEvidenceRefs: [a.entry.ref] }).candidates.some((c) => c.ref === a.entry.ref && c.reasons.includes("stale_recheck"))).toBe(true);
    clock += MEMORY_RECHECK_COOLDOWN_MS + 1;
    expect(h.store.memoryConsolidation.inspectCandidates("c1", { mode: "auto" }).candidates.some((c) => c.ref === a.entry.ref && c.reasons.includes("stale_recheck"))).toBe(true);

    // 3a) 재시작 복구 A: .md 쓰기 직후(changes append 전) 크래시 -> 새 프로세스가 이전 runId 없이 inspectCandidates만 불러도 CAS 검증 후 자체 정산.
    let failPeerWrite = true;
    const crashBeforeCommit = createCommodoreMemoryConsolidation({
      dirFor: () => h.commodoreDir,
      memory: h.store.memory,
      now: () => clock,
      writeFile: (file, data) => {
        if (failPeerWrite && file.endsWith("item-peer.md")) {
          failPeerWrite = false;
          writeFileAtomic(file, data);
          throw new Error("simulated_crash_after_write");
        }
        writeFileAtomic(file, data);
      },
    });
    const peerNow = h.store.memory.inspect("c1", peer.entry.ref);
    const peerPlan: MemoryConsolidationPlan = {
      runId: "run_crash_a",
      commodoreId: "c1",
      trigger: "idle",
      startedAt: clock,
      evaluatedAt: clock,
      candidates: [{ ref: peer.entry.ref, version: peerNow.version }],
      citedEvidence: [{ id: "ev_a", kind: "file", locator: "README.md", refs: [peer.entry.ref] }],
      actions: [{ op: "update", opKey: "op_crash_a", ref: peer.entry.ref, patch: { title: "Self-reconciled title" }, reason: "Update peer", evidenceIds: ["ev_a"] }],
    };
    expect(crashBeforeCommit.applyPlan(peerPlan).outcome).toBe("error");
    const archivesBeforeInspect = fs.readdirSync(path.join(h.commodoreDir, "memory-maintenance", "archives"));

    // 이전 runId를 모르는 새 인스턴스가 inspectCandidates를 호출하는 것만으로 정산된다.
    h.store.memoryConsolidation.inspectCandidates("c1", { mode: "auto" });
    expect(h.store.memory.read("c1", peer.entry.ref).title).toBe("Self-reconciled title");
    expect(fs.readdirSync(path.join(h.commodoreDir, "memory-maintenance", "archives"))).toEqual(archivesBeforeInspect);
    expect(h.store.memoryConsolidation.listChanges("c1", { ref: peer.entry.ref }).filter((c) => c.opKey === "op_crash_a")).toHaveLength(1);

    // 3b) 재시작 복구 B: changes.jsonl append 직후 state.json 저장 전 크래시(delete) -> 중복 로그 없이 refAliases 복구.
    let stateWriteCount = 0;
    const crashAfterChangesAppend = createCommodoreMemoryConsolidation({
      dirFor: () => h.commodoreDir,
      memory: h.store.memory,
      now: () => clock,
      writeFile: (file, data) => {
        if (file.endsWith("state.json")) {
          stateWriteCount += 1;
          // 1번째는 inflightOps 기록, 2번째 이후(changes.jsonl append 직후 state.json 저장)에서 프로세스 크래시를 시뮬레이션한다.
          if (stateWriteCount >= 2) throw new Error("simulated_crash_after_changes_append");
        }
        writeFileAtomic(file, data);
      },
    });
    const delNow = h.store.memory.inspect("c1", toDelete.entry.ref);
    expect(() => crashAfterChangesAppend.applyPlan({
      runId: "run_crash_b",
      commodoreId: "c1",
      trigger: "idle",
      startedAt: clock,
      evaluatedAt: clock,
      candidates: [{ ref: toDelete.entry.ref, version: delNow.version }],
      citedEvidence: [{ id: "ev_b", kind: "file", locator: "README.md", refs: [toDelete.entry.ref] }],
      actions: [{ op: "delete", opKey: "op_crash_b", ref: toDelete.entry.ref, reason: "Archive obsolete", evidenceIds: ["ev_b"] }],
    })).toThrow("simulated_crash_after_changes_append");

    // 재시작 후 resolveRef/inspect 호출 시 changes.jsonl 중복 없이 refAliases가 맞춰져 archived 원본에 도달한다.
    const resolvedAfterCrash = h.store.memoryConsolidation.resolveRef("c1", toDelete.entry.ref);
    expect(resolvedAfterCrash).toMatchObject({ status: "archived", ref: toDelete.entry.ref });
    expect(h.store.memoryConsolidation.listChanges("c1", { ref: toDelete.entry.ref }).filter((c) => c.opKey === "op_crash_b")).toHaveLength(1);

    // 3c) 재시작 복구 C: 크래시 뒤 사람이 항목을 수정/보호 전환하면 덮어쓰거나 재활성화하지 않고 충돌 기록만 남긴다.
    let failBeforeWrite = true;
    const crashBeforeHumanEdit = createCommodoreMemoryConsolidation({
      dirFor: () => h.commodoreDir,
      memory: h.store.memory,
      now: () => clock,
      writeFile: (file, data) => {
        if (failBeforeWrite && file.endsWith("item-human.md")) {
          failBeforeWrite = false;
          throw new Error("simulated_crash_before_write");
        }
        writeFileAtomic(file, data);
      },
    });
    const humanNow = h.store.memory.inspect("c1", humanEdited.entry.ref);
    expect(crashBeforeHumanEdit.applyPlan({
      runId: "run_crash_c",
      commodoreId: "c1",
      trigger: "idle",
      startedAt: clock,
      evaluatedAt: clock,
      candidates: [{ ref: humanEdited.entry.ref, version: humanNow.version }],
      citedEvidence: [{ id: "ev_c", kind: "file", locator: "README.md", refs: [humanEdited.entry.ref] }],
      actions: [{ op: "update", opKey: "op_crash_c", ref: humanEdited.entry.ref, patch: { title: "Stale consolidation title" }, reason: "Update before crash", evidenceIds: ["ev_c"] }],
    }).outcome).toBe("error");

    // 크래시 뒤 원본 내용이 바뀌면 복구가 그 수정을 덮어쓰지 않는다.
    h.store.memory.update("c1", humanEdited.entry.ref, { why: "사람: 수정된 설명은 그대로 두세요." });
    h.store.memoryConsolidation.inspectCandidates("c1", { mode: "auto" });
    // 덮어쓰지 않고 원래 제목·수정된 내용가 유지되며 충돌 복구 기록이 남는다.
    expect(h.store.memory.read("c1", humanEdited.entry.ref).title).toBe("Item Human");
    expect(h.store.memory.read("c1", humanEdited.entry.ref).why).toBe("사람: 수정된 설명은 그대로 두세요.");
    expect(h.store.memoryConsolidation.listRuns("c1").some((r) => r.runId === "recover:run_crash_c:op_crash_c" && r.outcome === "error")).toBe(true);

    // 4) 정상 실행 후 실패/재시도/양보(deferred) 상태 추적.
    const peerAfterRecover = h.store.memory.inspect("c1", peer.entry.ref);
    expect(h.store.memoryConsolidation.applyPlan({
      runId: "run_clean_reset",
      commodoreId: "c1",
      trigger: "idle",
      startedAt: clock,
      evaluatedAt: clock,
      candidates: [{ ref: peer.entry.ref, version: peerAfterRecover.version }],
      citedEvidence: [],
      actions: [{ op: "keep", ref: peer.entry.ref, reason: "Verified clean" }],
    }).outcome).toBe("ok");
    const successBeforeFail = h.store.memoryConsolidation.inspectCandidates("c1").lastSuccessAt;
    clock += 10_000;
    h.store.memoryConsolidation.recordRunFailure("c1", { runId: "run_fail_1", trigger: "idle", startedAt: clock, error: "provider_timeout" });
    const afterFail1 = h.store.memoryConsolidation.inspectCandidates("c1");
    expect(afterFail1.lastSuccessAt).toBe(successBeforeFail);
    expect(afterFail1.consecutiveFailures).toBe(1);
    expect(afterFail1.nextRetryAt).toBe(clock + MEMORY_CONSOLIDATION_RETRY_DELAY_MS);

    clock += 5_000;
    h.store.memoryConsolidation.recordRunDeferred("c1", { runId: "run_def_1", trigger: "idle", startedAt: clock, reason: "human_message_arrived" });
    const afterDeferred = h.store.memoryConsolidation.inspectCandidates("c1");
    expect(afterDeferred.lastSuccessAt).toBe(successBeforeFail);
    expect(afterDeferred.consecutiveFailures).toBe(1);

    clock += MEMORY_CONSOLIDATION_RETRY_DELAY_MS;
    h.store.memoryConsolidation.recordRunFailure("c1", { runId: "run_fail_2", trigger: "retry", startedAt: clock, error: "provider_timeout" });
    const afterFail2 = h.store.memoryConsolidation.inspectCandidates("c1");
    expect(afterFail2.consecutiveFailures).toBe(2);
    expect(afterFail2.nextRetryAt).toBeNull();
  });
});
