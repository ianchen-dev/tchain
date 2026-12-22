import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { initWorkspace } from "../src/workspace.js";
import { startWorkbenchServer, type RunningServer } from "../src/server.js";

const CLI_DIST = path.resolve(import.meta.dirname, "../dist/cli.js");
const FIXTURE_PATH = path.resolve(
  import.meta.dirname,
  "../../../fixtures/announcement-pipeline.tgraph.json"
);

const tempDirs: string[] = [];
const runningServers: RunningServer[] = [];

function makeTempWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tchain-p2-test-"));
  tempDirs.push(dir);
  initWorkspace(dir);
  fs.copyFileSync(
    FIXTURE_PATH,
    path.join(dir, ".thoughtchain", "graphs", "announcement-pipeline.tgraph.json")
  );
  return dir;
}

function apiRequest(opts: {
  port: number;
  method?: string;
  path: string;
  body?: unknown;
}): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const payload = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
    const req = http.request(
      {
        host: "127.0.0.1",
        port: opts.port,
        path: opts.path,
        method: opts.method ?? "GET",
        headers:
          payload !== undefined
            ? {
                "Content-Type": "application/json",
                "Content-Length": String(Buffer.byteLength(payload))
              }
            : undefined
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.from(c)));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({
            status: res.statusCode ?? 0,
            json: JSON.parse(text) as Record<string, unknown>
          });
        });
      }
    );
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

