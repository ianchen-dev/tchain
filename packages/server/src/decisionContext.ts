import type {
  DecisionContextOptions,
  Graph,
  HistorySnapshotEntry,
  PatchEvaluation,
  SnapshotCoverageInfo
} from "@tchain/core";
import { resolveSafeWorkspaceFile } from "./files.js";
import { listPendingPatches, loadDecisionHistorySnapshots } from "./storage.js";

function makeWorkspaceSafeFileExists(root: string): (path: string) => boolean {
  const files = new Map<string, boolean>();
  return (path: string) => {
    if (!files.has(path)) {
      // The inspector link must be usable through the workspace file route.
      files.set(path, resolveSafeWorkspaceFile(root, path).ok);
    }
    return files.get(path)!;
  };
}

/** Scope each read to the resolved workspace, even when graph and record IDs coincide. */
export function decisionContextOptions(
  root: string, graphId: string, pending = listPendingPatches(root, graphId)
): DecisionContextOptions {
  const evaluations = new Map<string, PatchEvaluation>();
  for (const { patch, evaluation } of pending) if (evaluation) evaluations.set(patch.id, evaluation);
  return {
    pendingPatches: pending.map(item => item.patch),
    evaluations,
    fileExists: makeWorkspaceSafeFileExists(root)
  };
}

export function decisionHistoryOptions(
  root: string,
  graph: Graph
): {
  snapshots?: HistorySnapshotEntry[];
  snapshotCoverage?: SnapshotCoverageInfo;
  fileExists?: (path: string) => boolean;
} {
  if (graph.schemaVersion === 1 || !graph.records?.some(r => r.type === "decision")) {
    return {};
  }
  const { snapshots, snapshotCoverage } = loadDecisionHistorySnapshots(root, graph.id);
  return {
    snapshots,
    snapshotCoverage,
    fileExists: makeWorkspaceSafeFileExists(root)
  };
}

export function workspaceDecisionHistoryOptions(
  root: string,
  graphs: readonly Graph[]
): {
  snapshotsByGraph?: Record<
    string,
    {
      snapshots: HistorySnapshotEntry[];
      snapshotCoverage: SnapshotCoverageInfo;
    }
  >;
  fileExists?: (path: string) => boolean;
} {
  const snapshotsByGraph: Record<
    string,
    {
      snapshots: HistorySnapshotEntry[];
      snapshotCoverage: SnapshotCoverageInfo;
    }
  > = {};
  let hasAny = false;
  for (const graph of graphs) {
    if (graph.schemaVersion === 1 || !graph.records?.some(r => r.type === "decision")) {
      continue;
    }
    snapshotsByGraph[graph.id] = loadDecisionHistorySnapshots(root, graph.id);
    hasAny = true;
  }
  if (!hasAny) return {};
  return {
    snapshotsByGraph,
    fileExists: makeWorkspaceSafeFileExists(root)
  };
}
