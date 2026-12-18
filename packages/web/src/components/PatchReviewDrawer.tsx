import { useMemo } from "react";
import {
  applySelectedPatchOps,
  ApplyError,
  patchItemCount,
  normalizeMultilineText,
  type Graph,
  type Op,
  type PatchOp
} from "@tchain/core";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  FileWarning,
  GitPullRequest,
  Link2,
  LocateFixed,
  RotateCcw,
  ShieldAlert,
  Trash2,
  X
} from "lucide-react";
import { useWorkbenchStore } from "../store.js";
import { RecordPlanReview } from "./RecordPlanReview.js";
import { NODE_TYPE_META, STATUS_META } from "./statusMeta.js";
import { formatFullLocalTime, formatRelativeTime, formatShortLocalTime } from "../utils/time.js";
import {
  buildCompactTextDiffSnippet,
  diffAttachments,
  diffMetrics,
  formatLinkedGraphValue,
  isLongTextField,
  summarizeAttachmentsDiff,
  summarizeMetricsDiff
} from "../utils/patchDiff.js";
import { OP_FIELD_LABELS, PatchOpDetailPane } from "./PatchOpDetailPane.js";

function formatShortScalar(field: string, val: unknown): string {
  if (val === null || val === undefined) return "空";
  if (field === "report" && typeof val === "boolean") {
    return val ? "汇报可见" : "汇报隐藏";
  }
  if (field === "linkedGraph") {
    return formatLinkedGraphValue(val);
  }
  if (typeof val === "string") {
    if (val in STATUS_META) {
      return STATUS_META[val as keyof typeof STATUS_META].shortLabel;
    }
    if (val in NODE_TYPE_META) {
      return NODE_TYPE_META[val as keyof typeof NODE_TYPE_META].label;
    }
    const normalized = normalizeMultilineText(val);
    return normalized.length > 48 ? `${normalized.slice(0, 48)}…` : normalized;
  }
  if (Array.isArray(val)) return `${val.length} 项`;
  return JSON.stringify(val);
}

export function describeOpHeading(op: Op | PatchOp): {
  badge: string;
  badgeClass: string;
  title: string;
  targetNodeId?: string;
} {
  if (op.op === "add_node") {
    return {
      badge: "+ 节点",
      badgeClass: "tc-op-badge-add",
      title: `${op.node.id} ${op.node.title}`,
      targetNodeId: op.node.id
    };
  }
  if (op.op === "update_node") {
    return {
      badge: "~ 修改",
      badgeClass: "tc-op-badge-mod",
      title: `更新节点 ${op.id}`,
      targetNodeId: op.id
    };
  }
  if (op.op === "remove_node") {
    return {
      badge: op.cascade ? "- 级联删" : "- 拆散删",
      badgeClass: "tc-op-badge-del",
      title: `删除节点 ${op.id}`,
      targetNodeId: op.id
    };
  }
  if (op.op === "add_edge") {
    return {
      badge: "+ 连线",
      badgeClass: "tc-op-badge-add",
      title: `${op.source} → ${op.target}${op.kind && op.kind !== "flow" ? ` (${op.kind})` : ""}`,
      targetNodeId: op.target
    };
  }
  return {
    badge: "- 删边",
    badgeClass: "tc-op-badge-del",
    title: `移除连线 ${op.source} → ${op.target}`,
    targetNodeId: op.source
  };
}

