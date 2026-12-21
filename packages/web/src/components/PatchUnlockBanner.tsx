import { useEffect, useMemo, useState } from "react";
import { deriveGraph, isNonTerminalStatus, type Graph, type Status } from "@tchain/core";
import { ChevronDown, ChevronUp, LocateFixed, Unlock, X } from "lucide-react";
import { useWorkbenchStore, type PatchUnlockNotice } from "../store.js";
import { NodeDispatchButton } from "./NodeDispatchButton.js";
import { STATUS_META } from "./statusMeta.js";

const DEFAULT_VISIBLE_LIMIT = 5;

export interface ResolvedUnlockedBannerItem {
  id: string;
  title: string;
  exists: boolean;
  dispatchable: boolean;
  status?: Status;
}

export function resolveUnlockedBannerItems(
  graph: Graph | null,
  notice: PatchUnlockNotice | null
): ResolvedUnlockedBannerItem[] {
  if (!graph || !notice || graph.id !== notice.graphId || notice.nodes.length === 0) {
    return [];
  }
  const derived = deriveGraph(graph);
  return notice.nodes.map((entry) => {
    const liveNode = derived.nodeMap.get(entry.id);
    if (!liveNode) {
      return {
        id: entry.id,
        title: entry.title,
        exists: false,
        dispatchable: false
      };
    }
    const status = derived.effectiveStatus.get(liveNode.id) ?? liveNode.status ?? "todo";
    const dispatchable = !derived.isContainer.has(liveNode.id) && isNonTerminalStatus(status);
    return {
      id: liveNode.id,
      title: liveNode.title,
      exists: true,
      dispatchable,
      status
    };
  });
}

export function PatchUnlockBanner() {
  const graph = useWorkbenchStore((s) => s.graph);
  const view = useWorkbenchStore((s) => s.view);
  const activeWorkspaceId = useWorkbenchStore((s) => s.activeWorkspaceId);
  const patchUnlockNotice = useWorkbenchStore((s) => s.patchUnlockNotice);
  const dismissPatchUnlockNotice = useWorkbenchStore((s) => s.dismissPatchUnlockNotice);
  const jumpToNode = useWorkbenchStore((s) => s.jumpToNode);
  const showToast = useWorkbenchStore((s) => s.showToast);

  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    setExpanded(false);
  }, [patchUnlockNotice?.patchId]);

  const items = useMemo(
    () => resolveUnlockedBannerItems(graph, patchUnlockNotice),
    [graph, patchUnlockNotice]
  );

  if (!patchUnlockNotice || !graph || view === "report" || view === "spine" || items.length === 0) {
    return null;
  }

  const displayedItems = expanded ? items : items.slice(0, DEFAULT_VISIBLE_LIMIT);
  const hiddenCount = Math.max(0, items.length - DEFAULT_VISIBLE_LIMIT);
  const previewIds = items.slice(0, 3).map((item) => item.id);

  return (
    <section
      className="tc-unlock-banner"
      role="region"
      aria-label="Patch 审批下游解锁联动"
    >
      <div className="tc-unlock-banner-head">
        <div className="tc-unlock-banner-summary">
          <span className="tc-unlock-banner-icon" aria-hidden="true">
            <Unlock size={14} />
          </span>
          <span className="tc-unlock-banner-text">
            已批准 Patch，新解锁 <strong>{items.length}</strong> 项下游任务：
            <span className="tc-unlock-banner-ids">
              {previewIds.map((id, idx) => (
                <span key={id}>
                  {idx > 0 ? "、" : ""}
                  <code>{id}</code>
                </span>
              ))}
              {items.length > previewIds.length ? ` 等` : ""}
            </span>
          </span>
        </div>
        <button
          type="button"
          className="tc-icon-btn tc-unlock-close-btn"
          title="关闭解锁提示条"
          aria-label="关闭解锁提示条"
          onClick={dismissPatchUnlockNotice}
        >
          <X size={14} />
        </button>
      </div>

      <div className="tc-unlock-list">
        {displayedItems.map((item) => (
          <div key={item.id} className="tc-unlock-row">
            <button
              type="button"
              className="tc-unlock-node-btn"
              disabled={!item.exists}
              title={item.exists ? `定位节点 ${item.id}：${item.title}` : `节点 ${item.id} 已移除`}
              onClick={() => item.exists && jumpToNode(item.id)}
            >
              <code className="tc-unlock-node-id">{item.id}</code>
              <span className="tc-unlock-node-title">{item.title}</span>
            </button>

            <div className="tc-unlock-row-actions">
              {item.exists ? (
                <button
                  type="button"
                  className="tc-runtime-mini-btn"
                  title={`在画布中聚焦并打开 ${item.id} 详情`}
                  onClick={() => jumpToNode(item.id)}
                >
                  <LocateFixed size={12} />
                  <span>定位节点</span>
                </button>
              ) : (
                <span className="tc-unlock-status-tag">已移除</span>
              )}

              {item.dispatchable ? (
                <NodeDispatchButton
                  graph={graph}
                  nodeId={item.id}
                  workspaceId={activeWorkspaceId}
                  onNotify={showToast}
                  compact
                  menuPlacement="up"
                  menuAlign="right"
                />
              ) : item.exists && item.status ? (
                <span className="tc-unlock-status-tag">
                  {STATUS_META[item.status].shortLabel}
                </span>
              ) : null}
            </div>
          </div>
        ))}
      </div>

      {hiddenCount > 0 && (
        <button
          type="button"
          className="tc-unlock-expand-btn"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? (
            <>
              <ChevronUp size={12} />
              <span>收起其余 {hiddenCount} 项</span>
            </>
          ) : (
            <>
              <ChevronDown size={12} />
              <span>展开其余 {hiddenCount} 项新解锁任务</span>
            </>
          )}
        </button>
      )}
    </section>
  );
}
