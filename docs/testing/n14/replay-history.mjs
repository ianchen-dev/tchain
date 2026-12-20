// Read-only replay of N14_HISTORY (`compileDecisionHistory`) against a real workspace graph and its retained history snapshots.
// Usage: node docs/testing/n14/replay-history.mjs <workspaceRoot> <graphId>
import fs from "node:fs";
import path from "node:path";
import { compileDecisionHistory } from "../../../packages/core/dist/index.js";

const workspaceRoot = process.argv[2];
const graphId = process.argv[3];
if (!workspaceRoot || !graphId) {
  console.error("Usage: node replay-history.mjs <workspaceRoot> <graphId>");
  process.exit(1);
}

const tcRoot = path.join(workspaceRoot, ".thoughtchain");
const graphPath = path.join(tcRoot, "graphs", `${graphId}.tgraph.json`);
const histDir = path.join(tcRoot, "history", graphId);
const indexPath = path.join(histDir, "index.json");

const graph = JSON.parse(fs.readFileSync(graphPath, "utf8"));
const snapshots = [];
let earliestRev;
let latestRev;
if (fs.existsSync(indexPath)) {
  const index = JSON.parse(fs.readFileSync(indexPath, "utf8"));
  const entries = Array.isArray(index) ? index : (index.entries ?? []);
  for (const e of entries) {
    const revFile = path.join(histDir, `rev-${String(e.rev).padStart(4, "0")}.json`);
    if (!fs.existsSync(revFile)) continue;
    snapshots.push({
      rev: e.rev,
      at: e.at,
      title: e.title,
      graph: JSON.parse(fs.readFileSync(revFile, "utf8"))
    });
  }
  if (entries.length) {
    earliestRev = entries[0].rev;
    latestRev = entries[entries.length - 1].rev;
  }
}

const full = compileDecisionHistory(graph, {
  snapshots,
  snapshotCoverage: {
    earliestRetainedRev: earliestRev,
    latestRetainedRev: latestRev,
    truncated: (earliestRev ?? 1) > 1
  },
  window: {
    sinceIso: "2026-12-12T00:00:00.000Z",
    untilIso: "2026-12-19T23:59:59.000Z"
  }
});

const q4 = compileDecisionHistory(graph, {
  nodeId: "Q4",
  snapshots,
  snapshotCoverage: {
    earliestRetainedRev: earliestRev,
    latestRetainedRev: latestRev,
    truncated: (earliestRev ?? 1) > 1
  }
});

const summary = {
  graphId: full.graphId,
  schemaVersion: full.schemaVersion,
  snapshotStatus: full.snapshotStatus,
  topicCount: full.topics.length,
  inferredTradeoffCount: full.inferredTradeoffs.length,
  deduplicatedImplementedCount: full.deduplicatedEffects.entries.length,
  excludedNonAttributedCount: full.deduplicatedEffects.excludedNonAttributedCount,
  topics: full.topics.map(t => ({
    topic: t.topic,
    scope: t.scope,
    versions: t.versions.map(v => ({
      v: v.versionNumber,
      id: v.decision.id,
      current: v.isCurrent,
      choice: v.decision.choice,
      reasonStatus: v.reasonStatus,
      basisOnlyEstimates: v.basisOnlyEstimates,
      directBasisCount: v.directBasis.length,
      relatedBackgroundCount: v.relatedBackground.length,
      alternatives: v.alternatives.map(a => `${a.kind}:${a.id}`),
      occurredAt: v.timestamps.occurredAt,
      isBackfill: v.timestamps.isBackfill,
      effects: v.effects.map(e => ({
        attribution: e.attribution,
        countsAsImplemented: e.countsAsImplemented,
        range: e.snapshotRange,
        counts: e.counts,
        note: e.note
      }))
    }))
  })),
  windowBuckets: full.windowBuckets && {
    decided: full.windowBuckets.decided.map(e => `${e.topic} (${e.occurredAt ?? "unknown"})`),
    backfilled: full.windowBuckets.backfilled.map(e => `${e.topic} (occurred=${e.occurredAt ?? "unknown"})`),
    implemented: full.windowBuckets.implemented.map(e => e.topic)
  },
  q4View: q4.topics.map(t => ({
    topic: t.topic,
    versions: t.versions.length,
    currentDirectBasis: t.currentVersion?.directBasis.map(b => `${b.id}(${b.kind})`),
    currentRelatedBg: t.currentVersion?.relatedBackground.map(r => r.topic),
    currentEffects: t.currentVersion?.effects.map(e => ({
      attribution: e.attribution,
      range: e.snapshotRange,
      addedNodeIds: e.effect.addedNodeIds,
      addedEdgeKeys: e.effect.addedEdgeKeys,
      removedEdgeKeys: e.effect.removedEdgeKeys
    })),
    currentReasonStatus: t.currentVersion?.reasonStatus,
    verification: t.currentVersion?.verification.status
  }))
};

console.log(JSON.stringify(summary, null, 2));
