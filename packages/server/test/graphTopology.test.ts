import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import { startWorkbenchServer, type RunningServer } from "../src/server.js";
import { initWorkspace } from "../src/workspace.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.resolve(HERE, "../../../fixtures/announcement-pipeline.tgraph.json");
const CLI_DIST = path.resolve(HERE, "../dist/cli.js");

const tempDirs: string[] = [];
const runningServers: RunningServer[] = [];

function makeTempWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tchain-topology-"));
  tempDirs.push(dir);
  initWorkspace(dir);
  fs.copyFileSync(
    FIXTURE,
    path.join(dir, ".thoughtchain", "graphs", "announcement-pipeline.tgraph.json")
  );
  const sampleGraph = {
    schemaVersion: 1,
    id: "exec-audit-demo",
    title: "执行流审查示例图",
    nodes: [
      {
        id: "G",
        type: "goal",
        title: "完成替代迁移",
        status: "active",
        attachments: [{ path: "docs/design.md", title: "设计说明", note: "关键约束" }]
      },
      { id: "M_A", parentId: "G", type: "task", title: "模块 A 兼容层" },
      { id: "A1", parentId: "M_A", type: "task", title: "配置定义", status: "active" },
      { id: "A2", parentId: "M_A", type: "task", title: "模型适配", status: "todo" },
      { id: "A3", parentId: "M_A", type: "task", title: "主链路切换", status: "todo" },
      { id: "A4", parentId: "M_A", type: "task", title: "兼容回归", status: "todo" },
      { id: "M_B", parentId: "G", type: "task", title: "模块 B 采集" },
      { id: "B1", parentId: "M_B", type: "task", title: "出口网关", status: "todo" },
      { id: "B2", parentId: "M_B", type: "task", title: "列表抓取", status: "todo" },
      { id: "B3", parentId: "M_B", type: "task", title: "采集联调", status: "todo" },
      { id: "M_DONE", parentId: "G", type: "milestone", title: "端到端验收", status: "todo" }
    ],
    edges: [
      { source: "A1", target: "A2", kind: "flow" },
      { source: "A2", target: "A3", kind: "flow" },
      { source: "A3", target: "A4", kind: "flow" },
      { source: "B1", target: "A3", kind: "depends_on" },
      { source: "B1", target: "B3", kind: "flow" },
      { source: "B2", target: "B3", kind: "flow" },
      { source: "A4", target: "M_DONE", kind: "flow" },
      { source: "B3", target: "M_DONE", kind: "flow" }
    ]
  };
  fs.writeFileSync(
    path.join(dir, ".thoughtchain", "graphs", "exec-audit-demo.tgraph.json"),
    `${JSON.stringify(sampleGraph, null, 2)}\n`,
    "utf8"
  );
  return dir;
}

