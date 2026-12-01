import { useEffect, useState } from "react";
import { LinkedGraphSchema, type Node, type Status } from "@tchain/core";
import { useWorkbenchStore } from "../store.js";
import { linkedGraphProgress, linkedGraphWarnings } from "../linkedGraph.js";
import { formatFullLocalTime, formatRelativeTime } from "../utils/time.js";
import { STATUS_META } from "./statusMeta.js";
import { LinkedGraphPortal } from "./LinkedGraphPortal.js";

export function LinkedGraphInspector({ node, effectiveStatus, canEdit }: { node: Node; effectiveStatus: Status; canEdit: boolean }) {
  const graphs = useWorkbenchStore((s) => s.graphs);
  const submitOps = useWorkbenchStore((s) => s.submitOps);
  const mutating = useWorkbenchStore((s) => s.mutating);
  const showToast = useWorkbenchStore((s) => s.showToast);
  const [graphId, setGraphId] = useState(node.linkedGraph?.graphId ?? "");
  const [nodeId, setNodeId] = useState(node.linkedGraph?.nodeId ?? "");
  const [label, setLabel] = useState(node.linkedGraph?.label ?? "");
  useEffect(() => {
    setGraphId(node.linkedGraph?.graphId ?? "");
    setNodeId(node.linkedGraph?.nodeId ?? "");
    setLabel(node.linkedGraph?.label ?? "");
  }, [node.linkedGraph?.graphId, node.linkedGraph?.nodeId, node.linkedGraph?.label]);
  const target = graphs.find((g) => g.id === node.linkedGraph?.graphId);
  const progress = linkedGraphProgress(target);
  const warnings = linkedGraphWarnings(effectiveStatus, target);
  const draft = graphId ? { graphId, ...(nodeId.trim() ? { nodeId: nodeId.trim() } : {}), ...(label.trim() ? { label: label.trim() } : {}) } : undefined;
  const dirty = JSON.stringify(draft) !== JSON.stringify(node.linkedGraph);
  const save = async () => {
    if (draft && !LinkedGraphSchema.safeParse(draft).success) {
      showToast("error", "子图谱引用格式无效，请检查目标节点 ID");
      return;
    }
    await submitOps([{ op: "update_node", id: node.id, set: { linkedGraph: draft ?? null } }], { label: `已更新 ${node.id} 的关联子图谱` });
  };
  if (!canEdit && !node.linkedGraph) return null;
  return <section className="tc-insp-section tc-linked-inspector">
    <div className="tc-insp-section-label">关联子图谱</div>
    {node.linkedGraph && <div className="tc-linked-detail">
      <strong>{target?.title ?? node.linkedGraph.graphId}</strong>
      <code>{node.linkedGraph.graphId}{node.linkedGraph.nodeId ? `#${node.linkedGraph.nodeId}` : ""}</code>
      <LinkedGraphPortal node={node} effectiveStatus={effectiveStatus} />
      {progress && <div className="tc-linked-distribution" aria-label="子图谱状态分布">
        {(["todo", "active", "blocked", "done", "parked", "discarded"] as const).filter((status) => progress.counts[status] > 0).map((status) => <span key={status} title={`${STATUS_META[status].shortLabel} ${progress.counts[status]}`} style={{ flex: progress.counts[status], background: STATUS_META[status].accent }} />)}
      </div>}
      {progress && <div className="tc-linked-counts">{(["todo", "active", "blocked", "done", "parked", "discarded"] as const).map((status) => <span key={status}>{STATUS_META[status].shortLabel} {progress.counts[status]}</span>)}</div>}
      {target?.valid && target.lastUpdatedAt && <span title={formatFullLocalTime(target.lastUpdatedAt)}>最近更新：{formatRelativeTime(target.lastUpdatedAt)}</span>}
      {canEdit && warnings.length > 0 && <div className="tc-linked-warnings">
        {warnings.map((warning) => <p key={warning}>{warning}</p>)}
        {target?.derivedStatus && <button type="button" className="tc-btn tc-btn-ghost tc-btn-sm" disabled={mutating || node.status === target.derivedStatus}
          onClick={() => void submitOps([{ op: "update_node", id: node.id, set: { status: target.derivedStatus! } }], { label: `已同步 ${node.id} 的子图谱状态` })}>
          同步状态为 {STATUS_META[target.derivedStatus].shortLabel}
        </button>}
      </div>}
      <button type="button" className="tc-btn tc-btn-primary tc-btn-sm" onClick={() => void useWorkbenchStore.getState().openLinkedGraph(node.id)}>打开子图谱 ↗</button>
    </div>}
    {canEdit && <div className="tc-linked-form">
      <label>目标图谱<select aria-label="关联子图谱" className="tc-input" value={graphId} onChange={(e) => setGraphId(e.target.value)}>
        <option value="">不关联子图谱</option>
        {graphId && !graphs.some((g) => g.id === graphId) && <option value={graphId}>{graphId}（缺失）</option>}
        {graphs.map((g) => <option key={g.id} value={g.id}>{g.title} ({g.id}){g.valid ? "" : " · 存在错误"}</option>)}
      </select></label>
      {graphId && <>
        <label>目标节点（可选）<input className="tc-input" value={nodeId} placeholder="例如 TaskA" onChange={(e) => setNodeId(e.target.value)} /></label>
        <label>入口文案（可选）<input className="tc-input" value={label} placeholder="默认显示图谱标题" onChange={(e) => setLabel(e.target.value)} /></label>
      </>}
      {dirty && <button type="button" className="tc-btn tc-btn-primary tc-btn-sm" disabled={mutating} onClick={() => void save()}>保存关联</button>}
      {node.linkedGraph && <button type="button" className="tc-btn tc-btn-ghost tc-btn-sm" disabled={mutating} onClick={() => void submitOps([{ op: "update_node", id: node.id, set: { linkedGraph: null } }], { label: `已清除 ${node.id} 的关联子图谱` })}>清除关联</button>}
    </div>}
  </section>;
}
