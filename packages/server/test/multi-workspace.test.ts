import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ensureHubService, type HubService } from "../src/hub.js";
import { readRegistry, registerWorkspace, removeWorkspaceEntry } from "../src/registry.js";
import { initWorkspace } from "../src/workspace.js";

const CLI_DIST = path.resolve(import.meta.dirname, "../dist/cli.js");
const FIXTURE_PATH = path.resolve(
  import.meta.dirname,
  "../../../fixtures/announcement-pipeline.tgraph.json"
);

const tempDirs: string[] = [];
const hubServices: HubService[] = [];
const mcpClients: Client[] = [];
const children: ChildProcess[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeWorkspace(name: string, graphId = "announcement-pipeline", docContent?: string): string {
  const parent = makeTempDir("tchain-mws-");
  const dir = path.join(parent, name);
  fs.mkdirSync(dir, { recursive: true });
  initWorkspace(dir);
  const raw = JSON.parse(fs.readFileSync(FIXTURE_PATH, "utf8"));
  raw.id = graphId;
  raw.title = `图谱-${name}`;
  fs.writeFileSync(
    path.join(dir, ".thoughtchain", "graphs", `${graphId}.tgraph.json`),
    JSON.stringify(raw, null, 2),
    "utf8"
  );
  if (docContent) {
    fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
    fs.writeFileSync(path.join(dir, "docs", "note.md"), docContent, "utf8");
  }
  return fs.realpathSync.native(dir);
}

function resultJson(result: Awaited<ReturnType<Client["callTool"]>>) {
  return JSON.parse((result.content as Array<{ text: string }>)[0]!.text);
}

function spawnCliJson(
  args: string[],
  envExtra: Record<string, string>
): Promise<{ child: ChildProcess; json: Record<string, any> }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_DIST, ...args], {
      windowsHide: true,
      env: { ...process.env, ...envExtra }
    });
    children.push(child);
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => reject(new Error(`CLI timeout (${args.join(" ")}): ${stderr} ${stdout}`)), 10000);
    child.stderr.on("data", (c) => { stderr += c.toString(); });
    child.stdout.on("data", (c) => {
      stdout += c.toString();
      try {
        const json = JSON.parse(stdout);
        clearTimeout(timeout);
        resolve({ child, json });
      } catch {
        // wait for full JSON payload
      }
    });
    child.on("error", (err) => { clearTimeout(timeout); reject(err); });
    child.on("exit", (code) => {
      if (code && !stdout.trim()) {
        clearTimeout(timeout);
        reject(new Error(`CLI exited ${code}: ${stderr}`));
      }
    });
  });
}