function CompactTextDiffRow({
  fieldLabel,
  before,
  after
}: {
  fieldLabel: string;
  before: unknown;
  after: unknown;
}) {
  const snippet = useMemo(
    () => buildCompactTextDiffSnippet(before, after),
    [before, after]
  );

  return (
    <div className="tc-op-diff-block">
      <div className="tc-op-diff-block-head">
        <span className="tc-op-field">{fieldLabel}</span>
        <span className="tc-op-diff-meta">
          {snippet.stats.addedChars > 0 && (
            <span className="tc-diff-stat-add">+{snippet.stats.addedChars}</span>
          )}
          {snippet.stats.removedChars > 0 && (
            <span className="tc-diff-stat-del">-{snippet.stats.removedChars}</span>
          )}
          {snippet.truncated && <span className="tc-op-diff-more">点击查看全文</span>}
        </span>
      </div>
      <div className="tc-op-snippet">
        {snippet.segments.length === 0 ? (
          <span className="tc-op-snippet-empty">空</span>
        ) : (
          snippet.segments.map((seg, i) =>
            seg.kind === "remove" ? (
              <del key={i} className="tc-diff-inline-del">
                {seg.text}
              </del>
            ) : seg.kind === "add" ? (
              <ins key={i} className="tc-diff-inline-add">
                {seg.text}
              </ins>
            ) : (
              <span key={i} className="tc-op-snippet-eq">
                {seg.text}
              </span>
            )
          )
        )}
      </div>
    </div>
  );
}

