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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tchain-plan-brief-"));
  tempDirs.push(dir);
  initWorkspace(dir);
  fs.copyFileSync(
    FIXTURE,
    path.join(dir, ".thoughtchain", "graphs", "announcement-pipeline.tgraph.json")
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

describe("Execution plan brief & playbook integration (HTTP, MCP, SSE, CLI)", () => {
  it("serves plan-brief HTTP API, tracks .thoughtchain/plans/<id>.md via SSE without touching graph, and exposes MCP tool + prompt", async () => {
    const dir = makeTempWorkspace();
    // Ensure .gitignore does NOT ignore plans/ (Option B: tracked with Git)
    const gitignoreText = fs.readFileSync(path.join(dir, ".thoughtchain", ".gitignore"), "utf8");
    expect(gitignoreText).not.toContain("plans/");

    const srv = await startWorkbenchServer({
      workspaceRoot: dir,
      port: 4720,
      watch: true
    });
    runningServers.push(srv);
    const baseUrl = srv.url.replace(/\/+$/, "");

    // 1. Initial graph detail reports planDoc.exists = false
    const detail1 = (await (await fetch(`${baseUrl}/api/graphs/announcement-pipeline`)).json()) as {
      ok: boolean;
      planDoc: { exists: boolean; path: string; attachedNodeIds: string[] };
    };
    expect(detail1.ok).toBe(true);
    expect(detail1.planDoc).toEqual({
      exists: false,
      path: ".thoughtchain/plans/announcement-pipeline.md",
      attachedNodeIds: []
    });

    // 2. HTTP plan-brief (md with default guide, includeGuide=false, json, invalid node)
    const briefMd = (await (
      await fetch(`${baseUrl}/api/graphs/announcement-pipeline/plan-brief`)
    ).json()) as { ok: boolean; format: string; text: string; planDoc: { exists: boolean } };
    expect(briefMd.ok).toBe(true);
    expect(briefMd.format).toBe("md");
    expect(briefMd.text).toContain("# 排期素材：");
    expect(briefMd.text).toContain("## ⑥ 排期与落盘规约");
    expect(briefMd.planDoc.exists).toBe(false);

    const briefNoGuide = (await (
      await fetch(`${baseUrl}/api/graphs/announcement-pipeline/plan-brief?includeGuide=false&nodeId=K`)
    ).json()) as { ok: boolean; text: string; data: { scope?: { nodeId: string } } };
    expect(briefNoGuide.ok).toBe(true);
    expect(briefNoGuide.data.scope?.nodeId).toBe("K");
    expect(briefNoGuide.text).not.toContain("## ⑥ 排期与落盘规约");

    const badNodeRes = await fetch(
      `${baseUrl}/api/graphs/announcement-pipeline/plan-brief?nodeId=NO_SUCH_NODE`
    );
    expect(badNodeRes.status).toBe(400);
    const badNodeJson = (await badNodeRes.json()) as { code: string };
    expect(badNodeJson.code).toBe("NODE_NOT_FOUND");

    // 3. Write .thoughtchain/plans/announcement-pipeline.md -> emits plan:updated SSE & readable via /api/files
    const receivedPlanEvents: Array<{ graphId: string; exists: boolean }> = [];
    const unsubscribe = srv.store.subscribe((ev) => {
      if (ev.type === "plan:updated") {
        receivedPlanEvents.push({ graphId: ev.payload.graphId, exists: ev.payload.exists });
      }
    });

    const planAbs = path.join(dir, ".thoughtchain", "plans", "announcement-pipeline.md");
    fs.mkdirSync(path.dirname(planAbs), { recursive: true });
    fs.writeFileSync(planAbs, "# 执行排期剧本\n\n| 波次 | 任务 |\n| --- | --- |\n| P0 | K1 |\n", "utf8");

    await new Promise<void>((resolve) => {
      const deadline = Date.now() + 2500;
      const timer = setInterval(() => {
        if (receivedPlanEvents.some((e) => e.graphId === "announcement-pipeline" && e.exists) || Date.now() > deadline) {
          clearInterval(timer);
          resolve();
        }
      }, 40);
    });
    unsubscribe();

    expect(receivedPlanEvents.some((e) => e.graphId === "announcement-pipeline" && e.exists)).toBe(true);
    expect(srv.store.getPendingExternalChange("announcement-pipeline")).toBeNull();

    const detail2 = (await (await fetch(`${baseUrl}/api/graphs/announcement-pipeline`)).json()) as {
      planDoc: { exists: boolean; path: string; updatedAt?: string };
    };
    expect(detail2.planDoc.exists).toBe(true);
    expect(detail2.planDoc.updatedAt).toBeTruthy();

    const fileRes = await fetch(
      `${baseUrl}/api/files?path=${encodeURIComponent(".thoughtchain/plans/announcement-pipeline.md")}`
    );
    expect(fileRes.status).toBe(200);
    expect(await fileRes.text()).toContain("# 执行排期剧本");

    // 4. MCP HTTP get_planning_brief + native prompt plan_execution + server instructions
    const client = new Client({ name: "plan-test", version: "0.1.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));
    try {
      expect(client.getInstructions()).toContain("get_planning_brief");

      const mcpMd = await client.callTool({
        name: "get_planning_brief",
        arguments: { graphId: "announcement-pipeline" }
      });
      expect(mcpMd.isError).toBeFalsy();
      const mcpMdText = (mcpMd.content as Array<{ text: string }>)[0]!.text;
      expect(mcpMdText).toContain("已存在 `.thoughtchain/plans/announcement-pipeline.md`");
      expect(mcpMdText).toContain("## ⑥ 排期与落盘规约");

      const mcpJsonRes = await client.callTool({
        name: "get_planning_brief",
        arguments: { graphId: "announcement-pipeline", format: "json", includeGuide: false }
      });
      const parsed = JSON.parse((mcpJsonRes.content as Array<{ text: string }>)[0]!.text);
      expect(parsed.ok).toBe(true);
      expect(parsed.planDoc.exists).toBe(true);
      expect(parsed.data.graphId).toBe("announcement-pipeline");

      const prompts = await client.listPrompts();
      expect(prompts.prompts.some((p) => p.name === "plan_execution")).toBe(true);
      const promptMsg = await client.getPrompt({
        name: "plan_execution",
        arguments: { graphId: "announcement-pipeline", constraint: "单人推进" }
      });
      expect(JSON.stringify(promptMsg.messages)).toContain("get_planning_brief");
      expect(JSON.stringify(promptMsg.messages)).toContain("单人推进");
    } finally {
      await client.close();
    }
  });

  it("supports CLI `tchain plan-brief` in md and json formats", () => {
    const dir = makeTempWorkspace();
    const mdOut = execFileSync(
      process.execPath,
      [CLI_DIST, "-C", dir, "plan-brief", "announcement-pipeline"],
      { encoding: "utf8" }
    );
    expect(mdOut).toContain("# 排期素材：");
    expect(mdOut).toContain("## ⑥ 排期与落盘规约");

    const jsonOut = execFileSync(
      process.execPath,
      [CLI_DIST, "-C", dir, "plan-brief", "announcement-pipeline", "--format", "json", "--no-guide", "--node", "K"],
      { encoding: "utf8" }
    );
    const parsed = JSON.parse(jsonOut);
    expect(parsed.graphId).toBe("announcement-pipeline");
    expect(parsed.scope?.nodeId).toBe("K");
  });
});
