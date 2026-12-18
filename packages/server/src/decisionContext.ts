import type { DecisionContextOptions, PatchEvaluation } from "@tchain/core";
import { resolveSafeWorkspaceFile } from "./files.js";
import { listPendingPatches } from "./storage.js";

/** Scope each read to the resolved workspace, even when graph and record IDs coincide. */
export function decisionContextOptions(
  root: string, graphId: string, pending = listPendingPatches(root, graphId)
): DecisionContextOptions {
  const files = new Map<string, boolean>();
  const evaluations = new Map<string, PatchEvaluation>();
  for (const { patch, evaluation } of pending) if (evaluation) evaluations.set(patch.id, evaluation);
  return {
    pendingPatches: pending.map(item => item.patch),
    evaluations,
    fileExists(path) {
      if (!files.has(path)) {
        // The inspector link must be usable through the workspace file route.
        files.set(path, resolveSafeWorkspaceFile(root, path).ok);
      }
      return files.get(path)!;
    }
  };
}