function CompactStructuredSummaryRow({
  fieldLabel,
  summary
}: {
  fieldLabel: string;
  summary: {
    added: number;
    modified: number;
    removed: number;
    unchanged: number;
    highlights: string[];
  };
}) {
  const totalChanged = summary.added + summary.modified + summary.removed;
  const counts: string[] = [];
  if (summary.added > 0) counts.push(`+${summary.added}`);
  if (summary.modified > 0) counts.push(`~${summary.modified}`);
  if (summary.removed > 0) counts.push(`-${summary.removed}`);

  return (
    <div className="tc-op-diff-block">
      <div className="tc-op-diff-block-head">
        <span className="tc-op-field">{fieldLabel}</span>
        <span className="tc-op-diff-meta">
          {counts.length > 0 ? (
            <span className="tc-op-struct-counts">{counts.join(" / ")} 项变更</span>
          ) : (
            <span className="tc-op-struct-counts">顺序调整</span>
          )}
        </span>
      </div>
      {summary.highlights.length > 0 && (
        <div className="tc-op-struct-highlights">
          {summary.highlights.map((line, i) => (
            <div key={i} className="tc-op-struct-line">
              {line}
            </div>
          ))}
          {totalChanged > summary.highlights.length && (
            <div className="tc-op-struct-more">
              …另 {totalChanged - summary.highlights.length} 项，点击查看详情
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function OpDiffDetails({ op, graph }: { op: PatchOp; graph: Graph | null }) {
  if (op.op === "add_node") {
    const conclusion = op.node.conclusion ? normalizeMultilineText(op.node.conclusion) : "";
    const description = op.node.description ? normalizeMultilineText(op.node.description) : "";
    return (
      <div className="tc-op-details">
        <div>
          类型：<strong>{NODE_TYPE_META[op.node.type].label}</strong>
          {op.node.status && (
            <>
              {" · "}状态：<strong>{STATUS_META[op.node.status].shortLabel}</strong>
            </>
          )}
          {op.node.parentId && (
            <>
              {" · "}归属：<code>{op.node.parentId}</code>
            </>
          )}
          {op.node.metrics && op.node.metrics.length > 0 && (
            <>
              {" · "}指标：<strong>{op.node.metrics.length} 项</strong>
            </>
          )}
          {op.node.attachments && op.node.attachments.length > 0 && (
            <>
              {" · "}文档：<strong>{op.node.attachments.length} 篇</strong>
            </>
          )}
        </div>
        {conclusion && (
          <div className="tc-op-subline tc-op-subline-clamp">结论：{conclusion}</div>
        )}
        {description && (
          <div className="tc-op-subline tc-op-subline-clamp">说明：{description}</div>
        )}
      </div>
    );
  }

  if (op.op === "update_node") {
    const rows: Array<{ field: string; before: unknown; after: unknown }> = [];
    const before = op.before ?? {};
    const curNode = graph?.nodes.find((n) => n.id === op.id) as
      | Record<string, unknown>
      | undefined;
    for (const [k, v] of Object.entries(op.set ?? {})) {
      const hasBefore = Object.prototype.hasOwnProperty.call(before, k);
      rows.push({ field: k, before: hasBefore ? before[k] : (curNode?.[k] ?? null), after: v });
    }
    for (const field of op.unset ?? []) {
      const hasBefore = Object.prototype.hasOwnProperty.call(before, field);
      rows.push({
        field,
        before: hasBefore ? before[field] : (curNode?.[field] ?? null),
        after: null
      });
    }
    return (
      <div className="tc-op-details">
        {rows.map((r) => {
          const fieldLabel = OP_FIELD_LABELS[r.field] ?? r.field;
          if (r.field === "metrics") {
            const summary = summarizeMetricsDiff(diffMetrics(r.before, r.after));
            return (
              <CompactStructuredSummaryRow
                key={r.field}
                fieldLabel={fieldLabel}
                summary={summary}
              />
            );
          }
          if (r.field === "attachments") {
            const summary = summarizeAttachmentsDiff(diffAttachments(r.before, r.after));
            return (
              <CompactStructuredSummaryRow
                key={r.field}
                fieldLabel={fieldLabel}
                summary={summary}
              />
            );
          }
          if (r.field !== "linkedGraph" && isLongTextField(r.field, r.before, r.after)) {
            return (
              <CompactTextDiffRow
                key={r.field}
                fieldLabel={fieldLabel}
                before={r.before}
                after={r.after}
              />
            );
          }
          return (
            <div key={r.field} className="tc-op-diff-row">
              <span className="tc-op-field">{fieldLabel}</span>
              <span className="tc-op-before">{formatShortScalar(r.field, r.before)}</span>
              <span className="tc-op-arrow">→</span>
              <span className="tc-op-after">{formatShortScalar(r.field, r.after)}</span>
            </div>
          );
        })}
      </div>
    );
  }

  if (op.op === "remove_node") {
    return (
      <div className="tc-op-details">
        {op.before?.title ? <div>原节点：{String(op.before.title)}</div> : null}
        <div className="tc-op-subline">
          模式：{op.cascade ? "级联删除整个子树及关联边" : "仅拆散容器（子节点保留上移）"}
        </div>
      </div>
    );
  }

  return null;
}

export function PatchReviewDrawer() {
  const graph = useWorkbenchStore((s) => s.graph);
  const reviewTarget = useWorkbenchStore((s) => s.reviewTarget);
  const pendingPatches = useWorkbenchStore((s) => s.pendingPatches);
  const pendingExternalChange = useWorkbenchStore((s) => s.pendingExternalChange);
  const reviewSelectedIndices = useWorkbenchStore((s) => s.reviewSelectedIndices);
  const reviewDetailOpIndex = useWorkbenchStore((s) => s.reviewDetailOpIndex);
  const reviewDetailFullscreen = useWorkbenchStore((s) => s.reviewDetailFullscreen);
  const mutating = useWorkbenchStore((s) => s.mutating);

  const openPatchReview = useWorkbenchStore((s) => s.openPatchReview);
  const closeReview = useWorkbenchStore((s) => s.closeReview);
  const openReviewOpDetail = useWorkbenchStore((s) => s.openReviewOpDetail);
  const closeReviewOpDetail = useWorkbenchStore((s) => s.closeReviewOpDetail);
  const toggleReviewDetailFullscreen = useWorkbenchStore((s) => s.toggleReviewDetailFullscreen);
  const toggleReviewOp = useWorkbenchStore((s) => s.toggleReviewOp);
  const selectAllReviewOps = useWorkbenchStore((s) => s.selectAllReviewOps);
  const applyActivePatch = useWorkbenchStore((s) => s.applyActivePatch);
  const rejectActivePatch = useWorkbenchStore((s) => s.rejectActivePatch);
  const acceptExternalChange = useWorkbenchStore((s) => s.acceptExternalChange);
  const revertExternalChange = useWorkbenchStore((s) => s.revertExternalChange);
  const jumpToNode = useWorkbenchStore((s) => s.jumpToNode);
  const selectNode = useWorkbenchStore((s) => s.selectNode);

  const activePatchItem = useMemo(() => {
    if (reviewTarget?.kind !== "patch") return null;
    return pendingPatches.find((p) => p.patch.id === reviewTarget.patchId) ?? null;
  }, [reviewTarget, pendingPatches]);

  const { previewGraph, previewValidationError, recordsOnlyError, recordCount } = useMemo(() => {
    const base = { previewGraph: graph, previewValidationError: null, recordsOnlyError: null, recordCount: 0 };
    if (!graph) return base;
    if (reviewTarget?.kind === "external" && pendingExternalChange) {
      return { ...base, previewGraph: pendingExternalChange.nextGraph };
    }
    if (!activePatchItem || !reviewSelectedIndices.length) return base;
    const { patch } = activePatchItem;
    const preview = (indices: number[]) => {
      try {
        return { previewGraph: applySelectedPatchOps(graph, patch, indices).graph, previewValidationError: null };
      } catch (err) {
        const reason = err instanceof ApplyError ? err.diagnostics[0]?.message : null;
        return { previewGraph: graph, previewValidationError: reason ?? (err instanceof Error ? err.message : String(err)) };
      }
    };
    const selected = preview(reviewSelectedIndices);
    const records = reviewSelectedIndices.filter(i => i >= patch.ops.length);
    return { ...selected, recordCount: records.length, recordsOnlyError:
      !records.length ? null : records.length === reviewSelectedIndices.length
        ? selected.previewValidationError : preview(records).previewValidationError };
  }, [graph, reviewTarget, pendingExternalChange, activePatchItem, reviewSelectedIndices]);

  if (!reviewTarget) return null;

  const handleOpenDetail = (idx: number, targetNodeId?: string) => {
    openReviewOpDetail(idx);
    if (targetNodeId) {
      selectNode(targetNodeId);
    }
  };

  // ── External Direct Edit Review ──────────────────────────────────────────
  if (reviewTarget.kind === "external") {
    if (!pendingExternalChange) return null;
    const extOps = pendingExternalChange.ops;
    const activeDetailOp =
      reviewDetailOpIndex !== null ? (extOps[reviewDetailOpIndex] ?? null) : null;
    const activeDetailHead = activeDetailOp ? describeOpHeading(activeDetailOp) : null;

    return (
      <aside
        className={`tc-right-dock tc-review-dock ${activeDetailOp ? "tc-review-dock-wide" : ""} ${
          activeDetailOp && reviewDetailFullscreen ? "tc-right-dock-fullscreen" : ""
        }`.trim()}
        aria-label="外部变更审查"
      >
        {activeDetailOp && activeDetailHead && reviewDetailOpIndex !== null && (
          <PatchOpDetailPane
            ops={extOps}
            index={reviewDetailOpIndex}
            op={activeDetailOp}
            heading={activeDetailHead}
            graph={graph}
            previewGraph={previewGraph}
            mode="external"
            fullscreen={reviewDetailFullscreen}
            onToggleFullscreen={toggleReviewDetailFullscreen}
            onNavigateIndex={(nextIdx) => {
              const nextOp = extOps[nextIdx];
              if (nextOp) handleOpenDetail(nextIdx, describeOpHeading(nextOp).targetNodeId);
            }}
            onJumpToNode={jumpToNode}
            onClose={closeReviewOpDetail}
          />
        )}

        <div className="tc-inspector tc-review-inspector">
          <div className="tc-inspector-header tc-review-header-ext">
            <div className="tc-inspector-badges">
              <FileWarning size={15} />
              <strong>外部文件修改审查</strong>
            </div>
            <button
              type="button"
              className="tc-icon-btn"
              title="退出审查"
              onClick={closeReview}
            >
              <X size={15} />
            </button>
          </div>

          <div className="tc-inspector-body">
            <div className="tc-review-meta-card">
              <div className="tc-review-title">检测到绕过受控管线的直接文件编辑</div>
              <div className="tc-review-sub">
                文件：<code>{pendingExternalChange.file}</code>
              </div>
              <div className="tc-review-rationale">
                画布正在预览磁盘新版本的高亮变更。您可以点击「接受外部变更」更新工作台基线（自动补齐/刷新变更节点的时间戳并回写文件，同时留存旧版本快照），或点击「一键还原」将磁盘恢复为受控基线。
              </div>
            </div>

            {pendingExternalChange.metadataChanged && (
              <div className="tc-review-warn-box">
                <AlertTriangle size={14} />
                <span>图谱顶层元数据（标题或布局方向）已发生变化。</span>
              </div>
            )}

            <div className="tc-insp-section-label">
              差异操作清单 ({extOps.length} 项 · 点击任意项查看变更详情)
            </div>

            <div className="tc-op-list">
              {extOps.length === 0 ? (
                <div className="tc-op-empty">仅顶层元数据发生变更，无节点/边结构变化。</div>
              ) : (
                extOps.map((op, idx) => {
                  const head = describeOpHeading(op);
                  const isActiveDetail = reviewDetailOpIndex === idx;
                  return (
                    <div
                      key={idx}
                      className={`tc-op-item tc-op-checked tc-op-clickable ${
                        isActiveDetail ? "tc-op-item-active" : ""
                      }`}
                      onClick={() => handleOpenDetail(idx, head.targetNodeId)}
                    >
                      <div className="tc-op-top">
                        <span className="tc-op-idx">#{idx + 1}</span>
                        <span className={`tc-op-badge ${head.badgeClass}`}>{head.badge}</span>
                        <span className="tc-op-title">{head.title}</span>
                        {head.targetNodeId && (
                          <button
                            type="button"
                            className="tc-op-locate-btn"
                            title="在画布中定位该节点"
                            aria-label={`定位 ${head.targetNodeId}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              jumpToNode(head.targetNodeId!);
                            }}
                          >
                            <LocateFixed size={13} />
                          </button>
                        )}
                        <span className="tc-op-detail-cue" aria-hidden="true">
                          {isActiveDetail ? "查看中" : "详情"}
                          <ChevronRight size={12} />
                        </span>
                      </div>
                      <OpDiffDetails op={op} graph={graph} />
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <div className="tc-review-footer">
            <button
              type="button"
              className="tc-btn tc-btn-primary"
              disabled={mutating}
              onClick={() => void acceptExternalChange()}
            >
              <Check size={14} />
              <span>接受外部变更</span>
            </button>
            <button
              type="button"
              className="tc-btn tc-btn-danger"
              disabled={mutating}
              onClick={() => void revertExternalChange()}
            >
              <RotateCcw size={14} />
              <span>一键还原文件</span>
            </button>
          </div>
        </div>
      </aside>
    );
  }

  // ── AI Patch Proposal Review ─────────────────────────────────────────────
  if (!activePatchItem) return null;
  const { patch, evaluation } = activePatchItem;
  const selectedSet = new Set(reviewSelectedIndices);
  const showRecordsOnly = !!patch.recordPlan?.records.length && patch.ops.length > 0;
  const hasSelectedOps = reviewSelectedIndices.length > recordCount;
  const hasDecisions = patch.recordPlan?.records.some((r, i) =>
    r.type === "decision" && selectedSet.has(patch.ops.length + i));
  const groupByOp = new Map(patch.recordPlan?.groups.flatMap(g => g.opIndices.map(i => [i, g] as const)));
  const activeIndex = pendingPatches.findIndex((item) => item.patch.id === patch.id);
  const overlap = activePatchItem.overlap;
  const overlappingIds = overlap?.overlappingPatchIds ?? [];
  const newerOverlapping = pendingPatches.slice(0, activeIndex)
    .find((item) => overlappingIds.includes(item.patch.id));
  const targets = [
    ...(overlap?.overlappingNodeIds ?? []), ...(overlap?.overlappingEdgeKeys ?? [])
  ];
  const targetText = targets.slice(0, 3).join("、");

  const activeDetailOp =
    reviewDetailOpIndex !== null ? (patch.ops[reviewDetailOpIndex] ?? null) : null;
  const activeDetailHead = activeDetailOp ? describeOpHeading(activeDetailOp) : null;
  const activeDetailEval =
    reviewDetailOpIndex !== null ? evaluation?.ops[reviewDetailOpIndex] : undefined;

  return (
    <aside
      className={`tc-right-dock tc-review-dock ${activeDetailOp ? "tc-review-dock-wide" : ""} ${
        activeDetailOp && reviewDetailFullscreen ? "tc-right-dock-fullscreen" : ""
      }`.trim()}
      aria-label="AI 变更提案审查"
    >
      {activeDetailOp && activeDetailHead && reviewDetailOpIndex !== null && (
        <PatchOpDetailPane
          ops={patch.ops}
          index={reviewDetailOpIndex}
          op={activeDetailOp}
          heading={activeDetailHead}
          graph={graph}
          previewGraph={previewGraph}
          mode="patch"
          checked={selectedSet.has(reviewDetailOpIndex)}
          group={groupByOp.get(reviewDetailOpIndex)}
          onToggleChecked={(next) => toggleReviewOp(reviewDetailOpIndex, next)}
          conflicted={activeDetailEval?.conflicted}
          conflictReason={activeDetailEval?.conflictReason}
          fullscreen={reviewDetailFullscreen}
          onToggleFullscreen={toggleReviewDetailFullscreen}
          onNavigateIndex={(nextIdx) => {
            const nextOp = patch.ops[nextIdx];
            if (nextOp) handleOpenDetail(nextIdx, describeOpHeading(nextOp).targetNodeId);
          }}
          onJumpToNode={jumpToNode}
          onClose={closeReviewOpDetail}
        />
      )}

      <div className="tc-inspector tc-review-inspector">
        <div className="tc-inspector-header tc-review-header-patch">
          <div className="tc-inspector-badges">
            <GitPullRequest size={15} />
            <strong>{patch.recordPlan ? "联合审阅" : "AI 变更提案审查"}</strong>
            <span className="tc-id-badge">{patch.recordPlan && "提案人 · "}{patch.author}</span>
          </div>
          <button
            type="button"
            className="tc-icon-btn"
            title="退出审查"
            onClick={closeReview}
          >
            <X size={15} />
          </button>
        </div>

        {pendingPatches.length > 1 && (
          <div className="tc-review-tabs">
            {pendingPatches.map((item, i) => (
              <button
                key={item.patch.id}
                type="button"
                className={`tc-review-tab ${
                  item.patch.id === patch.id ? "tc-review-tab-active" : ""
                }`}
                onClick={() => openPatchReview(item.patch.id)}
                disabled={mutating}
              >
                #{i + 1} {item.patch.title}
                {!!item.patch.recordPlan?.records.length && ` · ${item.patch.recordPlan.records.length} 条记录`}
                {i === 0 && <span className="tc-patch-latest">最新</span>}
                {item.patch.createdAt && <time dateTime={item.patch.createdAt}
                  title={formatFullLocalTime(item.patch.createdAt)}>{formatShortLocalTime(item.patch.createdAt)}</time>}
                {item.overlap?.overlappingPatchIds.length > 0 && (
                  <AlertTriangle size={12} className="tc-patch-overlap-label" aria-label="与其他待审提案重叠" />
                )}
              </button>
            ))}
          </div>
        )}

        <div className="tc-inspector-body">
          <div className="tc-review-meta-card">
            <div className="tc-review-title">{patch.title}</div>
            <div className="tc-review-sub">
              ID：<code>{patch.id}</code>
            </div>
            {patch.createdAt && <div className="tc-review-sub">提交于 <time dateTime={patch.createdAt}
              title={formatFullLocalTime(patch.createdAt)}>{formatRelativeTime(patch.createdAt)}</time></div>}
            {!!patch.supersedes?.length && <span className="tc-patch-latest">已替代 {patch.supersedes.length} 份旧提案</span>}
            {patch.rationale && (
              <div className="tc-review-rationale">{normalizeMultilineText(patch.rationale)}</div>
            )}
          </div>

          {patch.recordPlan && (evaluation?.upgradeToV2 ?? graph?.schemaVersion === 1) && (
            <div className="tc-review-warn-box">
              采纳记录将保存升级前快照并升级到 v2，旧版客户端无法读写。
            </div>
          )}
          {overlappingIds.length > 0 && (
            <div className="tc-review-warn-box tc-patch-overlap-warning" role="status">
              <AlertTriangle size={15} />
              <div>
                {newerOverlapping ? (
                  <>
                    <p>存在更新的重叠待审提案（共同涉及 {targetText} 等 {targets.length} 个节点/连边）。建议优先审阅更新提案，避免先应用旧版引发覆盖或冲突。</p>
                    <button type="button" className="tc-btn tc-btn-sm" disabled={mutating}
                      onClick={() => openPatchReview(newerOverlapping.patch.id)}>
                      {newerOverlapping === pendingPatches[0] ? "切到最新提案" : `切到最新重叠提案 #${pendingPatches.indexOf(newerOverlapping) + 1}`}
                    </button>
                  </>
                ) : <p>与队列中另外 {overlappingIds.length} 份提案重叠修改了 {targetText} 等节点/连边；应用本提案后可一键驳回失效旧提案。</p>}
              </div>
            </div>
          )}

          {evaluation?.isStale && (
            <div
              className={`tc-review-warn-box ${
                evaluation.hasConflicts ? "tc-review-conflict-box" : ""
              }`}
            >
              <ShieldAlert size={15} />
              <span>
                {patch.recordPlan && evaluation.hasConflicts
                  ? `图谱已更新，有 ${evaluation.conflictCount} 项冲突。请暂缓冲突组，或请 Agent 按最新图谱重新提案。`
                  : evaluation.hasConflicts
                  ? `图谱在提案提交后已被修改：检测到 ${evaluation.conflictCount} 项冲突，已标红并默认取消勾选，其余无冲突项可正常应用。`
                  : "图谱在提案提交后有新版本，但本提案全部操作与当前版本无冲突，可安全应用。"}
              </span>
            </div>
          )}

          {previewValidationError && !patch.recordPlan && (
            <div className="tc-review-warn-box tc-review-conflict-box">
              <AlertTriangle size={14} />
              <span>当前勾选子集校验未通过：{previewValidationError}</span>
            </div>
          )}

          <div className="tc-review-list-head">
            <span className="tc-insp-section-label">
              {patch.recordPlan ? "记录与操作" : "原子操作清单"}（已选 {reviewSelectedIndices.length} / {patchItemCount(patch)}）
            </span>
            <div className="tc-review-selection-actions">
              <button
                type="button"
                className="tc-btn tc-btn-sm tc-btn-ghost"
                disabled={mutating || reviewSelectedIndices.length === patchItemCount(patch)}
                onClick={() => selectAllReviewOps(true)}
              >
                {evaluation?.hasConflicts ? "全选（含冲突项）" : "全选"}
              </button>
              <button
                type="button"
                className="tc-btn tc-btn-sm tc-btn-ghost"
                disabled={mutating || reviewSelectedIndices.length === 0}
                onClick={() => selectAllReviewOps(false)}
              >
                取消全选
              </button>
            </div>
          </div>
          {patch.recordPlan && <RecordPlanReview key={patch.id} graph={graph} patch={patch}
            evaluation={evaluation}
            selected={selectedSet} disabled={mutating} toggle={toggleReviewOp} />}
          {patch.ops.length > 0 && <div className="tc-review-dep-hint">
            勾选/取消自动联动依赖项 · 点击任意项查看完整变更详情
          </div>}

          <div className="tc-op-list">
            {patch.ops.map((op, idx) => {
              const evOp = evaluation?.ops[idx];
              const conflicted = evOp?.conflicted ?? false;
              const checked = selectedSet.has(idx);
              const head = describeOpHeading(op);
              const deps = op.deps ?? [];
              const isActiveDetail = reviewDetailOpIndex === idx;

              return (
                <div
                  key={idx}
                  className={`tc-op-item tc-op-clickable ${
                    checked ? "tc-op-checked" : "tc-op-unchecked"
                  } ${conflicted ? "tc-op-conflicted" : ""} ${
                    isActiveDetail ? "tc-op-item-active" : ""
                  }`}
                  onClick={() => handleOpenDetail(idx, head.targetNodeId)}
                >
                  <div className="tc-op-top">
                    <input
                      type="checkbox"
                      className="tc-op-checkbox"
                      checked={checked}
                      disabled={mutating}
                      aria-label={`选择操作 #${idx + 1} ${head.title}`}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => toggleReviewOp(idx, e.target.checked)}
                    />
                    <span className="tc-op-idx">#{idx + 1}</span>
                    <span className={`tc-op-badge ${head.badgeClass}`}>{head.badge}</span>
                    <button
                      type="button"
                      className="tc-op-title-btn"
                      title={`${head.title}（点击查看完整变更详情）`}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenDetail(idx, head.targetNodeId);
                      }}
                    >
                      {head.title}
                    </button>
                    {conflicted && <span className="tc-conflict-pill">冲突</span>}
                    {head.targetNodeId && (
                      <button
                        type="button"
                        className="tc-op-locate-btn"
                        title="在画布中定位该节点"
                        aria-label={`在画布中定位 ${head.targetNodeId}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          jumpToNode(head.targetNodeId!);
                        }}
                      >
                        <LocateFixed size={13} />
                      </button>
                    )}
                    <span className="tc-op-detail-cue" aria-hidden="true">
                      {isActiveDetail ? "查看中" : "详情"}
                      <ChevronRight size={12} />
                    </span>
                  </div>

                  {patch.recordPlan && (
                    <div className="tc-op-deps">
                      {groupByOp.has(idx) ? `整组联动 · ${groupByOp.get(idx)!.goal}` : "未分组操作"}
                    </div>
                  )}

                  {deps.length > 0 && (
                    <div className="tc-op-deps">
                      <Link2 size={11} />
                      <span>依赖：{deps.map((d) => `#${d + 1}`).join("、")}</span>
                    </div>
                  )}

                  {conflicted && evOp?.conflictReason && (
                    <div className="tc-op-conflict-reason">{evOp.conflictReason}</div>
                  )}

                  <OpDiffDetails op={op} graph={graph} />
                </div>
              );
            })}
          </div>
        </div>

        <div className={`tc-review-footer${patch.recordPlan ? " tc-plan-actions" : ""}`}>
          {patch.recordPlan && previewValidationError &&
            <div role="alert" className="tc-op-conflict-reason">{previewValidationError}</div>}
          {showRecordsOnly && recordsOnlyError && hasSelectedOps &&
            <div role="status" className="tc-op-conflict-reason">无法单独记录 · {recordsOnlyError}</div>}
          {patch.recordPlan && (showRecordsOnly || reviewSelectedIndices.length < patchItemCount(patch)) &&
            <div className="tc-review-dep-hint">
              {showRecordsOnly && hasSelectedOps && recordCount > 0 && !recordsOnlyError && `仅记录将保存勾选的 ${recordCount} 条记录，排期不变。`}
              未采纳的内容随案归档，后续须重新提案。
            </div>}
          <button
            type="button"
            className="tc-btn tc-btn-primary"
            disabled={
              mutating ||
              reviewSelectedIndices.length === 0 ||
              previewValidationError !== null
            }
            onClick={() => void applyActivePatch()}
          >
            <Check size={14} />
            <span>
              {patch.recordPlan ? (hasSelectedOps ? "一并采纳" : "采纳记录") : "应用勾选变更"} ({reviewSelectedIndices.length}/{patchItemCount(patch)})
            </span>
          </button>
          {showRecordsOnly && hasSelectedOps && (
            <button type="button" className="tc-btn" disabled={mutating || !recordCount || !!recordsOnlyError}
              onClick={() => void applyActivePatch("recordsOnly")}>
              {hasDecisions ? "只记录决定" : "仅存记录"}
            </button>
          )}
          <button
            type="button"
            className="tc-btn tc-btn-danger"
            disabled={mutating}
            onClick={() => void rejectActivePatch()}
          >
            <Trash2 size={14} />
            <span>驳回提案</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
