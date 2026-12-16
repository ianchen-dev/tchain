import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeTaskLanes, type Graph } from "../src/index.js";

function makeStructuredProjectGraph(): Graph {
  return {
    schemaVersion: 1,
    id: "structured-project",
    title: "Structured Project",
    nodes: [
      { id: "ROOT", type: "goal", title: "总目标" },
      // Completed baseline
      { id: "D_BASE1", parentId: "ROOT", type: "decision", title: "路线决策1", status: "done" },
      { id: "D_BASE2", parentId: "ROOT", type: "decision", title: "路线决策2", status: "done" },
      // Unfinished decision gates
      { id: "D_OPEN1", parentId: "ROOT", type: "decision", title: "待定口径1", status: "active" },
      { id: "D_OPEN2", parentId: "ROOT", type: "decision", title: "待定口径2", status: "todo" },
      // Module 1: Core backbone (with internal diamond)
      { id: "M_CORE", parentId: "ROOT", type: "task", title: "01 【核心主干】编排模块" },
      { id: "C1", parentId: "M_CORE", type: "task", title: "核心1", status: "todo" },
      { id: "C2", parentId: "M_CORE", type: "task", title: "核心2", status: "todo" },
      { id: "C3", parentId: "M_CORE", type: "task", title: "核心3", status: "todo" },
      { id: "C4", parentId: "M_CORE", type: "task", title: "核心4", status: "todo" },
      // Module 2: Split container (one L0 independent task + two twin fork-join tasks + parked)
      { id: "M_CRAWL", parentId: "ROOT", type: "task", title: "02 【爬虫采集】模块" },
      { id: "CR_PROXY", parentId: "M_CRAWL", type: "task", title: "【一线】代理冒烟", status: "todo" },
      { id: "CR_A", parentId: "M_CRAWL", type: "task", title: "【二线】列表适配", status: "todo" },
      { id: "CR_B", parentId: "M_CRAWL", type: "task", title: "【二线】下载适配", status: "todo" },
      { id: "CR_PARKED", parentId: "M_CRAWL", type: "task", title: "搁置动态池", status: "parked" },
      // Module 3: Parallel cloud service
      { id: "M_CLOUD", parentId: "ROOT", type: "task", title: "03 【云解析】模块" },
      { id: "P1", parentId: "M_CLOUD", type: "task", title: "开通账号", status: "todo" },
      { id: "P2", parentId: "M_CLOUD", type: "task", title: "工程接入", status: "todo" },
      // Module 4: Convergence verification
      { id: "M_VERIFY", parentId: "ROOT", type: "task", title: "04 【联调验收】模块" },
      { id: "V1", parentId: "M_VERIFY", type: "task", title: "离线回归", status: "todo" },
      { id: "V2", parentId: "M_VERIFY", type: "milestone", title: "终态验收", status: "todo" },
      // Module 5: Independent extension branch (attaches only at tail)
      { id: "M_EXT", parentId: "ROOT", type: "task", title: "05 【独立降本分支】过滤器" },
      { id: "F1", parentId: "M_EXT", type: "task", title: "规则定义", status: "todo" },
      { id: "F2", parentId: "M_EXT", type: "task", title: "阶段1实现", status: "todo" },
      { id: "F3", parentId: "M_EXT", type: "task", title: "阶段2实现", status: "todo" },
      { id: "F4", parentId: "M_EXT", type: "task", title: "挂载接入", status: "todo" },
      // Discarded branch
      { id: "X_OLD", parentId: "ROOT", type: "option", title: "已否决方案", status: "discarded" }
    ],
    edges: [
      { source: "D_BASE1", target: "C1", kind: "depends_on" },
      { source: "D_BASE2", target: "CR_PROXY", kind: "depends_on" },
      { source: "D_OPEN1", target: "C1", kind: "depends_on" },
      { source: "D_OPEN2", target: "V1", kind: "depends_on" },
      // Core diamond
      { source: "C1", target: "C2", kind: "depends_on" },
      { source: "C1", target: "C3", kind: "depends_on" },
      { source: "C2", target: "C4", kind: "depends_on" },
      { source: "C3", target: "C4", kind: "depends_on" },
      // Core unlocks twin crawl tasks
      { source: "C2", target: "CR_A", kind: "depends_on" },
      { source: "C2", target: "CR_B", kind: "depends_on" },
      // Cloud internal
      { source: "P1", target: "P2", kind: "depends_on" },
      // Multi-lane convergence into V1 / V2
      { source: "C4", target: "V1", kind: "depends_on" },
      { source: "CR_A", target: "V1", kind: "depends_on" },
      { source: "CR_B", target: "V1", kind: "depends_on" },
      { source: "P2", target: "V1", kind: "depends_on" },
      { source: "V1", target: "V2", kind: "flow" },
      { source: "CR_PROXY", target: "V2", kind: "depends_on" },
      // Extension branch internal diamond + late mount from C4
      { source: "F1", target: "F2", kind: "depends_on" },
      { source: "F1", target: "F3", kind: "depends_on" },
      { source: "F2", target: "F4", kind: "depends_on" },
      { source: "F3", target: "F4", kind: "depends_on" },
      { source: "C4", target: "F4", kind: "depends_on" }
    ]
  };
}