afterEach(async () => {
  for (const s of runningServers.splice(0)) {
    await s.close();
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Execution flow audit & topology integration (MCP, CLI, HTTP cleanup)", () => {
  it("exposes get_graph_topology, simulate_graph_diff, audit_execution_flow, CLI topology, and removes legacy decoupling routes", async () => {
    const dir = makeTempWorkspace();
    const graphFile = path.join(dir, ".thoughtchain", "graphs", "exec-audit-demo.tgraph.json");
    const graphBefore = fs.readFileSync(graphFile, "utf8");

    const srv = await startWorkbenchServer({
      workspaceRoot: dir,
      port: 4735,
      watch: false
    });
    runningServers.push(srv);
    const baseUrl = srv.url.replace(/\/+$/, "");

    // 1. Legacy decoupling HTTP routes must return 404 (E07)
    const legacyWs = await fetch(`${baseUrl}/api/decoupling-brief`);
    expect(legacyWs.status).toBe(404);
    const legacyGraph = await fetch(`${baseUrl}/api/graphs/exec-audit-demo/decoupling-brief`);
    expect(legacyGraph.status).toBe(404);

    // 2. MCP StreamableHTTP: 12 tools, updated instructions, new tools & prompt
    const client = new Client({ name: "topology-audit-test", version: "0.1.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));
    try {
      const instructions = client.getInstructions() ?? "";
      expect(instructions).toContain("get_graph_topology");
      expect(instructions).toContain("simulate_graph_diff");
      expect(instructions).not.toContain("get_decoupling_brief");

      const tools = await client.listTools();
      const toolNames = tools.tools.map((t) => t.name).sort();
      expect(toolNames).toHaveLength(12);
      expect(toolNames).toContain("get_graph_topology");
      expect(toolNames).toContain("simulate_graph_diff");
      expect(toolNames).not.toContain("get_decoupling_brief");

      // 2a. get_graph_topology (md & json)
      const topoMd = await client.callTool({
        name: "get_graph_topology",
        arguments: { graphId: "exec-audit-demo" }
      });
      expect(topoMd.isError).toBeFalsy();
      const topoMdText = (topoMd.content as Array<{ text: string }>)[0]!.text;
      expect(topoMdText).toContain("# 图谱拓扑快照：执行流审查示例图");
      expect(topoMdText).toContain("`B1`（出口网关");
      expect(topoMdText).toContain("`A3`（主链路切换");
      expect(topoMdText).toContain("docs/design.md");
      expect(topoMdText).not.toContain("拥堵度");
      expect(topoMdText).not.toContain("单点门神");
      expect(topoMdText).not.toContain("implementation_link");

      const topoJson = await client.callTool({
        name: "get_graph_topology",
        arguments: { graphId: "exec-audit-demo", nodeId: "M_A", format: "json" }
      });
      expect(topoJson.isError).toBeFalsy();
      const parsedTopo = JSON.parse((topoJson.content as Array<{ text: string }>)[0]!.text);
      expect(parsedTopo.ok).toBe(true);
      expect(parsedTopo.data.scope).toEqual({ nodeId: "M_A", title: "模块 A 兼容层" });
      expect(parsedTopo.data.externalBlockers.map((b: { id: string }) => b.id)).toEqual(["B1"]);

      // Missing nodeId returns structured NODE_NOT_FOUND error
      const badNode = await client.callTool({
        name: "get_graph_topology",
        arguments: { graphId: "exec-audit-demo", nodeId: "NO_SUCH" }
      });
      expect(badNode.isError).toBe(true);
      expect(JSON.parse((badNode.content as Array<{ text: string }>)[0]!.text).code).toBe(
        "NODE_NOT_FOUND"
      );

      // 2b. simulate_graph_diff (add hidden edge, dangling check, cycle rejection, zero disk mutation)
      const simAdd = await client.callTool({
        name: "simulate_graph_diff",
        arguments: {
          graphId: "exec-audit-demo",
          ops: [{ op: "add_edge", source: "B1", target: "B2", kind: "depends_on" }]
        }
      });
      expect(simAdd.isError).toBeFalsy();
      const simAddData = JSON.parse((simAdd.content as Array<{ text: string }>)[0]!.text);
      expect(simAddData.ok).toBe(true);
      expect(simAddData.validDag).toBe(true);
      expect(simAddData.danglingNodes).toEqual([]);
      expect(simAddData.wavesBeforeAfter.noLongerLaunchable.map((n: { id: string }) => n.id)).toEqual([
        "B2"
      ]);

      const simDangling = await client.callTool({
        name: "simulate_graph_diff",
        arguments: {
          graphId: "exec-audit-demo",
          ops: [{ op: "remove_edge", source: "A2", target: "A3" }]
        }
      });
      const simDanglingData = JSON.parse((simDangling.content as Array<{ text: string }>)[0]!.text);
      expect(simDanglingData.ok).toBe(true);
      expect(simDanglingData.danglingNodes).toEqual([
        expect.objectContaining({ id: "A2", reason: "lost_all_downstream" })
      ]);

      const simCycle = await client.callTool({
        name: "simulate_graph_diff",
        arguments: {
          graphId: "exec-audit-demo",
          ops: [{ op: "add_edge", source: "A4", target: "A1", kind: "flow" }]
        }
      });
      const simCycleData = JSON.parse((simCycle.content as Array<{ text: string }>)[0]!.text);
      expect(simCycleData.ok).toBe(false);
      expect(simCycleData.validDag).toBe(false);
      expect(simCycleData.errors.some((e: { code: string }) => e.code === "DAG_CYCLE")).toBe(true);

      // Zero disk mutations and zero patches created by simulation
      expect(fs.readFileSync(graphFile, "utf8")).toBe(graphBefore);
      const pending = await client.callTool({ name: "list_pending_patches", arguments: {} });
      expect(JSON.parse((pending.content as Array<{ text: string }>)[0]!.text).count).toBe(0);

      // 2c. Prompts: audit_execution_flow exists, decouple_tasks removed
      const prompts = await client.listPrompts();
      const promptNames = prompts.prompts.map((p) => p.name);
      expect(promptNames).toContain("audit_execution_flow");
      expect(promptNames).not.toContain("decouple_tasks");

      const promptMsg = await client.getPrompt({
        name: "audit_execution_flow",
        arguments: { graphId: "exec-audit-demo", context: "2 个并发 Agent，偏向薄代码先落盘" }
      });
      const promptJson = JSON.stringify(promptMsg.messages);
      expect(promptJson).toContain("get_graph_topology");
      expect(promptJson).toContain("simulate_graph_diff");
      expect(promptJson).toContain("propose_graph_patch");
      expect(promptJson).toContain("2 个并发 Agent，偏向薄代码先落盘");
    } finally {
      await client.close();
    }

    // 3. CLI `tchain topology <graph>` and removal of `decouple-brief`
    if (fs.existsSync(CLI_DIST)) {
      const cliMd = execFileSync(
        process.execPath,
        [CLI_DIST, "-C", dir, "topology", "exec-audit-demo"],
        { encoding: "utf8" }
      );
      expect(cliMd).toContain("# 图谱拓扑快照：执行流审查示例图");
      expect(cliMd).toContain("docs/design.md");

      const cliJson = execFileSync(
        process.execPath,
        [CLI_DIST, "-C", dir, "topology", "exec-audit-demo", "-n", "M_A", "-f", "json"],
        { encoding: "utf8" }
      );
      const parsedCli = JSON.parse(cliJson) as {
        graphId: string;
        scope?: { nodeId: string };
      };
      expect(parsedCli.graphId).toBe("exec-audit-demo");
      expect(parsedCli.scope?.nodeId).toBe("M_A");

      const removedCmd = spawnSync(
        process.execPath,
        [CLI_DIST, "-C", dir, "decouple-brief", "exec-audit-demo"],
        { encoding: "utf8" }
      );
      expect(removedCmd.status).not.toBe(0);
    }
  });
});
