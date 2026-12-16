import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tchain-decouple-brief-"));
  tempDirs.push(dir);
  initWorkspace(dir);
  fs.copyFileSync(
    FIXTURE,
    path.join(dir, ".thoughtchain", "graphs", "announcement-pipeline.tgraph.json")
  );
  // Add a second tightly serial graph + one broken json to verify workspace sorting & fault tolerance
  const serialGraph = {
    schemaVersion: 1,
    id: "serial-crawl",
    title: "串行爬虫示例",
    nodes: [
      { id: "G", type: "goal", title: "完成爬虫替换", status: "active" },
      { id: "S1", parentId: "G", type: "task", title: "选型代理", status: "todo" },
      { id: "S2", parentId: "G", type: "task", title: "采购试用", status: "todo" },
      { id: "S3", parentId: "G", type: "task", title: "代理冒烟", status: "todo" },
      { id: "S4", parentId: "G", type: "task", title: "传输层开发", status: "todo" },
      { id: "S5", parentId: "G", type: "task", title: "适配器开发", status: "todo" },
      { id: "S6", parentId: "G", type: "task", title: "离线回归测试", status: "todo" },
      { id: "S7", parentId: "G", type: "task", title: "真实验收冒烟", status: "todo" },
      { id: "S8", parentId: "G", type: "milestone", title: "主流程验收", status: "todo" }
    ],
    edges: [
      { source: "S1", target: "S2", kind: "flow" },
      { source: "S2", target: "S3", kind: "flow" },
      { source: "S3", target: "S4", kind: "flow" },
      { source: "S4", target: "S5", kind: "flow" },
      { source: "S5", target: "S6", kind: "flow" },
      { source: "S6", target: "S7", kind: "flow" },
      { source: "S7", target: "S8", kind: "flow" }
    ]
  };
  fs.writeFileSync(
    path.join(dir, ".thoughtchain", "graphs", "serial-crawl.tgraph.json"),
    `${JSON.stringify(serialGraph, null, 2)}\n`,
    "utf8"
  );
  fs.writeFileSync(
    path.join(dir, ".thoughtchain", "graphs", "broken.tgraph.json"),
    "{ not valid json",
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

describe("Task decoupling brief integration (HTTP, MCP, CLI)", () => {
  it("serves workspace & single-graph decoupling HTTP APIs, MCP tool/prompt, and CLI", async () => {
    const dir = makeTempWorkspace();
    // Create an optional playbook doc for serial-crawl to confirm optional reference notice
    const planAbs = path.join(dir, ".thoughtchain", "plans", "serial-crawl.md");
    fs.mkdirSync(path.dirname(planAbs), { recursive: true });
    fs.writeFileSync(planAbs, "# 执行排期剧本\n", "utf8");

    const srv = await startWorkbenchServer({
      workspaceRoot: dir,
      port: 4730,
      watch: false
    });
    runningServers.push(srv);
    const baseUrl = srv.url.replace(/\/+$/, "");

    // 1. HTTP workspace scan
    const wsRes = (await (await fetch(`${baseUrl}/api/decoupling-brief`)).json()) as {
      ok: boolean;
      format: string;
      text: string;
      data: {
        graphCount: number;
        graphs: Array<{ graphId: string; congestionLevel: string }>;
        skippedGraphs: Array<{ file: string }>;
      };
    };
    expect(wsRes.ok).toBe(true);
    expect(wsRes.format).toBe("md");
    expect(wsRes.data.graphCount).toBe(2);
    expect(wsRes.data.graphs[0]?.graphId).toBe("serial-crawl");
    expect(wsRes.data.graphs[0]?.congestionLevel).toBe("high");
    expect(wsRes.data.skippedGraphs).toHaveLength(1);
    expect(wsRes.text).toContain("工作区解耦拥堵扫描");

    // 2. HTTP single-graph brief + error handling
    const singleRes = (await (
      await fetch(`${baseUrl}/api/graphs/serial-crawl/decoupling-brief?topEdges=3`)
    ).json()) as {
      ok: boolean;
      text: string;
      data: {
        summary: { maxCriticalPathLength: number; congestionLevel: string };
        bottleneckEdges: Array<{ source: string; target: string }>;
        planDoc?: { exists: boolean; path: string };
      };
    };
    expect(singleRes.ok).toBe(true);
    expect(singleRes.data.summary.maxCriticalPathLength).toBe(8);
    expect(singleRes.data.summary.congestionLevel).toBe("high");
    expect(singleRes.data.bottleneckEdges.length).toBeLessThanOrEqual(3);
    expect(singleRes.data.planDoc?.exists).toBe(true);
    expect(singleRes.text).toContain("既有执行剧本（可选参考）");
    expect(singleRes.text).toContain("## ⑦ 任务与架构解耦自审与两阶段提案规约");

    const badTopEdges = await fetch(
      `${baseUrl}/api/graphs/serial-crawl/decoupling-brief?topEdges=99`
    );
    expect(badTopEdges.status).toBe(400);

    const badNode = await fetch(
      `${baseUrl}/api/graphs/serial-crawl/decoupling-brief?nodeId=NO_SUCH`
    );
    expect(badNode.status).toBe(400);
    expect(((await badNode.json()) as { code: string }).code).toBe("NODE_NOT_FOUND");

    // 3. MCP StreamableHTTP: tool discovery, instructions, workspace & single calls, prompt
    const client = new Client({ name: "decouple-test", version: "0.1.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));
    try {
      expect(client.getInstructions()).toContain("get_decoupling_brief");
      expect(client.getInstructions()).toContain("flowchart LR");

      const tools = await client.listTools();
      expect(tools.tools.some((t) => t.name === "get_decoupling_brief")).toBe(true);
      expect(tools.tools.length).toBe(11);

      const mcpWs = await client.callTool({
        name: "get_decoupling_brief",
        arguments: {}
      });
      expect(mcpWs.isError).toBeFalsy();
      const mcpWsText = (mcpWs.content as Array<{ text: string }>)[0]!.text;
      expect(mcpWsText).toContain("serial-crawl");
      expect(mcpWsText).toContain("broken.tgraph.json");

      const mcpSingleJson = await client.callTool({
        name: "get_decoupling_brief",
        arguments: { graphId: "serial-crawl", format: "json", includeGuide: false, topEdges: 2 }
      });
      expect(mcpSingleJson.isError).toBeFalsy();
      const parsed = JSON.parse((mcpSingleJson.content as Array<{ text: string }>)[0]!.text);
      expect(parsed.ok).toBe(true);
      expect(parsed.data.graphId).toBe("serial-crawl");
      expect(parsed.data.bottleneckEdges.length).toBeLessThanOrEqual(2);

      const prompts = await client.listPrompts();
      expect(prompts.prompts.some((p) => p.name === "decouple_tasks")).toBe(true);
      const promptMsg = await client.getPrompt({
        name: "decouple_tasks",
        arguments: { graphId: "serial-crawl", objective: "拆出多 Agent 并行线" }
      });
      expect(JSON.stringify(promptMsg.messages)).toContain("get_decoupling_brief");
      expect(JSON.stringify(promptMsg.messages)).toContain("拆出多 Agent 并行线");
      expect(JSON.stringify(promptMsg.messages)).toContain("flowchart LR");
      expect(JSON.stringify(promptMsg.messages)).toContain("严禁在用户明确同意前直接调用");
    } finally {
      await client.close();
    }

    // 4. CLI decouple-brief (workspace & single-graph)
    if (fs.existsSync(CLI_DIST)) {
      const cliWsJson = execFileSync(
        process.execPath,
        [CLI_DIST, "-C", dir, "decouple-brief", "--format", "json"],
        { encoding: "utf8" }
      );
      const wsParsed = JSON.parse(cliWsJson) as {
        graphCount: number;
        graphs: Array<{ graphId: string }>;
      };
      expect(wsParsed.graphCount).toBe(2);
      expect(wsParsed.graphs[0]?.graphId).toBe("serial-crawl");

      const cliSingleMd = execFileSync(
        process.execPath,
        [CLI_DIST, "-C", dir, "decouple-brief", "serial-crawl", "--no-guide", "--top-edges", "2"],
        { encoding: "utf8" }
      );
      expect(cliSingleMd).toContain("# 解耦诊断素材：串行爬虫示例");
      expect(cliSingleMd).not.toContain("## ⑦ 任务与架构解耦自审与两阶段提案规约");
    }
  });
});