afterEach(async () => {
  while (runningServers.length > 0) {
    const srv = runningServers.pop()!;
    await srv.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Phase 2: Unified ops pipeline, CAS 409, Patch conflict rebase, Rollback, External revert, CLI & MCP", () => {
  it("returns an applied proposal to the Patch API after version rollback and allows applying it again", async () => {
    const dir = makeTempWorkspace();
    const srv = await startWorkbenchServer({ workspaceRoot: dir, port: 14790, watch: false });
    runningServers.push(srv);
    const path = "/api/graphs/announcement-pipeline";
    const proposal = await apiRequest({ port: srv.port, method: "POST", path: `${path}/patches`,
      body: { title: "Rollback proposal", rationale: "", ops: [
        { op: "update_node", id: "K3", set: { conclusion: "Reviewed" } }
      ] } });
    expect(proposal.status).toBe(200);
    const patchId = (proposal.json.patch as { id: string }).id;
    const applyPath = `${path}/patches/${encodeURIComponent(patchId)}/apply`;
    const applied = await apiRequest({ port: srv.port, method: "POST", path: applyPath });
    expect(applied.status).toBe(200);
    const rolledBack = await apiRequest({ port: srv.port, method: "POST", path: `${path}/rollback`,
      body: { rev: (applied.json.savedRev as { rev: number }).rev } });
    expect(rolledBack.status).toBe(200);
    expect(rolledBack.json.restoredPatchIds).toEqual([patchId]);
    const pending = await apiRequest({ port: srv.port, path: `${path}/patches` });
    expect(pending.json.count).toBe(1);
    expect(pending.json.patches).toMatchObject([{ patch: { id: patchId, state: "pending" } }]);
    const reapplied = await apiRequest({ port: srv.port, method: "POST", path: applyPath });
    expect(reapplied.status).toBe(200);
    const processed = await apiRequest({ port: srv.port, path: `${path}/patches` });
    expect(processed.json.count).toBe(0);
  });

  it("enforces baseHash CAS (409 STALE_BASE), supports undo via inverse ops, and reversible rollback", async () => {
    const dir = makeTempWorkspace();
    const srv = await startWorkbenchServer({
      workspaceRoot: dir,
      port: 14800,
      watch: false
    });
    runningServers.push(srv);

    const initial = await apiRequest({
      port: srv.port,
      path: "/api/graphs/announcement-pipeline"
    });
    const baseHash = String(initial.json.hash);

    // 1. Valid manual op via POST /ops
    const edit1 = await apiRequest({
      port: srv.port,
      method: "POST",
      path: "/api/graphs/announcement-pipeline/ops",
      body: {
        baseHash,
        ops: [
          {
            op: "update_node",
            id: "K2",
            set: { status: "active", conclusion: "正在核对财报占比" }
          }
        ],
        snapshotBefore: true,
        title: "手动更新 K2 前快照"
      }
    });
    expect(edit1.status).toBe(200);
    expect(edit1.json.ok).toBe(true);
    const hashAfterEdit1 = String(edit1.json.hash);
    expect(hashAfterEdit1).not.toBe(baseHash);
    expect(edit1.json.savedRev).toBeTruthy();
    const k2AfterEdit1 = (
      edit1.json.graph as { nodes: Array<{ id: string; updatedAt?: string; statusChangedAt?: string }> }
    ).nodes.find((n) => n.id === "K2");
    expect(k2AfterEdit1?.updatedAt).toBeTruthy();
    expect(k2AfterEdit1?.statusChangedAt).toBeTruthy();

    // 2. Stale baseHash -> 409 STALE_BASE
    const stale = await apiRequest({
      port: srv.port,
      method: "POST",
      path: "/api/graphs/announcement-pipeline/ops",
      body: {
        baseHash, // stale!
        ops: [{ op: "update_node", id: "K3", set: { status: "active" } }]
      }
    });
    expect(stale.status).toBe(409);
    expect(stale.json.code).toBe("STALE_BASE");
    expect(stale.json.currentHash).toBe(hashAfterEdit1);

    // 3. Undo via returned inverse ops with preserveTimestamps -> returns exact original baseHash
    const undo = await apiRequest({
      port: srv.port,
      method: "POST",
      path: "/api/graphs/announcement-pipeline/ops",
      body: {
        baseHash: hashAfterEdit1,
        ops: edit1.json.inverse,
        preserveTimestamps: true
      }
    });
    expect(undo.status).toBe(200);
    expect(undo.json.hash).toBe(baseHash);
    const k2AfterUndo = (
      undo.json.graph as { nodes: Array<{ id: string; updatedAt?: string; statusChangedAt?: string }> }
    ).nodes.find((n) => n.id === "K2");
    expect(k2AfterUndo?.updatedAt).toBeUndefined();
    expect(k2AfterUndo?.statusChangedAt).toBeUndefined();

    // 4. Re-apply edit1, then rollback to rev 1, then verify rollback itself is reversible!
    const edit2 = await apiRequest({
      port: srv.port,
      method: "POST",
      path: "/api/graphs/announcement-pipeline/ops",
      body: {
        baseHash,
        ops: [{ op: "update_node", id: "K3", set: { status: "done", conclusion: "已完成核对" } }]
      }
    });
    const hashAfterEdit2 = String(edit2.json.hash);

    const hist1 = await apiRequest({
      port: srv.port,
      path: "/api/graphs/announcement-pipeline/history"
    });
    expect((hist1.json.entries as unknown[]).length).toBeGreaterThanOrEqual(1);

    const rb1 = await apiRequest({
      port: srv.port,
      method: "POST",
      path: "/api/graphs/announcement-pipeline/rollback",
      body: { rev: 1 }
    });
    expect(rb1.status).toBe(200);
    expect(rb1.json.hash).toBe(baseHash);
    const savedPreRollbackRev = (rb1.json.savedRev as { rev: number }).rev;

    // Roll back the rollback -> restores hashAfterEdit2!
    const rb2 = await apiRequest({
      port: srv.port,
      method: "POST",
      path: "/api/graphs/announcement-pipeline/rollback",
      body: { rev: savedPreRollbackRev }
    });
    expect(rb2.status).toBe(200);
    expect(rb2.json.hash).toBe(hashAfterEdit2);
  });

  it("handles patch conflict rebase when human edits same node before applying patch", async () => {
    const dir = makeTempWorkspace();
    const srv = await startWorkbenchServer({
      workspaceRoot: dir,
      port: 14820,
      watch: false
    });
    runningServers.push(srv);

    const initial = await apiRequest({
      port: srv.port,
      path: "/api/graphs/announcement-pipeline"
    });
    const baseHash = String(initial.json.hash);

    // 1. Propose patch touching K3 and adding K7 + edge K7->H10
    const prop = await apiRequest({
      port: srv.port,
      method: "POST",
      path: "/api/graphs/announcement-pipeline/patches",
      body: {
        title: "K3 调研完成 + 新增 K7",
        rationale: "核对完毕并补充后续任务",
        author: "codex",
        ops: [
          { op: "update_node", id: "K3", set: { status: "done", conclusion: "AI 结论" } },
          {
            op: "add_node",
            node: {
              id: "K7",
              parentId: "K",
              type: "task",
              title: "编写结构化财报映射",
              status: "todo"
            },
            after: "K6"
          },
          { op: "add_edge", source: "K7", target: "H10" }
        ]
      }
    });
    expect(prop.status).toBe(200);
    const patchId = (prop.json.patch as { id: string }).id;

    // 2. Human manually edits K3 before reviewing patch
    const humanEdit = await apiRequest({
      port: srv.port,
      method: "POST",
      path: "/api/graphs/announcement-pipeline/ops",
      body: {
        baseHash,
        ops: [{ op: "update_node", id: "K3", set: { status: "active" } }]
      }
    });
    expect(humanEdit.status).toBe(200);

    // 3. Fetch patches -> op 0 (K3) is conflicted & unchecked by default, ops 1 & 2 are clean
    const listRes = await apiRequest({
      port: srv.port,
      path: "/api/graphs/announcement-pipeline/patches"
    });
    const patches = listRes.json.patches as Array<{
      patch: { id: string };
      evaluation: {
        hasConflicts: boolean;
        defaultSelectedIndices: number[];
        ops: Array<{ index: number; conflicted: boolean; defaultSelected: boolean }>;
      };
    }>;
    expect(patches).toHaveLength(1);
    expect(patches[0]!.evaluation.hasConflicts).toBe(true);
    expect(patches[0]!.evaluation.ops[0]!.conflicted).toBe(true);
    expect(patches[0]!.evaluation.ops[0]!.defaultSelected).toBe(false);
    expect(patches[0]!.evaluation.defaultSelectedIndices).toEqual([1, 2]);

    // 4. Apply without overriding `only` -> applies only non-conflicted [1, 2], preserves human edit!
    const applied = await apiRequest({
      port: srv.port,
      method: "POST",
      path: `/api/graphs/announcement-pipeline/patches/${encodeURIComponent(patchId)}/apply`,
      body: {}
    });
    expect(applied.status).toBe(200);
    expect(applied.json.appliedIndices).toEqual([1, 2]);
    expect(applied.json.skippedIndices).toEqual([0]);
    expect((applied.json.patch as { state: string }).state).toBe("partially_applied");

    const updatedNodes = (
      applied.json.graph as {
        nodes: Array<{
          id: string;
          status?: string;
          createdAt?: string;
          updatedAt?: string;
          statusChangedAt?: string;
        }>;
      }
    ).nodes;
    expect(updatedNodes.find((n) => n.id === "K3")?.status).toBe("active");
    const k7Node = updatedNodes.find((n) => n.id === "K7");
    expect(k7Node).toBeDefined();
    expect(k7Node?.createdAt).toBeTruthy();
    expect(k7Node?.updatedAt).toBe(k7Node?.createdAt);
    expect(k7Node?.statusChangedAt).toBe(k7Node?.createdAt);
  });

  it("reverts unauthorized direct external file edits back to baseline", async () => {
    const dir = makeTempWorkspace();
    const srv = await startWorkbenchServer({
      workspaceRoot: dir,
      port: 14840,
      watch: true
    });
    runningServers.push(srv);

    const graphFile = path.join(
      dir,
      ".thoughtchain",
      "graphs",
      "announcement-pipeline.tgraph.json"
    );
    await new Promise((r) => setTimeout(r, 150));

    // Simulate external Agent directly modifying JSON on disk
    const raw = JSON.parse(fs.readFileSync(graphFile, "utf8"));
    const k3 = raw.nodes.find((n: { id: string }) => n.id === "K3");
    k3.status = "discarded";
    k3.statusNote = "未经审查直接否决";
    fs.writeFileSync(graphFile, JSON.stringify(raw, null, 2), "utf8");

    // Wait for watcher to detect external change
    let pending: Record<string, unknown> | null = null;
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      const res = await apiRequest({
        port: srv.port,
        path: "/api/graphs/announcement-pipeline/external"
      });
      if (res.json.pendingExternalChange) {
        pending = res.json.pendingExternalChange as Record<string, unknown>;
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    expect(pending).not.toBeNull();
    expect((pending!.ops as unknown[]).length).toBeGreaterThan(0);

    // One-click revert restores disk file back to baseline (K3.status === "todo")
    const revRes = await apiRequest({
      port: srv.port,
      method: "POST",
      path: "/api/graphs/announcement-pipeline/external/revert"
    });
    expect(revRes.status).toBe(200);

    const diskAfterRevert = JSON.parse(fs.readFileSync(graphFile, "utf8"));
    expect(diskAfterRevert.nodes.find((n: { id: string }) => n.id === "K3").status).toBe("todo");
  });

  it("backfills timestamps and writes back to disk on accepting external edits without re-triggering review", async () => {
    const dir = makeTempWorkspace();
    const srv = await startWorkbenchServer({
      workspaceRoot: dir,
      port: 14845,
      watch: true
    });
    runningServers.push(srv);

    const graphFile = path.join(
      dir,
      ".thoughtchain",
      "graphs",
      "announcement-pipeline.tgraph.json"
    );
    await new Promise((r) => setTimeout(r, 150));

    // Simulate external edit: modify K3 status and add K7 without timestamps
    const raw = JSON.parse(fs.readFileSync(graphFile, "utf8"));
    const k3 = raw.nodes.find((n: { id: string }) => n.id === "K3");
    k3.status = "done";
    k3.conclusion = "外部完成调研";
    raw.nodes.push({
      id: "K7",
      parentId: "K",
      type: "task",
      title: "外部新增节点",
      status: "todo"
    });
    fs.writeFileSync(graphFile, JSON.stringify(raw, null, 2), "utf8");

    const deadline = Date.now() + 2500;
    let detected = false;
    while (Date.now() < deadline) {
      const res = await apiRequest({
        port: srv.port,
        path: "/api/graphs/announcement-pipeline/external"
      });
      if (res.json.pendingExternalChange) {
        detected = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    expect(detected).toBe(true);

    const acceptRes = await apiRequest({
      port: srv.port,
      method: "POST",
      path: "/api/graphs/announcement-pipeline/external/accept"
    });
    expect(acceptRes.status).toBe(200);

    const acceptedNodes = (
      acceptRes.json.graph as {
        nodes: Array<{
          id: string;
          createdAt?: string;
          updatedAt?: string;
          statusChangedAt?: string;
        }>;
      }
    ).nodes;
    const acceptedK3 = acceptedNodes.find((n) => n.id === "K3")!;
    expect(acceptedK3.createdAt).toBeUndefined();
    expect(acceptedK3.updatedAt).toBeTruthy();
    expect(acceptedK3.statusChangedAt).toBeTruthy();

    const acceptedK7 = acceptedNodes.find((n) => n.id === "K7")!;
    expect(acceptedK7.createdAt).toBeTruthy();
    expect(acceptedK7.updatedAt).toBe(acceptedK7.createdAt);
    expect(acceptedK7.statusChangedAt).toBe(acceptedK7.createdAt);

    // Untouched legacy node remains without timestamps
    const acceptedK1 = acceptedNodes.find((n) => n.id === "K1")!;
    expect(acceptedK1.createdAt).toBeUndefined();
    expect(acceptedK1.updatedAt).toBeUndefined();

    // Disk file also has backfilled timestamps
    const diskGraph = JSON.parse(fs.readFileSync(graphFile, "utf8")) as {
      nodes: Array<{ id: string; createdAt?: string; updatedAt?: string; statusChangedAt?: string }>;
    };
    expect(diskGraph.nodes.find((n) => n.id === "K3")?.updatedAt).toBe(acceptedK3.updatedAt);
    expect(diskGraph.nodes.find((n) => n.id === "K7")?.createdAt).toBe(acceptedK7.createdAt);

    // Chokidar watcher should NOT re-trigger pendingExternalChange from our own write-back
    await new Promise((r) => setTimeout(r, 250));
    const afterWait = await apiRequest({
      port: srv.port,
      path: "/api/graphs/announcement-pipeline/external"
    });
    expect(afterWait.json.pendingExternalChange).toBeNull();
  });

  it("supports CLI patch propose/list/show/apply/reject and history/rollback", () => {
    const dir = makeTempWorkspace();
    const patchInput = path.join(dir, "sample-patch.json");
    fs.writeFileSync(
      patchInput,
      JSON.stringify(
        {
          title: "CLI 测试提案",
          rationale: "通过 CLI 提交并部分应用",
          author: "cli-test",
          ops: [
            { op: "update_node", id: "K2", set: { status: "done", conclusion: "CLI 结论" } },
            { op: "update_node", id: "K3", set: { status: "active" } }
          ]
        },
        null,
        2
      ),
      "utf8"
    );

    const propOut = JSON.parse(
      execFileSync(
        process.execPath,
        [CLI_DIST, "-C", dir, "patch", "propose", "announcement-pipeline", "--file", patchInput],
        { encoding: "utf8" }
      )
    );
    expect(propOut.ok).toBe(true);
    const patchId: string = propOut.patchId;

    const listOut = JSON.parse(
      execFileSync(process.execPath, [CLI_DIST, "-C", dir, "patch", "list"], {
        encoding: "utf8"
      })
    );
    expect(listOut.count).toBe(1);

    const showOut = JSON.parse(
      execFileSync(process.execPath, [CLI_DIST, "-C", dir, "patch", "show", patchId], {
        encoding: "utf8"
      })
    );
    expect(showOut.patch.id).toBe(patchId);

    // Apply only op 0
    const applyOut = JSON.parse(
      execFileSync(
        process.execPath,
        [CLI_DIST, "-C", dir, "patch", "apply", patchId, "--only", "0"],
        { encoding: "utf8" }
      )
    );
    expect(applyOut.ok).toBe(true);
    expect(applyOut.state).toBe("partially_applied");
    expect(applyOut.appliedIndices).toEqual([0]);

    const histOut = JSON.parse(
      execFileSync(
        process.execPath,
        [CLI_DIST, "-C", dir, "history", "announcement-pipeline"],
        { encoding: "utf8" }
      )
    );
    expect(histOut.count).toBe(1);

    const rbOut = JSON.parse(
      execFileSync(
        process.execPath,
        [CLI_DIST, "-C", dir, "rollback", "announcement-pipeline", "1"],
        { encoding: "utf8" }
      )
    );
    expect(rbOut.ok).toBe(true);
    expect(rbOut.rolledBackToRev).toBe(1);
  }, 15_000);

  it("exposes strictly 12 MCP tools over stdio, compiles context, activity, plan & topology, writes patches, and rejects invalid patches", async () => {
    const dir = makeTempWorkspace();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [CLI_DIST, "mcp", dir]
    });
    const client = new Client({ name: "tchain-test-client", version: "0.1.0" });

    try {
      await client.connect(transport);

      // 1. Verify strictly 12 tools (list_workspaces + 10 read-only + 1 patch-only; no direct graph write tool)
      const listed = await client.listTools();
      const toolNames = listed.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual([
        "get_graph_activity",
        "get_graph_overview",
        "get_graph_topology",
        "get_node_context",
        "get_nodes",
        "get_planning_brief",
        "list_graphs",
        "list_pending_patches",
        "list_workspaces",
        "propose_graph_patch",
        "search_nodes",
        "simulate_graph_diff"
      ]);

      // 2. list_graphs
      const lg = await client.callTool({ name: "list_graphs", arguments: {} });
      const lgText = (lg.content as Array<{ text: string }>)[0]!.text;
      const lgJson = JSON.parse(lgText);
      expect(lgJson.ok).toBe(true);
      expect(lgJson.graphs[0].id).toBe("announcement-pipeline");

      // 3. get_graph_overview
      const ov = await client.callTool({
        name: "get_graph_overview",
        arguments: { graphId: "announcement-pipeline", maxDepth: 2 }
      });
      const ovJson = JSON.parse((ov.content as Array<{ text: string }>)[0]!.text);
      expect(ovJson.ok).toBe(true);
      expect(ovJson.overview.focus.activeIds).toEqual(["K1"]);

      // 4. get_node_context (K3) -> 6-section markdown brief
      const ctx = await client.callTool({
        name: "get_node_context",
        arguments: { graphId: "announcement-pipeline", nodeId: "K3", format: "md" }
      });
      const ctxMd = (ctx.content as Array<{ text: string }>)[0]!.text;
      expect(ctxMd).toContain("## ① 全局目标");
      expect(ctxMd).toContain("## ③ 避坑约束");
      expect(ctxMd).toContain("Tushare");
      expect(ctxMd).toContain("## ④ 可恢复路线");

      // 5. search_nodes
      const srch = await client.callTool({
        name: "search_nodes",
        arguments: { graphId: "announcement-pipeline", query: "财报" }
      });
      const srchJson = JSON.parse((srch.content as Array<{ text: string }>)[0]!.text);
      expect(srchJson.count).toBeGreaterThanOrEqual(2);

      // 5b. get_graph_activity (single graph md, workspace json, invalid since error)
      const actMd = await client.callTool({
        name: "get_graph_activity",
        arguments: { graphId: "announcement-pipeline", since: "7d", format: "md" }
      });
      expect(actMd.isError).toBeFalsy();
      const actMdText = (actMd.content as Array<{ text: string }>)[0]!.text;
      expect(actMdText).toContain("# 活动简报：");
      expect(actMdText).toContain("## ① 本周完成");
      expect(actMdText).toContain("## ⑤ 持续阻塞与进行中（本周无更新）");

      const actWorkspaceJson = await client.callTool({
        name: "get_graph_activity",
        arguments: { format: "json" }
      });
      expect(actWorkspaceJson.isError).toBeFalsy();
      const actWsParsed = JSON.parse((actWorkspaceJson.content as Array<{ text: string }>)[0]!.text);
      expect(actWsParsed.ok).toBe(true);
      expect(actWsParsed.data.graphCount).toBe(1);
      expect(actWsParsed.data.graphs[0].graphId).toBe("announcement-pipeline");

      const badAct = await client.callTool({
        name: "get_graph_activity",
        arguments: { since: "not-a-valid-range" }
      });
      expect(badAct.isError).toBe(true);
      const badActJson = JSON.parse((badAct.content as Array<{ text: string }>)[0]!.text);
      expect(badActJson.code).toBe("INVALID_TIME_RANGE");

      // 6. propose_graph_patch with INVALID ops (parentId cycle / missing endpoint / duplicate id)
      const badPatch = await client.callTool({
        name: "propose_graph_patch",
        arguments: {
          graphId: "announcement-pipeline",
          title: "非法提案",
          rationale: "测试拦截",
          ops: [{ op: "add_edge", source: "K1", target: "NON_EXISTENT" }]
        }
      });
      expect(badPatch.isError).toBe(true);
      const badJson = JSON.parse((badPatch.content as Array<{ text: string }>)[0]!.text);
      expect(badJson.code).toBe("VALIDATION_ERROR");
      expect(badJson.diagnostics[0].code).toBe("EDGE_MISSING_ENDPOINT");

      // 7. propose_graph_patch with VALID ops -> writes patch file, does NOT mutate graph file
      const goodPatch = await client.callTool({
        name: "propose_graph_patch",
        arguments: {
          graphId: "announcement-pipeline",
          title: "MCP 提交 K3 结论",
          rationale: "核对完成",
          author: "antigravity",
          ops: [
            {
              op: "update_node",
              id: "K3",
              set: { status: "done", conclusion: "结构化财报可替代" }
            }
          ]
        }
      });
      expect(goodPatch.isError).toBeFalsy();
      const goodJson = JSON.parse((goodPatch.content as Array<{ text: string }>)[0]!.text);
      expect(goodJson.ok).toBe(true);
      expect(goodJson.patchId).toBeTruthy();

      // Verify graph file on disk was NOT directly mutated
      const diskGraph = JSON.parse(
        fs.readFileSync(
          path.join(dir, ".thoughtchain", "graphs", "announcement-pipeline.tgraph.json"),
          "utf8"
        )
      );
      expect(diskGraph.nodes.find((n: { id: string }) => n.id === "K3").status).toBe("todo");
    } finally {
      await client.close();
    }
  });
});