afterEach(async () => {
  await Promise.all(mcpClients.splice(0).map((c) => c.close().catch(() => {})));
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, "close");
      child.kill();
      await closed.catch(() => {});
    }
  }
  for (const svc of hubServices.splice(0)) {
    await svc.server?.close().catch(() => {});
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Multi-Workspace Hub & Unified HTTP MCP (P0)", () => {
  it("registers workspaces with slug dedup, Chinese names, and removes without touching disk files", async () => {
    const tchainHome = path.join(makeTempDir("tchain-home-"), "state");
    const ws1 = makeWorkspace("alpha-app");
    const ws2 = makeWorkspace("alpha-app"); // same basename in different parent dir
    const wsCn = makeWorkspace("中文项目");

    const r1 = await registerWorkspace(ws1, { tchainHome });
    const r2 = await registerWorkspace(ws2, { tchainHome });
    const rCn = await registerWorkspace(wsCn, { tchainHome });
    const r1Again = await registerWorkspace(ws1, { tchainHome });

    expect(r1.created).toBe(true);
    expect(r1.entry.id).toBe("alpha-app");
    expect(r1Again.created).toBe(false);
    expect(r1Again.entry.id).toBe("alpha-app");
    expect(r2.entry.id).toBe("alpha-app-2");
    expect(rCn.entry.id).toMatch(/^ws-[0-9a-f]{6}$/);
    expect(rCn.entry.name).toBe("中文项目");

    await removeWorkspaceEntry(wsCn, tchainHome);
    const after = readRegistry(tchainHome);
    expect(after.workspaces.map((w) => w.id)).toEqual(["alpha-app", "alpha-app-2"]);
    // Disk .thoughtchain/ must never be deleted on unregister
    expect(fs.existsSync(path.join(wsCn, ".thoughtchain", "graphs"))).toBe(true);
  });

  it("reuses a single Hub PID/port across sequential `tchain serve <wsA>` and `tchain serve <wsB>`, and stops cleanly via `tchain hub stop`", async () => {
    const tchainHome = path.join(makeTempDir("tchain-home-"), "hub");
    const wsA = makeWorkspace("project-a", "graph-a");
    const wsB = makeWorkspace("project-b", "graph-b");
    const env = { TCHAIN_HOME: tchainHome };

    const first = await spawnCliJson(["serve", wsA, "--port", "18310"], env);
    expect(first.json.ok).toBe(true);
    expect(first.json.mode).toBe("hub");
    expect(first.json.reused).toBe(false);
    expect(first.json.workspaceId).toBe("project-a");
    expect(first.json.workspaceUrl).toBe(`http://127.0.0.1:${first.json.port}/?workspace=project-a`);

    const second = await spawnCliJson(["serve", wsB, "--port", String(first.json.port)], env);
    expect(second.json.ok).toBe(true);
    expect(second.json.reused).toBe(true);
    expect(second.json.pid).toBe(first.json.pid);
    expect(second.json.port).toBe(first.json.port);
    expect(second.json.workspaceId).toBe("project-b");

    // Verify GET /api/workspaces lists both
    const wsRes = await fetch(`http://127.0.0.1:${first.json.port}/api/workspaces`);
    const wsJson = (await wsRes.json()) as { ok: boolean; workspaces: Array<{ id: string }> };
    expect(wsJson.ok).toBe(true);
    expect(wsJson.workspaces.map((w) => w.id).sort()).toEqual(["project-a", "project-b"]);

    // Verify `tchain hub status`
    const statusOut = JSON.parse(
      execFileSync(process.execPath, [CLI_DIST, "hub", "status"], {
        encoding: "utf8",
        env: { ...process.env, ...env }
      })
    );
    expect(statusOut.ok).toBe(true);
    expect(statusOut.running).toBe(true);
    expect(statusOut.healthy).toBe(true);
    expect(statusOut.pid).toBe(first.json.pid);
    expect(statusOut.workspaceCount).toBe(2);

    // Verify `tchain workspace list`
    const listOut = JSON.parse(
      execFileSync(process.execPath, [CLI_DIST, "workspace", "list"], {
        encoding: "utf8",
        env: { ...process.env, ...env }
      })
    );
    expect(listOut.ok).toBe(true);
    expect(listOut.count).toBe(2);

    // Verify `tchain hub stop` gracefully stops Hub and removes hub.json
    const stopOut = JSON.parse(
      execFileSync(process.execPath, [CLI_DIST, "hub", "stop"], {
        encoding: "utf8",
        env: { ...process.env, ...env }
      })
    );
    expect(stopOut.ok).toBe(true);
    expect(stopOut.stopped).toBe(true);
    expect(fs.existsSync(path.join(tchainHome, "hub.json"))).toBe(false);
  }, 20000);

  it("routes unified HTTP /mcp by ID or local path (auto-registering new repos), blocks ambiguous mutations, and enforces pinned /w/:wsId/mcp", async () => {
    const tchainHome = path.join(makeTempDir("tchain-home-"), "mcp");
    const wsA = makeWorkspace("repo-a", "graph-a", "# Doc A");
    const wsB = makeWorkspace("repo-b", "graph-b", "# Doc B");
    const wsC = makeWorkspace("repo-c", "graph-c", "# Doc C"); // not pre-registered!

    const hub = await ensureHubService({ dir: wsA, port: 18330, tchainHome, watch: true });
    hubServices.push(hub);
    await ensureHubService({ dir: wsB, port: hub.port, tchainHome, watch: true });

    const client = new Client({ name: "unified-agent", version: "1.0.0" });
    mcpClients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(hub.mcpUrl)));

    // 1. Exposes 12 tools including list_workspaces, get_nodes, get_graph_topology, and simulate_graph_diff
    const listed = await client.listTools();
    expect(listed.tools).toHaveLength(12);
    expect(listed.tools.some((t) => t.name === "list_workspaces")).toBe(true);
    expect(listed.tools.some((t) => t.name === "get_nodes")).toBe(true);
    expect(listed.tools.some((t) => t.name === "get_graph_topology")).toBe(true);
    expect(listed.tools.some((t) => t.name === "simulate_graph_diff")).toBe(true);

    // 2. list_workspaces returns both pre-registered repos
    const wsList = resultJson(await client.callTool({ name: "list_workspaces", arguments: {} }));
    expect(wsList.ok).toBe(true);
    expect(wsList.mode).toBe("hub");
    expect(wsList.workspaces.map((w: { id: string }) => w.id).sort()).toEqual(["repo-a", "repo-b"]);

    // 3. Ambiguous call without `workspace` fails closed with WORKSPACE_AMBIGUOUS and zero disk writes
    const graphAFile = path.join(wsA, ".thoughtchain", "graphs", "graph-a.tgraph.json");
    const graphBFile = path.join(wsB, ".thoughtchain", "graphs", "graph-b.tgraph.json");
    const beforeA = fs.readFileSync(graphAFile, "utf8");
    const beforeB = fs.readFileSync(graphBFile, "utf8");

    const ambigPatch = await client.callTool({
      name: "propose_graph_patch",
      arguments: {
        graphId: "graph-a",
        title: "should fail",
        rationale: "missing workspace",
        ops: [{ op: "update_node", id: "K3", set: { status: "active" } }]
      }
    });
    expect(ambigPatch.isError).toBe(true);
    const ambigJson = resultJson(ambigPatch);
    expect(ambigJson.code).toBe("WORKSPACE_AMBIGUOUS");
    expect(ambigJson.candidates).toHaveLength(2);
    expect(fs.readFileSync(graphAFile, "utf8")).toBe(beforeA);
    expect(fs.readFileSync(graphBFile, "utf8")).toBe(beforeB);
    expect(fs.readdirSync(path.join(wsA, ".thoughtchain", "patches")).filter((f) => f.endsWith(".patch.json"))).toHaveLength(0);
    expect(fs.readdirSync(path.join(wsB, ".thoughtchain", "patches")).filter((f) => f.endsWith(".patch.json"))).toHaveLength(0);

    // 4. Passing workspace ID routes cleanly to repo-a
    const graphsA = resultJson(
      await client.callTool({ name: "list_graphs", arguments: { workspace: "repo-a" } })
    );
    expect(graphsA.ok).toBe(true);
    expect(graphsA.workspaceId).toBe("repo-a");
    expect(graphsA.graphs[0].id).toBe("graph-a");

    // 5. Passing an unregistered valid local path (repo-c) auto-registers it in Hub
    const graphsC = resultJson(
      await client.callTool({ name: "list_graphs", arguments: { workspace: wsC } })
    );
    expect(graphsC.ok).toBe(true);
    expect(graphsC.workspaceId).toBe("repo-c");
    expect(graphsC.graphs[0].id).toBe("graph-c");

    const afterAutoReg = await (await fetch(`http://127.0.0.1:${hub.port}/api/workspaces`)).json() as {
      workspaces: Array<{ id: string }>;
    };
    expect(afterAutoReg.workspaces.map((w) => w.id)).toContain("repo-c");

    // 6. Proposing patch to repo-b via local absolute path writes strictly to repo-b
    const patchB = resultJson(
      await client.callTool({
        name: "propose_graph_patch",
        arguments: {
          workspace: wsB,
          graphId: "graph-b",
          title: "Patch on B",
          rationale: "multi-workspace test",
          ops: [{ op: "update_node", id: "K3", set: { status: "active" } }]
        }
      })
    );
    expect(patchB.ok).toBe(true);
    expect(patchB.workspaceId).toBe("repo-b");
    expect(patchB.workbenchUrl).toContain("workspace=repo-b");
    expect(fs.readdirSync(path.join(wsB, ".thoughtchain", "patches")).filter((f) => f.endsWith(".patch.json"))).toHaveLength(1);
    expect(fs.readdirSync(path.join(wsA, ".thoughtchain", "patches")).filter((f) => f.endsWith(".patch.json"))).toHaveLength(0);

    // 7. Pinned endpoint `/w/repo-a/mcp` works without workspace arg and rejects cross-workspace access
    const pinnedClient = new Client({ name: "pinned-a", version: "1.0.0" });
    mcpClients.push(pinnedClient);
    await pinnedClient.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${hub.port}/w/repo-a/mcp`))
    );
    const pinnedList = resultJson(await pinnedClient.callTool({ name: "list_graphs", arguments: {} }));
    expect(pinnedList.ok).toBe(true);
    expect(pinnedList.workspaceId).toBe("repo-a");

    const crossAttempt = await pinnedClient.callTool({
      name: "list_graphs",
      arguments: { workspace: "repo-b" }
    });
    expect(crossAttempt.isError).toBe(true);
    expect(resultJson(crossAttempt).code).toBe("WORKSPACE_PINNED_MISMATCH");
  }, 15000);

  it("enforces strict cross-workspace file sandbox and pushes cross-workspace pending patch summaries via SSE within 500ms", async () => {
    const tchainHome = path.join(makeTempDir("tchain-home-"), "sec-sse");
    const wsA = makeWorkspace("sandbox-a", "graph-a", "# Secret A");
    const wsB = makeWorkspace("sandbox-b", "graph-b", "# Secret B");

    const hub = await ensureHubService({ dir: wsA, port: 18360, tchainHome, watch: true });
    hubServices.push(hub);
    await ensureHubService({ dir: wsB, port: hub.port, tchainHome, watch: true });

    // 1. Per-workspace file sandbox isolation
    const okA = await fetch(`http://127.0.0.1:${hub.port}/api/workspaces/sandbox-a/files?path=docs/note.md`);
    expect(okA.status).toBe(200);
    expect(await okA.text()).toContain("Secret A");

    const okB = await fetch(`http://127.0.0.1:${hub.port}/api/workspaces/sandbox-b/files?path=docs/note.md`);
    expect(okB.status).toBe(200);
    expect(await okB.text()).toContain("Secret B");

    const relFromAToB = path.relative(wsA, path.join(wsB, "docs", "note.md")).replace(/\\/g, "/");
    const escapeRel = await fetch(
      `http://127.0.0.1:${hub.port}/api/workspaces/sandbox-a/files?path=${encodeURIComponent(relFromAToB)}`
    );
    expect(escapeRel.status).toBe(403);

    const escapeAbs = await fetch(
      `http://127.0.0.1:${hub.port}/api/workspaces/sandbox-a/files?path=${encodeURIComponent(path.join(wsB, "docs", "note.md"))}`
    );
    expect(escapeAbs.status).toBe(403);

    // 2. Unified SSE focused on sandbox-a receives workspace:summary for sandbox-b within 500ms
    const received: Array<{ event: string; data: Record<string, any>; at: number }> = [];
    const sseReq = http.request({
      host: "127.0.0.1",
      port: hub.port,
      path: "/api/events?workspace=sandbox-a"
    });

    await new Promise<void>((resolve, reject) => {
      sseReq.on("error", reject);
      sseReq.on("response", (res) => {
        let buf = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          buf += chunk;
          const frames = buf.split("\n\n");
          buf = frames.pop() ?? "";
          for (const frame of frames) {
            let ev = "message";
            let data = "";
            for (const line of frame.split("\n")) {
              if (line.startsWith("event:")) ev = line.slice(6).trim();
              if (line.startsWith("data:")) data += line.slice(5).trim();
            }
            if (data) {
              received.push({ event: ev, data: JSON.parse(data), at: Date.now() });
              if (ev === "hello") resolve();
            }
          }
        });
      });
      sseReq.end();
    });

    const t0 = Date.now();
    const patchRes = await fetch(
      `http://127.0.0.1:${hub.port}/api/workspaces/sandbox-b/graphs/graph-b/patches`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Cross-workspace patch notification",
          rationale: "verify SSE summary badge",
          ops: [{ op: "update_node", id: "K3", set: { status: "active" } }]
        })
      }
    );
    expect(patchRes.status).toBe(200);

    const summaryEvent = await new Promise<{ event: string; data: Record<string, any>; at: number }>(
      (resolve, reject) => {
        const deadline = setTimeout(
          () => reject(new Error("Timed out waiting for cross-workspace workspace:summary")),
          2000
        );
        const poll = setInterval(() => {
          const hit = received.find(
            (e) =>
              e.event === "workspace:summary" &&
              e.data.workspaceId === "sandbox-b" &&
              e.data.summary?.pendingPatchCount === 1
          );
          if (hit) {
            clearTimeout(deadline);
            clearInterval(poll);
            resolve(hit);
          }
        }, 15);
      }
    );
    expect(summaryEvent.at - t0).toBeLessThan(500);
    // Detail event for sandbox-b must not leak into sandbox-a focused stream
    expect(
      received.some((e) => e.event === "patches:updated" && e.data.workspaceId === "sandbox-b")
    ).toBe(false);

    sseReq.destroy();
  }, 15000);

  it("runs `--isolated` on an independent port with zero reads/writes to TCHAIN_HOME", async () => {
    const parent = makeTempDir("tchain-iso-home-");
    const nonExistentTchainHome = path.join(parent, "never-created-home");
    const ws = makeWorkspace("iso-project", "graph-iso");

    const started = await spawnCliJson(["serve", ws, "--isolated", "--port", "18420"], {
      TCHAIN_HOME: nonExistentTchainHome
    });
    expect(started.json.ok).toBe(true);
    expect(started.json.mode).toBe("isolated");
    expect(fs.existsSync(nonExistentTchainHome)).toBe(false);
    expect(fs.existsSync(path.join(ws, ".thoughtchain", "server.json"))).toBe(true);

    const health = await (await fetch(`http://127.0.0.1:${started.json.port}/api/health`)).json() as {
      mode: string;
      workspaceCount: number;
    };
    expect(health.mode).toBe("isolated");
    expect(health.workspaceCount).toBe(1);
    expect(fs.existsSync(nonExistentTchainHome)).toBe(false);
  }, 15000);
});
