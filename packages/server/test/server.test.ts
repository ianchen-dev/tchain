import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tchain-srv-test-"));
  tempDirs.push(dir);
  initWorkspace(dir);
  fs.copyFileSync(
    FIXTURE_PATH,
    path.join(dir, ".thoughtchain", "graphs", "announcement-pipeline.tgraph.json")
  );
  fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
  fs.writeFileSync(path.join(dir, "docs", "sample.md"), "# 调研结论\n\n- 费用可控\n", "utf8");
  fs.writeFileSync(path.join(dir, ".env"), "SECRET_KEY=do-not-leak\n", "utf8");
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");
  fs.writeFileSync(path.join(dir, ".thoughtchain", ".lock"), "locked", "utf8");
  fs.writeFileSync(path.join(dir, "script.js"), "console.log('nope');", "utf8");
  return dir;
}

function rawHttpRequest(opts: {
  port: number;
  path: string;
  headers?: Record<string, string>;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: opts.port,
        path: opts.path,
        method: "GET",
        headers: opts.headers
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.from(c)));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8")
          });
        });
      }
    );
    req.on("error", reject);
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

describe("tchain serve security, file boundaries, SSE hot-reload & tchain list", () => {
  it("lists graphs with accurate status counts via tchain list", () => {
    const dir = makeTempWorkspace();
    const stdout = execFileSync(process.execPath, [CLI_DIST, "list", dir], {
      cwd: dir,
      encoding: "utf8"
    });
    const parsed = JSON.parse(stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.count).toBe(1);
    expect(parsed.graphs[0].id).toBe("announcement-pipeline");
    expect(parsed.graphs[0].valid).toBe(true);
    expect(parsed.graphs[0].counts.active).toBe(1);
    expect(parsed.graphs[0].focusActiveIds).toEqual(["K1"]);
  });

  it("enforces Host/Origin/Sec-Fetch-Site checks and serves workbench and API directly", async () => {
    const dir = makeTempWorkspace();
    const webDistDir = path.join(dir, "web-dist");
    fs.mkdirSync(webDistDir, { recursive: true });
    fs.writeFileSync(path.join(webDistDir, "index.html"), "<html><body>tchain-test-ui</body></html>", "utf8");

    const srv = await startWorkbenchServer({
      workspaceRoot: dir,
      port: 14500,
      webDistDir,
      watch: false
    });
    runningServers.push(srv);
    expect(srv.url).toBe(`http://127.0.0.1:${srv.port}/`);

    // 1. Auto-increment port when second server starts on same port
    const srv2 = await startWorkbenchServer({
      workspaceRoot: dir,
      port: srv.port,
      watch: false
    });
    runningServers.push(srv2);
    expect(srv2.port).toBe(srv.port + 1);

    // 2. Cross-origin request rejected with 403
    const crossOrigin = await rawHttpRequest({
      port: srv.port,
      path: "/api/graphs",
      headers: {
        Origin: "https://evil.example.com"
      }
    });
    expect(crossOrigin.status).toBe(403);
    expect(JSON.parse(crossOrigin.body).code).toBe("INVALID_ORIGIN");

    // 3. DNS rebinding (invalid Host header) rejected with 403
    const badHost = await rawHttpRequest({
      port: srv.port,
      path: "/api/graphs",
      headers: {
        Host: `attacker.local:${srv.port}`
      }
    });
    expect(badHost.status).toBe(403);
    expect(JSON.parse(badHost.body).code).toBe("INVALID_HOST");

    // 4. Cross-site Sec-Fetch-Site rejected with 403
    const crossSite = await rawHttpRequest({
      port: srv.port,
      path: "/api/graphs",
      headers: {
        "Sec-Fetch-Site": "cross-site"
      }
    });
    expect(crossSite.status).toBe(403);

    // 5. Workbench HTML is served directly without cookies
    const rootRes = await rawHttpRequest({
      port: srv.port,
      path: "/"
    });
    expect(rootRes.status).toBe(200);
    expect(rootRes.body).toContain("tchain-test-ui");
    expect(rootRes.headers["set-cookie"]).toBeUndefined();

    // 6. Direct access to /api/graphs and /api/graphs/:id
    const listRes = await rawHttpRequest({
      port: srv.port,
      path: "/api/graphs"
    });
    expect(listRes.status).toBe(200);
    expect(JSON.parse(listRes.body).graphs[0].id).toBe("announcement-pipeline");

    const detailRes = await rawHttpRequest({
      port: srv.port,
      path: "/api/graphs/announcement-pipeline"
    });
    expect(detailRes.status).toBe(200);
    const detail = JSON.parse(detailRes.body);
    expect(detail.ok).toBe(true);
    expect(detail.graph.id).toBe("announcement-pipeline");
  });

  it("enforces strict workspace file reading boundaries", async () => {
    const dir = makeTempWorkspace();
    const srv = await startWorkbenchServer({
      workspaceRoot: dir,
      port: 14600,
      watch: false
    });
    runningServers.push(srv);

    // Valid markdown file inside workspace
    const okMd = await rawHttpRequest({
      port: srv.port,
      path: "/api/files?path=docs/sample.md"
    });
    expect(okMd.status).toBe(200);
    expect(okMd.body).toContain("# 调研结论");
    expect(okMd.headers["x-content-type-options"]).toBe("nosniff");
    expect(okMd.headers["content-security-policy"]).toBe("sandbox");

    // Path traversal rejected
    const traversal = await rawHttpRequest({
      port: srv.port,
      path: "/api/files?path=../outside.md"
    });
    expect(traversal.status).toBe(403);

    // .env rejected
    const dotEnv = await rawHttpRequest({
      port: srv.port,
      path: "/api/files?path=.env"
    });
    expect(dotEnv.status).toBe(403);

    // .git/HEAD rejected
    const dotGit = await rawHttpRequest({
      port: srv.port,
      path: "/api/files?path=.git/HEAD"
    });
    expect(dotGit.status).toBe(403);

    // .thoughtchain/.lock rejected
    const lockFile = await rawHttpRequest({
      port: srv.port,
      path: "/api/files?path=.thoughtchain/.lock"
    });
    expect(lockFile.status).toBe(403);

    // Disallowed extension (.js) rejected
    const jsFile = await rawHttpRequest({
      port: srv.port,
      path: "/api/files?path=script.js"
    });
    expect(jsFile.status).toBe(403);
  });

  it("serves self-contained HTML with scripts in an isolated sandbox and rejects sandbox API requests", async () => {
    const dir = makeTempWorkspace();
    const html = '<!doctype html><meta charset="utf-8"><button onclick="this.textContent=\'已点击\'">交互图</button>';
    const srv = await startWorkbenchServer({ workspaceRoot: dir, port: 14620, watch: false });
    runningServers.push(srv);

    for (const file of ["交互图.html", "diagram.HTM"]) {
      fs.writeFileSync(path.join(dir, "docs", file), html, "utf8");
      const res = await rawHttpRequest({
        port: srv.port,
        path: `/api/files?path=${encodeURIComponent(`docs/${file}`)}`
      });
      expect(res.status).toBe(200);
      expect(res.body).toBe(html);
      expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(res.headers["content-security-policy"]).toBe("sandbox allow-scripts allow-popups allow-downloads");
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["cache-control"]).toBe("no-store");
    }

    for (const apiPath of ["/api/health", "/api/files?path=docs/sample.md", "/mcp"]) {
      const opaqueOrigin = await rawHttpRequest({
        port: srv.port, path: apiPath,
        headers: { Origin: "null", "Sec-Fetch-Site": "cross-site" }
      });
      expect(opaqueOrigin.status).toBe(403);
      expect(JSON.parse(opaqueOrigin.body).code).toBe("INVALID_ORIGIN");

      const crossSite = await rawHttpRequest({
        port: srv.port, path: apiPath, headers: { "Sec-Fetch-Site": "cross-site" }
      });
      expect(crossSite.status).toBe(403);
      expect(JSON.parse(crossSite.body).code).toBe("CROSS_SITE_FORBIDDEN");
    }

    for (const deniedPath of ["../outside.html", ".git/diagram.html", ".env.html", ".thoughtchain/.lock/diagram.html"]) {
      const denied = await rawHttpRequest({
        port: srv.port, path: `/api/files?path=${encodeURIComponent(deniedPath)}`
      });
      expect(denied.status).toBe(403);
    }
  });

  it("routes valid external edits into external:changed review and preserves lastValidGraph on invalid edit", async () => {
    const dir = makeTempWorkspace();
    const srv = await startWorkbenchServer({
      workspaceRoot: dir,
      port: 14700,
      watch: true
    });
    runningServers.push(srv);

    const graphFile = path.join(
      dir,
      ".thoughtchain",
      "graphs",
      "announcement-pipeline.tgraph.json"
    );

    // Open SSE connection
    const receivedEvents: Array<{ event: string; data: Record<string, unknown>; at: number }> = [];
    const sseReq = http.request({
      host: "127.0.0.1",
      port: srv.port,
      path: "/api/events"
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
              receivedEvents.push({
                event: ev,
                data: JSON.parse(data) as Record<string, unknown>,
                at: Date.now()
              });
              if (ev === "hello") resolve();
            }
          }
        });
      });
      sseReq.end();
    });

    // Wait briefly so chokidar finishes registering OS watcher on Windows
    await new Promise((r) => setTimeout(r, 150));

    // 1. Valid external edit -> expect external:changed within 1s, baseline stays unchanged until accepted
    const parsed = JSON.parse(fs.readFileSync(graphFile, "utf8"));
    parsed.title = "公告采集解析方案决策链（已更新）";
    const t0 = Date.now();
    fs.writeFileSync(graphFile, JSON.stringify(parsed, null, 2), "utf8");

    const extChanged = await new Promise<{ event: string; at: number }>((resolve, reject) => {
      const deadline = setTimeout(
        () => reject(new Error("Timed out waiting for external:changed")),
        2500
      );
      const poll = setInterval(() => {
        const hit = receivedEvents.find((e) => e.event === "external:changed");
        if (hit) {
          clearTimeout(deadline);
          clearInterval(poll);
          resolve(hit);
        }
      }, 20);
    });
    expect(extChanged.at - t0).toBeLessThan(1000);

    // Accept external change via API -> updates baseline without rewriting file
    const acceptRes = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: srv.port,
          path: "/api/graphs/announcement-pipeline/external/accept",
          method: "POST"
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c) => chunks.push(Buffer.from(c)));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString("utf8")
            })
          );
        }
      );
      req.on("error", reject);
      req.end();
    });
    expect(acceptRes.status).toBe(200);

    // 2. Invalid JSON edit -> expect graph:error while preserving lastValidGraph
    fs.writeFileSync(graphFile, "{ invalid json !!!", "utf8");
    await new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error("Timed out waiting for graph:error")), 2500);
      const poll = setInterval(() => {
        const hit = receivedEvents.find((e) => e.event === "graph:error");
        if (hit) {
          clearTimeout(deadline);
          clearInterval(poll);
          resolve();
        }
      }, 20);
    });

    const afterErr = await rawHttpRequest({
      port: srv.port,
      path: "/api/graphs/announcement-pipeline"
    });
    const detail = JSON.parse(afterErr.body);
    expect(detail.ok).toBe(true);
    expect(detail.graph.title).toBe("公告采集解析方案决策链（已更新）");
    expect(detail.lastError).not.toBeNull();
    expect(detail.lastError.errors[0].code).toBe("JSON_PARSE_ERROR");

    sseReq.destroy();
  });

  it("exposes GET /api/activity and GET /api/graphs/:id/activity with Host, Origin & time validation", async () => {
    const dir = makeTempWorkspace();
    const srv = await startWorkbenchServer({
      workspaceRoot: dir,
      port: 14700,
      watch: false
    });
    runningServers.push(srv);

    // 1. Host / Origin guards
    const badHost = await rawHttpRequest({
      port: srv.port,
      path: "/api/graphs/announcement-pipeline/activity",
      headers: { Host: `evil.local:${srv.port}` }
    });
    expect(badHost.status).toBe(403);
    expect(JSON.parse(badHost.body).code).toBe("INVALID_HOST");

    const badOrigin = await rawHttpRequest({
      port: srv.port,
      path: "/api/activity",
      headers: { Origin: "https://evil.example" }
    });
    expect(badOrigin.status).toBe(403);
    expect(JSON.parse(badOrigin.body).code).toBe("INVALID_ORIGIN");

    // 2. Valid workspace activity
    const wsRes = await rawHttpRequest({
      port: srv.port,
      path: "/api/activity?since=7d&format=md"
    });
    expect(wsRes.status).toBe(200);
    const wsJson = JSON.parse(wsRes.body);
    expect(wsJson.ok).toBe(true);
    expect(wsJson.format).toBe("md");
    expect(typeof wsJson.text).toBe("string");
    expect(wsJson.text).toContain("# 工作区活动简报汇总");
    expect(wsJson.data.graphCount).toBe(1);

    // 3. Valid single-graph activity
    const gRes = await rawHttpRequest({
      port: srv.port,
      path: "/api/graphs/announcement-pipeline/activity?since=this-week&format=json&includeNext=false"
    });
    expect(gRes.status).toBe(200);
    const gJson = JSON.parse(gRes.body);
    expect(gJson.ok).toBe(true);
    expect(gJson.format).toBe("json");
    expect(gJson.data.graphId).toBe("announcement-pipeline");
    expect(gJson.data.sections.nextReady).toEqual([]);

    // 4. Invalid time range -> 400 INVALID_TIME_RANGE
    const invalidTime = await rawHttpRequest({
      port: srv.port,
      path: "/api/graphs/announcement-pipeline/activity?since=2026-02-30"
    });
    expect(invalidTime.status).toBe(400);
    expect(JSON.parse(invalidTime.body).code).toBe("INVALID_TIME_RANGE");

    // 5. Missing graph -> 404 GRAPH_NOT_FOUND
    const missing = await rawHttpRequest({
      port: srv.port,
      path: "/api/graphs/non-existent/activity"
    });
    expect(missing.status).toBe(404);
    expect(JSON.parse(missing.body).code).toBe("GRAPH_NOT_FOUND");
  });
});
