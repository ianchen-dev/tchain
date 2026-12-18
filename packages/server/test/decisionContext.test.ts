import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ensureWorkspaceService } from "../src/service.js";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

async function workspace(snapshot: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tchain-record-context-"));
  cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.cpSync(path.resolve(import.meta.dirname, "../../../docs/testing/n12/snapshots", snapshot), root, { recursive: true });
  const service = await ensureWorkspaceService({ workspaceRoot: root, watch: false, port: 19682 });
  cleanup.push(() => service.server?.close());
  const client = new Client({ name: "n12-context", version: "1" });
  cleanup.push(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(service.mcpUrl)));
  const graphId = "delivery";
  return {
    root,
    async read(nodeId: string, extras: object = {}) {
      const result = await client.callTool({ name: "get_node_context", arguments: { graphId, nodeId, format: "json", ...extras } });
      return JSON.parse((result.content as { text: string }[])[0]!.text);
    },
    async batch(nodeIds: string[]) {
      const result = await client.callTool({ name: "get_nodes", arguments: { graphId, nodeIds, fields: [] } });
      return JSON.parse((result.content as { text: string }[])[0]!.text);
    },
    async web(query = "") {
      const response = await fetch(service.url + "api/graphs/delivery/context?node=Q4" + query);
      return response.json() as Promise<any>;
    }
  };
}

it("A06/A14 keeps draft and applied divergence even after budget truncation", async () => {
  const a = await workspace("a");
  const b = await workspace("b");
  const old = await workspace("v1");
  for (const ws of [a, b]) {
    const full = await ws.read("Q4");
    const batch = await ws.batch(["Q4", "Q_FIN_REPORT_1"]);
    expect(batch.nodes[0].decisions).toEqual(full.data.decisions);
    expect(JSON.stringify(batch.nodes[1])).not.toContain("冷热启动");
    const preview = await ws.web();
    expect(preview.data.decisions).toEqual(full.data.decisions);
    expect(preview.text).toContain(ws === a ? "现行决定：双路分别跑通后可以先展示小样本" : "执行图待同步");
    const tiny = await ws.web("&maxTokens=30");
    expect(tiny.data.decisions.items).toEqual([]);
    expect(tiny.data.decisions.conflictCount).toBe(3);
    expect(tiny.text).toContain("get_node_context");
    expect(tiny.text).toContain("recordId");
    expect(tiny.text).toContain(full.data.decisions.items[0].id);
    expect(tiny.text).toContain(ws === a ? "待审提案" : "待同步");
  }
  expect((await old.read("Q4")).data.decisions).toBeUndefined();
});

it("A11/A12 scopes version details, receipts and report availability to the selected workspace", async () => {
  const full = await workspace("d");
  const noFile = await workspace("d");
  fs.unlinkSync(path.join(noFile.root, "reports/combined.md"));
  const view = await full.web("&expandDecisions=1");
  expect(view.text).not.toContain("无已否决方案");
  const gate = view.data.decisions.items.find((x: { replaces?: string }) => x.replaces);
  const recordId = gate.id;
  const audit = (await full.read("Q4", { recordId })).data.decisions.items[0].detail;
  expect(audit).toEqual(gate.detail);
  expect(audit.view.previous[0].statement).toContain("小样本");
  expect(audit.recordedBy.applicationId).toBeTruthy();
  expect(audit.localSource).toContain("无明确");
  expect(audit.view.evidence.map((e: { result: string }) => e.result)).toEqual(["passed", "passed", "passed"]);
  const linked = await full.read("Q_VERIFY_100", { recordId });
  expect(linked.data.decisions.items[0].detail).toEqual(audit);
  expect((await full.read("Q_FIN_REPORT_1", { recordId })).ok).toBe(false);
  expect((await noFile.web()).text).toContain("文件缺失");
  expect((await full.web()).text).not.toContain("文件缺失");
  const meeting = (await full.web("&recordId=" + gate.replaces)).data.decisions.items[0];
  expect(meeting.state).toBe("replaced");
  expect(meeting.detail.view.evidence).toEqual([]);
  const capacity = (await full.read("Q8")).data.decisions.items.find((x: { topic: string }) => x.topic === "容量承诺");
  const detail = (await full.read("Q8", { recordId: capacity.id })).data.decisions.items[0].detail;
  expect(detail.view.explains[0].source).toBe("reported");
  expect(detail.view.basedOn).toEqual([]);
});
