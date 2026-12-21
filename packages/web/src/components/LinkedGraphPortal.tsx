import type { Node, Status } from "@tchain/core";
import { ExternalLink, Network } from "lucide-react";
import { useWorkbenchStore } from "../store.js";
import { linkedGraphProgress, linkedGraphWarnings } from "../linkedGraph.js";
import { STATUS_META } from "./statusMeta.js";

export function LinkedGraphPortal({ node, effectiveStatus, compact = false }: {
  node: Node; effectiveStatus: Status; compact?: boolean;
}) {
  const target = useWorkbenchStore((s) => s.graphs.find((g) => g.id === node.linkedGraph?.graphId));
  const openLinkedGraph = useWorkbenchStore((s) => s.openLinkedGraph);
  const view = useWorkbenchStore((s) => s.view);
  const isReport = view === "report";
  const isPresentation = isReport || view === "spine";
  if (!node.linkedGraph) return null;
  const link = node.linkedGraph;
  const progress = linkedGraphProgress(target);
  const warnings = linkedGraphWarnings(effectiveStatus, target);
  const problem = !target ? "目标图谱缺失" : !target.valid ? "目标图谱存在错误" : null;
  const title = link.label || target?.title || link.graphId;
  const hints = !isPresentation ? [
    ...warnings,
    ...(target?.pendingPatchCount ? [`${target.pendingPatchCount} 个待审 Patch`] : []),
    ...(target?.hasExternalChange ? ["存在外部变更"] : [])
  ] : [];
  return (
    <button type="button" className={`tc-linked-portal nodrag nopan ${compact ? "tc-linked-compact" : ""} ${problem ? "tc-linked-unavailable" : ""}`}
      aria-label={`打开子图谱：${title}`}
      title={[`${link.graphId}${link.nodeId ? `#${link.nodeId}` : ""}`, problem, problem ? target?.lastError?.message : null, ...hints].filter(Boolean).join("\n")}
      onClick={(event) => { event.stopPropagation(); void openLinkedGraph(node.id); }}
      onDoubleClick={(event) => event.stopPropagation()}>
      <span className="tc-linked-title"><Network size={12} /><span>{compact ? "子图谱" : title}</span></span>
      {problem ? <span className="tc-linked-problem">{problem}</span> : progress ? <>
        {progress.total > 0 && <>
          {!compact && <span className="tc-linked-meter" role="progressbar" aria-label="子图谱完成度" aria-valuenow={progress.done} aria-valuemin={0} aria-valuemax={progress.total}><i style={{ width: `${progress.ratio * 100}%` }} /></span>}
          <span>{progress.done}/{progress.total}{isReport && !compact ? " 完成" : ""}</span>
        </>}
        {progress.counts.active > 0 && <span className="tc-linked-active">🔥 {progress.counts.active}</span>}
        {progress.counts.blocked > 0 && <span className="tc-linked-blocked">🚧 {progress.counts.blocked}</span>}
        {progress.total === 0 && target?.derivedStatus && <span>{STATUS_META[target.derivedStatus].shortLabel}</span>}
        {progress.total === 0 && !target?.derivedStatus && <span>空图谱</span>}
      </> : <span>空图谱</span>}
      {hints.length > 0 && <span className="tc-linked-hint" aria-label={hints.join("；")}>•</span>}
      <ExternalLink size={11} />
    </button>
  );
}
