import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { type Op } from "@tchain/core";
import {
  applyPatchById, findPatchRecord, listPendingPatches, PendingPatchOverlapError, proposePatch,
  readValidatedGraph, rejectPatchesBatch, rollbackGraph
} from "../src/storage.js";
import { initWorkspace } from "../src/workspace.js";

const dirs: string[] = [];
const graphId = "announcement-pipeline";
function workspace(chinese = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), chinese ? "tchain-治理-" : "tchain-governance-"));
  dirs.push(dir);
  initWorkspace(dir);
  fs.copyFileSync(path.resolve(import.meta.dirname, "../../../fixtures/announcement-pipeline.tgraph.json"),
    path.join(dir, ".thoughtchain/graphs/announcement-pipeline.tgraph.json"));
  return dir;
}
const ops = (node = "K3", title = "Updated"): Op[] => [{ op: "update_node", id: node, set: { title } }];
function propose(dir: string, extra: Partial<Parameters<typeof proposePatch>[0]> = {}) {
  return proposePatch({ workspaceRoot: dir, graphId, title: "Proposal", rationale: "", ops: ops(), ...extra });
}
function patchFiles(dir: string) {
  const folder = path.join(dir, ".thoughtchain/patches");
  return fs.existsSync(folder) ? fs.readdirSync(folder, { recursive: true }).map(String).sort()
    .map((name) => [name, fs.statSync(path.join(folder, name)).isFile() ? fs.readFileSync(path.join(folder, name), "utf8") : null]) : [];
}
afterEach(() => {
  // unlink avoids the Windows rmSync Unicode-path issue also covered below.
  const clean = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const child = path.join(dir, entry.name);
      if (entry.isDirectory()) clean(child); else fs.unlinkSync(child);
    }
    fs.rmdirSync(dir);
  };
  for (const dir of dirs.splice(0)) clean(dir);
});

it("allows concurrent independent writes and serializes same-node proposals through the gate", async () => {
  const dir = workspace();
  const before = readValidatedGraph(dir, graphId).hash;
  await Promise.all([propose(dir), propose(dir, { ops: ops("K4") })]);
  const disk = patchFiles(dir);
  await expect(propose(dir)).rejects.toMatchObject({ code: "PENDING_PATCH_OVERLAP", overlaps: [
    { overlappingNodeIds: ["K3"], overlappingEdgeKeys: [] }
  ] });
  expect(patchFiles(dir)).toEqual(disk);
  const other = workspace();
  const results = await Promise.allSettled([propose(other), propose(other)]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "PENDING_PATCH_OVERLAP" } });
  expect(readValidatedGraph(dir, graphId).hash).toBe(before);
});

it("replaces deduplicated old proposals in a Chinese workspace and preserves graph bytes", async () => {
  const dir = workspace(true);
  const before = readValidatedGraph(dir, graphId).hash;
  const a = await propose(dir);
  const b = await propose(dir, { allowOverlap: true });
  const next = await propose(dir, { supersedes: [a.patch.id, b.patch.id, a.patch.id] });
  expect(next.supersededPatchIds).toEqual([a.patch.id, b.patch.id]);
  expect(next.patch.supersedes).toEqual(next.supersededPatchIds);
  expect(next.pendingCount).toBe(1);
  for (const old of [a, b]) {
    expect(fs.existsSync(old.filePath)).toBe(false);
    expect(findPatchRecord(dir, old.patch.id)).toMatchObject({ archived: true, patch: {
      state: "superseded", supersededBy: next.patch.id, supersededAt: next.patch.createdAt
    } });
    await expect(applyPatchById({ workspaceRoot: dir, patchId: old.patch.id })).rejects.toThrow("already superseded");
  }
  expect(readValidatedGraph(dir, graphId).hash).toBe(before);
});

it("fails invalid supersession and validation before writing any proposal files", async () => {
  const dir = workspace();
  const old = await propose(dir);
  const other = { ...readValidatedGraph(dir, graphId).graph, id: "other" };
  fs.writeFileSync(path.join(dir, ".thoughtchain/graphs/other.tgraph.json"), JSON.stringify(other));
  const cross = await propose(dir, { graphId: "other" });
  const archived = await propose(dir, { ops: ops("K5") });
  await rejectPatchesBatch(dir, graphId, [archived.patch.id]);
  for (const id of ["missing", "../escape", "a/b", "a\\b", cross.patch.id, archived.patch.id]) {
    const disk = patchFiles(dir);
    await expect(propose(dir, { supersedes: [old.patch.id, id] })).rejects.toMatchObject({
      diagnostics: [{ code: "INVALID_SUPERSEDES" }]
    });
    expect(patchFiles(dir)).toEqual(disk);
  }
  const disk = patchFiles(dir);
  await expect(propose(dir, { supersedes: [old.patch.id], ops: ops("Missing") })).rejects.toThrow();
  expect(patchFiles(dir)).toEqual(disk);
});

it("requires superseding every overlapping peer unless allowOverlap is explicit", async () => {
  const dir = workspace();
  const a = await propose(dir);
  const b = await propose(dir, { allowOverlap: true });
  const disk = patchFiles(dir);
  await expect(propose(dir, { supersedes: [a.patch.id] })).rejects.toBeInstanceOf(PendingPatchOverlapError);
  expect(patchFiles(dir)).toEqual(disk);
  const pending = listPendingPatches(dir);
  expect(pending.find((p) => p.patch.id === a.patch.id)?.overlap).toEqual({
    overlappingPatchIds: [b.patch.id], overlappingNodeIds: ["K3"], overlappingEdgeKeys: []
  });
  expect(pending[0]?.touched.nodeIds).toEqual(["K3"]);
});

it("isolates overlap metadata by graph and skips non-pending, unknown and cross-graph IDs in a batch", async () => {
  const dir = workspace();
  const other = { ...readValidatedGraph(dir, graphId).graph, id: "other" };
  fs.writeFileSync(path.join(dir, ".thoughtchain/graphs/other.tgraph.json"), JSON.stringify(other));
  const a = await propose(dir);
  const b = await propose(dir, { ops: ops("K4") });
  const cross = await propose(dir, { graphId: "other" });
  expect(listPendingPatches(dir).every((p) => p.overlap.overlappingPatchIds.length === 0)).toBe(true);
  expect(await rejectPatchesBatch(dir, graphId, [a.patch.id, b.patch.id, cross.patch.id, "missing", "../escape"]))
    .toEqual({ rejectedIds: [a.patch.id, b.patch.id], skippedIds: [cross.patch.id, "missing", "../escape"] });
  expect(await rejectPatchesBatch(dir, graphId, [a.patch.id])).toEqual({ rejectedIds: [], skippedIds: [a.patch.id] });
  expect(listPendingPatches(dir).map((p) => p.patch.id)).toEqual([cross.patch.id]);
});

it("never resurrects an applied-then-rolled-back proposal after it was superseded", async () => {
  const dir = workspace();
  const a = await propose(dir);
  const applied = await applyPatchById({ workspaceRoot: dir, patchId: a.patch.id });
  const back = await rollbackGraph({ workspaceRoot: dir, graphId, rev: applied.savedRev.rev });
  const b = await propose(dir, { supersedes: [a.patch.id] });
  await rollbackGraph({ workspaceRoot: dir, graphId, rev: back.savedRev.rev });
  expect(findPatchRecord(dir, a.patch.id)?.patch.state).toBe("superseded");
  expect(listPendingPatches(dir).map((p) => p.patch.id)).toEqual([b.patch.id]);
});
