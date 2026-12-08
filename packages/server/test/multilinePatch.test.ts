import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyPatchById, proposePatch, readValidatedGraph } from "../src/storage.js";
import { initWorkspace } from "../src/workspace.js";

const FIXTURE_PATH = path.resolve(
  import.meta.dirname,
  "../../../fixtures/announcement-pipeline.tgraph.json"
);

const tempDirs: string[] = [];

function makeTempWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tchain-multiline-test-"));
  tempDirs.push(dir);
  initWorkspace(dir);
  fs.copyFileSync(
    FIXTURE_PATH,
    path.join(dir, ".thoughtchain", "graphs", "announcement-pipeline.tgraph.json")
  );
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("proposePatch escaped-newline normalization", () => {
  it("normalizes escaped newlines in patch ops and rationale while preserving code and Windows paths", async () => {
    const dir = makeTempWorkspace();

    const proposed = await proposePatch({
      workspaceRoot: dir,
      graphId: "announcement-pipeline",
      title: "更新核心结论",
      rationale: "原因1：对齐决策\\\\n原因2：保留路径 C:\\notes\\new.txt",
      author: "test-agent",
      ops: [
        {
          op: "update_node",
          id: "K2",
          set: {
            conclusion: "已拍板：\\\\n1. 采用方案 A\\n2. 保留 `\\n` 示例与 C:\\notes\\new.txt",
            description: "说明第一行\\n说明第二行",
            statusNote: "备注1\\\\n备注2"
          }
        }
      ]
    });

    expect(proposed.patch.rationale).toBe("原因1：对齐决策\n原因2：保留路径 C:\\notes\\new.txt");

    const upd = proposed.patch.ops[0];
    expect(upd?.op).toBe("update_node");
    if (upd?.op === "update_node") {
      expect(upd.set?.conclusion).toBe(
        "已拍板：\n1. 采用方案 A\n2. 保留 `\\n` 示例与 C:\\notes\\new.txt"
      );
      expect(upd.set?.description).toBe("说明第一行\n说明第二行");
      expect(upd.set?.statusNote).toBe("备注1\n备注2");
    }

    await applyPatchById({
      workspaceRoot: dir,
      patchId: proposed.patch.id
    });

    const loaded = readValidatedGraph(dir, "announcement-pipeline");
    const k2 = loaded.graph.nodes.find((n) => n.id === "K2");
    expect(k2?.conclusion).toBe(
      "已拍板：\n1. 采用方案 A\n2. 保留 `\\n` 示例与 C:\\notes\\new.txt"
    );
    expect(k2?.description).toBe("说明第一行\n说明第二行");
    expect(k2?.statusNote).toBe("备注1\n备注2");
  });
});
