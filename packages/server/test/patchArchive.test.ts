import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { applyPatchById, listPendingPatches, proposePatch, rollbackGraph } from "../src/storage.js";

it("removes the pending file after applying a proposal in a Chinese workspace path", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tchain-论文-"));
  try {
    initWorkspace(dir);
    fs.copyFileSync(path.resolve(import.meta.dirname, "../../../fixtures/announcement-pipeline.tgraph.json"),
      path.join(dir, ".thoughtchain/graphs/announcement-pipeline.tgraph.json"));
    const proposal = await proposePatch({ workspaceRoot: dir, graphId: "announcement-pipeline",
      title: "研读", rationale: "", ops: [
        { op: "update_node", id: "K3", set: { conclusion: "Reviewed" } }
      ] });
    const applied = await applyPatchById({ workspaceRoot: dir, patchId: proposal.patch.id, only: [0] });
    expect(fs.existsSync(proposal.filePath)).toBe(false);
    expect(listPendingPatches(dir)).toEqual([]);
    await expect(applyPatchById({ workspaceRoot: dir, patchId: proposal.patch.id, only: [0] }))
      .rejects.toThrow("already applied");
    await rollbackGraph({ workspaceRoot: dir, graphId: proposal.patch.graphId, rev: applied.savedRev.rev });
    expect(listPendingPatches(dir).map((p) => p.patch.id)).toEqual([proposal.patch.id]);
    await expect(applyPatchById({ workspaceRoot: dir, patchId: proposal.patch.id })).resolves.toMatchObject({
      patch: { state: "applied" }
    });
  } finally {
    // Avoid the same Windows rmSync Unicode-path bug in test cleanup.
    const clean = (target: string) => {
      for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
        const child = path.join(target, entry.name);
        if (entry.isDirectory()) clean(child);
        else fs.unlinkSync(child);
      }
      fs.rmdirSync(target);
    };
    clean(dir);
  }
});

it("prevents reapplication and hides processed proposals when pending-file removal fails", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tchain-archive-"));
  try {
    initWorkspace(dir);
    fs.copyFileSync(path.resolve(import.meta.dirname, "../../../fixtures/announcement-pipeline.tgraph.json"),
      path.join(dir, ".thoughtchain/graphs/announcement-pipeline.tgraph.json"));
    const proposal = await proposePatch({ workspaceRoot: dir, graphId: "announcement-pipeline",
      title: "Archive regression", rationale: "", ops: [
        { op: "update_node", id: "K3", set: { conclusion: "Reviewed" } }
      ] });
    const originalRemove = fs.unlinkSync.bind(fs);
    const remove = vi.spyOn(fs, "unlinkSync").mockImplementation((target) => {
      if (String(target) === proposal.filePath) throw new Error("EBUSY");
      return originalRemove(target);
    });
    try {
      const result = await applyPatchById({ workspaceRoot: dir, patchId: proposal.patch.id, only: [0] });
      expect(result.patch.state).toBe("applied");
      expect(result.warnings.some((w) => w.code === "PATCH_CLEANUP_FAILED")).toBe(true);
      expect(fs.existsSync(proposal.filePath)).toBe(true);
      expect(JSON.parse(fs.readFileSync(proposal.filePath, "utf8")).state).toBe("applied");
      expect(listPendingPatches(dir)).toEqual([]);
      const historyDir = path.join(dir, ".thoughtchain/history");
      const historyBefore = fs.readdirSync(historyDir, { recursive: true });
      await expect(applyPatchById({ workspaceRoot: dir, patchId: proposal.patch.id, only: [0] }))
        .rejects.toThrow("already applied");
      expect(fs.readdirSync(historyDir, { recursive: true })).toEqual(historyBefore);
    } finally {
      remove.mockRestore();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