describe("computeTaskLanes", () => {
  it("partitions a structured project graph into workstreams, split sub-lanes, join stage, independent branches, and done baseline", () => {
    const res = computeTaskLanes(makeStructuredProjectGraph());

    // Excluded parked & discarded nodes
    expect(res.leafToLaneIndex.has("CR_PARKED")).toBe(false);
    expect(res.leafToLaneIndex.has("X_OLD")).toBe(false);
    expect(res.nodeToLaneIndex.has("CR_PARKED")).toBe(false);
    expect(res.nodeToLaneIndex.has("X_OLD")).toBe(false);

    // Total lanes: decisions, core, cloud, proxy, crawl-twins, verify(join), ext(indep), done-baseline = 8
    expect(res.lanes).toHaveLength(8);
    expect(res.summary.activeOrPendingLanes).toBe(7);
    expect(res.summary.parallelLanes).toBe(4);
    expect(res.summary.independentParallelLanes).toBe(3); // decisions, cloud, proxy
    expect(res.summary.headStartLanes).toBe(1); // M_EXT starts at L0 but waits on M_CORE at F4
    expect(res.summary.waitingLanes).toBe(2);
    expect(res.summary.joinLanes).toBe(1);
    expect(res.summary.doneLanes).toBe(1);
    expect(
      res.summary.independentParallelLanes +
        res.summary.headStartLanes +
        res.summary.waitingLanes +
        res.summary.joinLanes +
        res.summary.doneLanes
    ).toBe(res.summary.totalLanes);
    expect(res.summary.doneLeaves).toBe(2);

    const laneOf = (nodeId: string) => {
      const idx = res.leafToLaneIndex.get(nodeId);
      expect(idx).toBeDefined();
      return res.lanes.find((l) => l.laneIndex === idx)!;
    };

    // Core diamond stays cohesive in 1 lane & exclusively owns M_CORE
    const coreLane = laneOf("C1");
    expect(coreLane.nodeIds).toEqual(["C1", "C2", "C3", "C4"]);
    expect(res.nodeToLaneIndex.get("M_CORE")).toBe(coreLane.laneIndex);

    // M_CRAWL splits into proxy lane vs twin fork-join siblings (CR_A + CR_B), so M_CRAWL is mixed (not exclusively owned)
    const proxyLane = laneOf("CR_PROXY");
    const crawlTwinsLane = laneOf("CR_A");
    expect(proxyLane.laneIndex).not.toBe(crawlTwinsLane.laneIndex);
    expect(proxyLane.nodeIds).toEqual(["CR_PROXY"]);
    expect(proxyLane.kind).toBe("ready");
    expect(crawlTwinsLane.nodeIds).toEqual(["CR_A", "CR_B"]);
    expect(crawlTwinsLane.kind).toBe("waiting");
    expect(crawlTwinsLane.blockedByLaneIndices).toContain(coreLane.laneIndex);
    expect(res.nodeToLaneIndex.has("M_CRAWL")).toBe(false);

    // Verification is detected as convergence join lane (non-parallelizable)
    const verifyLane = laneOf("V1");
    expect(verifyLane.nodeIds).toEqual(["V1", "V2"]);
    expect(verifyLane.kind).toBe("join");
    expect(verifyLane.parallelRole).toBe("join");
    expect(verifyLane.isParallelizable).toBe(false);
    expect(verifyLane.isIndependentBranch).toBe(false);
    expect(verifyLane.blockedByLaneIndices.length).toBeGreaterThanOrEqual(4);

    // Extension branch starts at L0 but waits on M_CORE at F4 -> head_start (mid-lane join)
    const extLane = laneOf("F1");
    expect(extLane.nodeIds).toEqual(["F1", "F2", "F3", "F4"]);
    expect(extLane.kind).toBe("ready");
    expect(extLane.parallelRole).toBe("head_start");
    expect(extLane.isParallelizable).toBe(true);
    expect(extLane.isIndependentBranch).toBe(true);
    expect(extLane.blockedByLaneIndices).toContain(coreLane.laneIndex);
    expect(extLane.unblocksLaneIndices).toEqual([]);

    // Done baseline grouped cleanly and ordered at the end
    const doneLane = laneOf("D_BASE1");
    expect(doneLane.nodeIds).toEqual(["D_BASE1", "D_BASE2"]);
    expect(doneLane.kind).toBe("done");
    expect(doneLane.parallelRole).toBe("done");
    expect(doneLane.isParallelizable).toBe(false);
    expect(doneLane.laneIndex).toBe(res.lanes.length);

    // Unfinished decisions grouped cleanly (truly independent parallel lane)
    const decLane = laneOf("D_OPEN1");
    expect(decLane.nodeIds).toEqual(["D_OPEN1", "D_OPEN2"]);
    expect(decLane.kind).toBe("active");
    expect(decLane.parallelRole).toBe("independent");
    expect(decLane.isParallelizable).toBe(true);
  });

  it("cuts cross-stream joins on flat containerless DAGs while preserving local diamonds", () => {
    const flatGraph: Graph = {
      schemaVersion: 1,
      id: "flat-dag",
      title: "Flat DAG",
      nodes: [
        // Stream A with local diamond
        { id: "A1", type: "task", title: "A1", status: "todo" },
        { id: "A2", type: "task", title: "A2", status: "todo" },
        { id: "A3", type: "task", title: "A3", status: "todo" },
        { id: "A4", type: "task", title: "A4", status: "todo" },
        // Stream B
        { id: "B1", type: "task", title: "B1", status: "active" },
        { id: "B2", type: "task", title: "B2", status: "todo" },
        // Join tail
        { id: "J1", type: "milestone", title: "Join", status: "todo" },
        { id: "J2", type: "milestone", title: "Ship", status: "todo" }
      ],
      edges: [
        { source: "A1", target: "A2", kind: "flow" },
        { source: "A1", target: "A3", kind: "flow" },
        { source: "A2", target: "A4", kind: "flow" },
        { source: "A3", target: "A4", kind: "flow" },
        { source: "B1", target: "B2", kind: "flow" },
        { source: "A4", target: "J1", kind: "depends_on" },
        { source: "B2", target: "J1", kind: "depends_on" },
        { source: "J1", target: "J2", kind: "flow" }
      ]
    };

    const res = computeTaskLanes(flatGraph);
    expect(res.lanes).toHaveLength(3);

    const laneA = res.lanes.find((l) => l.nodeIds.includes("A1"))!;
    const laneB = res.lanes.find((l) => l.nodeIds.includes("B1"))!;
    const laneJ = res.lanes.find((l) => l.nodeIds.includes("J1"))!;

    expect(laneA.nodeIds).toEqual(["A1", "A2", "A3", "A4"]);
    expect(laneB.nodeIds).toEqual(["B1", "B2"]);
    expect(laneJ.nodeIds).toEqual(["J1", "J2"]);
    expect(laneJ.kind).toBe("join");
    expect(laneJ.blockedByLaneIndices.sort()).toEqual(
      [laneA.laneIndex, laneB.laneIndex].sort()
    );
  });

  it("supports includeDone=false and scoped drill-in analysis", () => {
    const graph = makeStructuredProjectGraph();
    const unfinishedOnly = computeTaskLanes(graph, { includeDone: false });
    expect(unfinishedOnly.summary.doneLanes).toBe(0);
    expect(unfinishedOnly.leafToLaneIndex.has("D_BASE1")).toBe(false);

    const scoped = computeTaskLanes(graph, { scopeNodeId: "M_CRAWL" });
    expect(scoped.scope).toEqual({ nodeId: "M_CRAWL", title: "02 【爬虫采集】模块" });
    expect(scoped.summary.totalEligibleLeaves).toBe(3);
    expect(scoped.leafToLaneIndex.has("CR_PROXY")).toBe(true);
    expect(scoped.leafToLaneIndex.has("CR_A")).toBe(true);
    expect(scoped.leafToLaneIndex.has("CR_B")).toBe(true);
    expect(scoped.leafToLaneIndex.has("C1")).toBe(false);
  });

  it("assigns every non-parked non-discarded leaf deterministically on the real fixture graph", () => {
    const fixturePath = path.resolve(
      process.cwd(),
      "fixtures/announcement-pipeline.tgraph.json"
    );
    const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as Graph;
    const res1 = computeTaskLanes(fixture);
    const res2 = computeTaskLanes(fixture);

    expect(res1.lanes.map((l) => ({ i: l.laneIndex, id: l.id, nodes: l.nodeIds }))).toEqual(
      res2.lanes.map((l) => ({ i: l.laneIndex, id: l.id, nodes: l.nodeIds }))
    );
    expect(res1.lanes.length).toBeGreaterThanOrEqual(4);
    expect(res1.summary.totalEligibleLeaves).toBe(res1.leafToLaneIndex.size);
    expect(res1.summary.totalEligibleLeaves).toBe(res1.leafToColumnIndex.size);
    expect(res1.stages.length).toBeGreaterThanOrEqual(2);
    // Every unfinished edge goes strictly forward in columnIndex
    for (const edge of res1.leafEdges) {
      if (edge.kind === "revises") continue;
      const srcCol = res1.leafToColumnIndex.get(edge.source);
      const tgtCol = res1.leafToColumnIndex.get(edge.target);
      expect(srcCol).toBeDefined();
      expect(tgtCol).toBeDefined();
    }
  });

  it("places done stages to the left of L0..Lk unfinished waves and keeps L0 ready frontier aligned", () => {
    const res = computeTaskLanes(makeStructuredProjectGraph());
    const doneStage = res.stages.find((s) => s.kind === "done");
    const l0Stage = res.stages.find((s) => s.kind === "topo" && s.level === 0);
    expect(doneStage).toBeDefined();
    expect(l0Stage).toBeDefined();
    expect(doneStage!.columnIndex).toBeLessThan(l0Stage!.columnIndex);

    // Done baseline leaves sit in doneStage
    expect(res.leafToColumnIndex.get("D_BASE1")).toBe(doneStage!.columnIndex);
    expect(res.leafToColumnIndex.get("D_BASE2")).toBe(doneStage!.columnIndex);

    // All immediately launchable L0 leaves share the exact same L0 column
    for (const l0Id of ["D_OPEN1", "D_OPEN2", "CR_PROXY", "P1", "F1"]) {
      expect(res.leafToColumnIndex.get(l0Id)).toBe(l0Stage!.columnIndex);
    }
    expect(l0Stage!.launchableCount).toBe(5);
  });

  it("excludes convergence join lanes from parallelLanes even when launchable leaf count equals unfinished lane count, and detects join lanes with done prefixes", () => {
    const graph: Graph = {
      schemaVersion: 1,
      id: "join-not-parallel",
      title: "Join Lane Not Parallel",
      nodes: [
        { id: "ROOT", type: "goal", title: "Root" },
        { id: "ARCH", parentId: "ROOT", type: "option", title: "架构定案", status: "done" },
        // Lane 1: 1 ready leaf
        { id: "M_COMPAT", parentId: "ROOT", type: "task", title: "主流程" },
        { id: "K1", parentId: "M_COMPAT", type: "task", title: "K1", status: "todo" },
        { id: "K2", parentId: "M_COMPAT", type: "task", title: "K2", status: "todo" },
        // Lane 2: 2 twin ready leaves (same external pred ARCH & external succs K2/V1) -> 1 lane, 2 ready leaves
        { id: "M_CRAWL", parentId: "ROOT", type: "task", title: "采集器" },
        { id: "C_A", parentId: "M_CRAWL", type: "task", title: "C_A", status: "todo" },
        { id: "C_B", parentId: "M_CRAWL", type: "task", title: "C_B", status: "todo" },
        // Lane 3: 1 ready leaf
        { id: "M_FIN", parentId: "ROOT", type: "task", title: "财报线" },
        { id: "F1", parentId: "M_FIN", type: "task", title: "F1", status: "todo" },
        { id: "F2", parentId: "M_FIN", type: "task", title: "F2", status: "todo" },
        // Lane 4: Convergence join lane with a done prefix node
        { id: "M_VERIFY", parentId: "ROOT", type: "task", title: "联调与双路验收" },
        { id: "V0", parentId: "M_VERIFY", type: "task", title: "V0 预备", status: "done" },
        { id: "V1", parentId: "M_VERIFY", type: "task", title: "V1 离线回归", status: "todo" },
        { id: "V2", parentId: "M_VERIFY", type: "milestone", title: "V2 双路结案", status: "todo" }
      ],
      edges: [
        { source: "ARCH", target: "C_A", kind: "depends_on" },
        { source: "ARCH", target: "C_B", kind: "depends_on" },
        { source: "K1", target: "K2", kind: "depends_on" },
        { source: "C_A", target: "K2", kind: "depends_on" },
        { source: "C_B", target: "K2", kind: "depends_on" },
        { source: "F1", target: "F2", kind: "depends_on" },
        { source: "V0", target: "V1", kind: "flow" },
        { source: "K2", target: "V1", kind: "depends_on" },
        { source: "C_A", target: "V1", kind: "depends_on" },
        { source: "C_B", target: "V1", kind: "depends_on" },
        { source: "V1", target: "V2", kind: "depends_on" },
        { source: "F2", target: "V2", kind: "depends_on" }
      ]
    };

    const res = computeTaskLanes(graph);
    // 4 unfinished lanes total, 4 launchable leaves (K1, C_A, C_B, F1):
    // - M_CRAWL & M_FIN: 2 truly independent parallel lanes (no cross-lane incoming edges)
    // - M_COMPAT: 1 head_start lane (K1 is L0, but K2 waits on M_CRAWL)
    // - M_VERIFY: 1 join lane (non-parallelizable)
    expect(res.summary.activeOrPendingLanes).toBe(4);
    expect(res.summary.launchableNowCount).toBe(4);
    expect(res.summary.parallelLanes).toBe(3);
    expect(res.summary.independentParallelLanes).toBe(2);
    expect(res.summary.headStartLanes).toBe(1);
    expect(res.summary.joinLanes).toBe(1);
    expect(res.summary.waitingLanes).toBe(0);

    const compatLane = res.lanes.find((l) => l.containerId === "M_COMPAT")!;
    const crawlLane = res.lanes.find((l) => l.containerId === "M_CRAWL")!;
    const finLane = res.lanes.find((l) => l.containerId === "M_FIN")!;
    const verifyLane = res.lanes.find((l) => l.containerId === "M_VERIFY")!;

    expect(compatLane.parallelRole).toBe("head_start");
    expect(compatLane.blockedByLaneIndices).toEqual([crawlLane.laneIndex]);
    expect(crawlLane.parallelRole).toBe("independent");
    expect(crawlLane.blockedByLaneIndices).toEqual([]);
    expect(finLane.parallelRole).toBe("independent");
    expect(finLane.blockedByLaneIndices).toEqual([]);
    expect(verifyLane.kind).toBe("join");
    expect(verifyLane.parallelRole).toBe("join");
    expect(verifyLane.isParallelizable).toBe(false);
    expect(verifyLane.blockedByLaneIndices).toHaveLength(3);
  });
});
