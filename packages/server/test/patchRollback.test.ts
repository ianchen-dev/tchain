import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  applyPatchById, createManualCheckpoint, findPatchRecord, listPendingPatches,
  proposePatch, readHistoryIndex, readValidatedGraph, rejectPatchById, rollbackGraph
} from "../src/storage.js";
import { initWorkspace } from "../src/workspace.js";

const dirs: string[] = [];
const graphId = "announcement-pipeline";

function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tchain-patch-rollback-"));
  dirs.push(dir);
  initWorkspace(dir);
  fs.copyFileSync(path.resolve(import.meta.dirname, "../../../fixtures/announcement-pipeline.tgraph.json"),
    path.join(dir, ".thoughtchain/graphs/announcement-pipeline.tgraph.json"));
  return dir;
}

function propose(dir: string, title: string, node = "K3") {
  return proposePatch({ workspaceRoot: dir, graphId, title, rationale: "Keep this proposal",
    author: "codex", ops: [{ op: "update_node", id: node, set: { conclusion: title } }] });
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

it("returns an applied proposal to pending and allows reviewing and applying it again", async () => {
  const dir = workspace();
  const originalHash = readValidatedGraph(dir, graphId).hash;
  const proposal = await propose(dir, "Proposal A");
  const applied = await applyPatchById({ workspaceRoot: dir, patchId: proposal.patch.id });
  expect(listPendingPatches(dir)).toEqual([]);

  const result = await rollbackGraph({ workspaceRoot: dir, graphId, rev: applied.savedRev.rev });
  expect(result.hash).toBe(originalHash);
  const [pending] = listPendingPatches(dir, graphId);
  expect(pending?.patch).toMatchObject({ ...proposal.patch, state: "pending" });
  expect(pending?.evaluation?.hasConflicts).toBe(false);
  expect(findPatchRecord(dir, proposal.patch.id)?.archived).toBe(false);
  await expect(applyPatchById({ workspaceRoot: dir, patchId: proposal.patch.id })).resolves.toMatchObject({
    patch: { state: "applied" }
  });
});

it("restores only proposals undone by the selected revision and preserves unrelated pending/rejected proposals", async () => {
  const dir = workspace();
  const a = await propose(dir, "A", "K2");
  await applyPatchById({ workspaceRoot: dir, patchId: a.patch.id });
  const checkpoint = await createManualCheckpoint(dir, graphId);
  const b = await propose(dir, "B");
  await applyPatchById({ workspaceRoot: dir, patchId: b.patch.id });
  const pending = await propose(dir, "Still pending", "K4");
  const rejected = await propose(dir, "Rejected", "K4");
  await rejectPatchById(dir, rejected.patch.id);
  await rollbackGraph({ workspaceRoot: dir, graphId, rev: checkpoint.rev });
  expect(listPendingPatches(dir).map((p) => p.patch.id).sort()).toEqual([b.patch.id, pending.patch.id].sort());
  expect(findPatchRecord(dir, a.patch.id)?.patch.state).toBe("applied");
  expect(findPatchRecord(dir, rejected.patch.id)?.patch.state).toBe("rejected");
});

it("restores multiple proposals across a rollback and keeps proposal states consistent when reversing it", async () => {
  const dir = workspace();
  const before = await createManualCheckpoint(dir, graphId);
  const a = await propose(dir, "A", "K2");
  await applyPatchById({ workspaceRoot: dir, patchId: a.patch.id });
  const b = await propose(dir, "B");
  await applyPatchById({ workspaceRoot: dir, patchId: b.patch.id });
  const result = await rollbackGraph({ workspaceRoot: dir, graphId, rev: before.rev });
  expect(listPendingPatches(dir).map((p) => p.patch.id).sort()).toEqual([a.patch.id, b.patch.id].sort());
  const restored = await rollbackGraph({ workspaceRoot: dir, graphId, rev: result.savedRev.rev });
  expect(listPendingPatches(dir)).toEqual([]);
  expect(findPatchRecord(dir, a.patch.id)?.patch.state).toBe("applied");
  expect(findPatchRecord(dir, b.patch.id)?.patch.state).toBe("applied");
  await rollbackGraph({ workspaceRoot: dir, graphId, rev: restored.savedRev.rev });
  expect(listPendingPatches(dir)).toHaveLength(2);
});

it("returns the complete partially applied proposal and preserves partial state on reverse rollback", async () => {
  const dir = workspace();
  const proposal = await proposePatch({ workspaceRoot: dir, graphId, title: "Partial", rationale: "",
    ops: [
      { op: "update_node", id: "K2", set: { conclusion: "First" } },
      { op: "update_node", id: "K3", set: { conclusion: "Second" } }
    ] });
  const applied = await applyPatchById({ workspaceRoot: dir, patchId: proposal.patch.id, only: [0] });
  const result = await rollbackGraph({ workspaceRoot: dir, graphId, rev: applied.savedRev.rev });
  expect(listPendingPatches(dir)[0]?.patch.ops).toEqual(proposal.patch.ops);
  await rollbackGraph({ workspaceRoot: dir, graphId, rev: result.savedRev.rev });
  expect(listPendingPatches(dir)).toEqual([]);
  expect(findPatchRecord(dir, proposal.patch.id)?.patch.state).toBe("partially_applied");
});

it("recovers an existing archived proposal using legacy pre-application history", async () => {
  const dir = workspace();
  const proposal = await propose(dir, "Legacy proposal");
  const applied = await applyPatchById({ workspaceRoot: dir, patchId: proposal.patch.id });
  const archive = findPatchRecord(dir, proposal.patch.id)!;
  const raw = JSON.parse(fs.readFileSync(archive.filePath, "utf8"));
  delete raw.application;
  fs.writeFileSync(archive.filePath, JSON.stringify(raw));
  const entries = readHistoryIndex(dir, graphId).map(({ appliedPatches: _, ...entry }) => entry);
  fs.writeFileSync(path.join(dir, ".thoughtchain/history", graphId, "index.json"), JSON.stringify(entries));
  await rollbackGraph({ workspaceRoot: dir, graphId, rev: applied.savedRev.rev });
  expect(listPendingPatches(dir)[0]?.patch.id).toBe(proposal.patch.id);
});

it("restores the historical partial state after the same proposal has been fully reapplied", async () => {
  const dir = workspace();
  const proposal = await proposePatch({ workspaceRoot: dir, graphId, title: "Reapply", rationale: "",
    ops: [
      { op: "update_node", id: "K2", set: { conclusion: "First" } },
      { op: "update_node", id: "K3", set: { conclusion: "Second" } }
    ] });
  const partial = await applyPatchById({ workspaceRoot: dir, patchId: proposal.patch.id, only: [0] });
  const back = await rollbackGraph({ workspaceRoot: dir, graphId, rev: partial.savedRev.rev });
  await applyPatchById({ workspaceRoot: dir, patchId: proposal.patch.id });
  const restored = await rollbackGraph({ workspaceRoot: dir, graphId, rev: back.savedRev.rev });
  expect(restored.hash).toBe(partial.hash);
  expect(findPatchRecord(dir, proposal.patch.id)?.patch.state).toBe("partially_applied");
  expect(listPendingPatches(dir)).toEqual([]);
});

it("does not change applied proposals belonging to another graph", async () => {
  const dir = workspace();
  const other = { ...readValidatedGraph(dir, graphId).graph, id: "other-graph" };
  fs.writeFileSync(path.join(dir, ".thoughtchain/graphs/other-graph.tgraph.json"), JSON.stringify(other));
  const otherProposal = await proposePatch({ workspaceRoot: dir, graphId: other.id, title: "Other",
    rationale: "", ops: [{ op: "update_node", id: "K3", set: { conclusion: "Other" } }] });
  await applyPatchById({ workspaceRoot: dir, patchId: otherProposal.patch.id });
  const proposal = await propose(dir, "A");
  const applied = await applyPatchById({ workspaceRoot: dir, patchId: proposal.patch.id });
  await rollbackGraph({ workspaceRoot: dir, graphId, rev: applied.savedRev.rev });
  expect(listPendingPatches(dir).map((p) => p.patch.id)).toEqual([proposal.patch.id]);
  expect(findPatchRecord(dir, otherProposal.patch.id)?.patch.state).toBe("applied");
});

it("uses application identity to distinguish proposals with the same title", async () => {
  const dir = workspace();
  const a = await propose(dir, "Same title", "K2");
  await applyPatchById({ workspaceRoot: dir, patchId: a.patch.id });
  const b = await propose(dir, "Same title");
  const applied = await applyPatchById({ workspaceRoot: dir, patchId: b.patch.id });
  await rollbackGraph({ workspaceRoot: dir, graphId, rev: applied.savedRev.rev });
  expect(listPendingPatches(dir).map((p) => p.patch.id)).toEqual([b.patch.id]);
  expect(findPatchRecord(dir, a.patch.id)?.patch.state).toBe("applied");
});

it("does not change proposal states when the selected revision does not exist", async () => {
  const dir = workspace();
  const proposal = await propose(dir, "A");
  const applied = await applyPatchById({ workspaceRoot: dir, patchId: proposal.patch.id });
  await expect(rollbackGraph({ workspaceRoot: dir, graphId, rev: 999 })).rejects.toThrow("not found");
  expect(readValidatedGraph(dir, graphId).hash).toBe(applied.hash);
  expect(listPendingPatches(dir)).toEqual([]);
  expect(findPatchRecord(dir, proposal.patch.id)?.patch.state).toBe("applied");
});
