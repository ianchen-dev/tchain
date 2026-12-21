import { useEffect, useState } from "react";
import {
  ATTRIBUTION_LABELS,
  BASIS_KIND_LABELS,
  decisionLabel,
  decisionSources,
  decisionSync,
  evidenceResults,
  type DecisionEffectEntry,
  type DecisionHistoryData,
  type DecisionSummary,
  type DecisionTopicHistory,
  type DecisionVersionHistory,
  type GraphRecord,
  type VerificationSummary
} from "@tchain/core";
import { buildWorkspaceFileUrl, fetchNodeContext, type PendingPatchItem } from "../api.js";
import { useWorkbenchStore } from "../store.js";
import "./nodeDecisions.css";

type Props = {
  graphId: string;
  workspaceId: string | null;
  nodeId: string;
  pending: PendingPatchItem[];
  report: boolean;
  spine?: boolean;
};

function shortDate(iso?: string): string {
  if (!iso) return "";
  const m = /^\d{4}-\d{2}-\d{2}/.exec(iso.trim());
  return m ? m[0] : iso.trim();
}

function formatVersionTimeSummary(v: DecisionVersionHistory): string {
  const parts: string[] = [];
  const recordedDate = shortDate(v.timestamps.recordedAt);
  if (v.timestamps.occurredAt) {
    parts.push(`${v.timestamps.occurredAt} 拍板`);
    if (v.timestamps.isBackfill) {
      parts.push(`${recordedDate} 补录`);
    } else if (v.effects.some(e => e.attribution === "concurrent" || e.attribution === "undetermined")) {
      parts.push("同日补录");
    } else if (recordedDate === shortDate(v.timestamps.occurredAt)) {
      parts.push("同日录入");
    } else {
      parts.push(`${recordedDate} 录入`);
    }
  } else {
    parts.push(`${recordedDate} 补录`);
  }
  if (v.timestamps.learnedAt) {
    parts.push(`${v.timestamps.learnedAt} 获知`);
  }
  if (v.timestamps.latestImplementedAt) {
    parts.push(`${shortDate(v.timestamps.latestImplementedAt)} 落实`);
  }
  return parts.join("，");
}

function formatSidebarVerification(v: VerificationSummary): string {
  const covs = v.coverages.map(c => c.coverage).filter(Boolean).join("、");
  switch (v.status) {
    case "unseen":
      return "未见证据";
    case "passed":
      return covs ? `已通过（${covs}）` : "已通过";
    case "failed":
      return covs ? `未通过（${covs}）` : "未通过";
    case "insufficient":
      return covs ? `证据不足（${covs}）` : "证据不足";
    case "missing":
      return "证据文件缺失，待核对";
    case "conflict":
      return "验证结果冲突，待核对";
    default:
      return covs ? `部分验证（${covs}）` : "部分验证";
  }
}

function summarizeEffectList(entries: readonly DecisionEffectEntry[]): string {
  const addedNodes = new Set<string>();
  const removedNodes = new Set<string>();
  const addedEdges = new Set<string>();
  const removedEdges = new Set<string>();
  const statusChanged = new Set<string>();
  const wordingChanged = new Set<string>();
  const unlockedNodes = new Set<string>();

  for (const e of entries) {
    for (const id of e.effect.addedNodeIds) addedNodes.add(id);
    for (const id of e.effect.removedNodeIds) removedNodes.add(id);
    for (const k of e.effect.addedEdgeKeys) addedEdges.add(k);
    for (const k of e.effect.removedEdgeKeys) removedEdges.add(k);
    for (const sc of e.effect.statusChanges) statusChanged.add(sc.nodeId);
    for (const id of e.effect.wordingChangedNodeIds) wordingChanged.add(id);
    for (const id of e.effect.unlockedNodeIds) unlockedNodes.add(id);
  }

  const parts: string[] = [];
  if (addedNodes.size > 0) {
    const list = [...addedNodes].sort();
    parts.push(list.length <= 3 ? `新增 ${list.join("、")}` : `新增 ${list.length} 个节点`);
  }
  if (removedNodes.size > 0) {
    const list = [...removedNodes].sort();
    parts.push(list.length <= 3 ? `删除 ${list.join("、")}` : `删除 ${list.length} 个节点`);
  }
  if (addedEdges.size > 0 || removedEdges.size > 0) {
    parts.push(`连线变更 +${addedEdges.size}/-${removedEdges.size}`);
  }
  if (statusChanged.size > 0) {
    parts.push(`状态变更 ${statusChanged.size} 处`);
  }
  if (wordingChanged.size > 0) {
    parts.push(`口径修订 ${wordingChanged.size} 处`);
  }
  if (unlockedNodes.size > 0) {
    const list = [...unlockedNodes].sort();
    parts.push(list.length <= 3 ? `解锁 ${list.join("、")}` : `解锁 ${list.length} 个节点`);
  }
  return parts.join("、");
}

function DecisionEvolutionBlock({
  topic,
  jump
}: {
  topic: DecisionTopicHistory;
  jump: (id: string) => void;
}) {
  const versionById = new Map(topic.versions.map(v => [v.decision.id, v]));

  function renderEffects(v: DecisionVersionHistory) {
    if (v.effects.length === 0) {
      const label =
        v.sync === "pending"
          ? "执行图待同步"
          : !v.decision.needsChanges
            ? "无需改图"
            : "暂未查到图变化";
      return <div>实际后果：{label}</div>;
    }

    const directOrJoint = v.effects.filter(e => e.attribution === "direct" || e.attribution === "joint");
    const concurrentSnapshots = v.effects.filter(e => e.attribution === "concurrent" && e.scope === "snapshot");
    const concurrentUnlocks = v.effects.filter(e => e.attribution === "concurrent" && e.scope === "unlock");
    const undetermined = v.effects.filter(e => e.attribution === "undetermined");

    return (
      <div className="tc-evolution-effects">
        <div>实际后果：</div>
        {directOrJoint.map(e => {
          const detail = summarizeEffectList([e]);
          const isJointUnlock = e.scope === "unlock" && e.attribution === "joint";
          return (
            <div key={e.dedupKey} className="tc-evolution-effect-row">
              <span className="tc-evolution-badge" data-tier={e.attribution}>
                {ATTRIBUTION_LABELS[e.attribution]}
              </span>
              {" "}
              {isJointUnlock ? `本批决定共同解锁 ${e.counts.unlockedNodes} 个节点` : detail || e.groupGoal || "已落实"}
              {e.note && !isJointUnlock ? `（${e.note}）` : ""}
            </div>
          );
        })}
        {concurrentSnapshots.length > 0 && (() => {
          const ranges = concurrentSnapshots
            .map(e => e.snapshotRange)
            .filter((r): r is { fromRev: number; toRev: number } => Boolean(r));
          const revText = ranges.length
            ? `快照 ${Math.min(...ranges.map(r => r.fromRev))} → ${Math.max(...ranges.map(r => r.toRev))}`
            : "";
          const summary = summarizeEffectList(concurrentSnapshots);
          return (
            <div className="tc-evolution-effect-row">
              <span className="tc-evolution-badge" data-tier="concurrent">
                {ATTRIBUTION_LABELS.concurrent}
              </span>
              {" 未绑定（不计入实施效果）。"}
              {revText ? `${revText} 显示` : ""}
              {summary || "存在同期图变化"}
              。
            </div>
          );
        })()}
        {concurrentUnlocks.map(e => (
          <div key={e.dedupKey} className="tc-evolution-effect-row">
            <span className="tc-evolution-badge" data-tier="concurrent">
              {ATTRIBUTION_LABELS.concurrent}
            </span>
            {" "}
            {e.note ?? "同期解锁（未计入实施效果）"}：{summarizeEffectList([e])}
          </div>
        ))}
        {undetermined.map(e => (
          <div key={e.dedupKey} className="tc-evolution-effect-row">
            <span className="tc-evolution-badge" data-tier="undetermined">
              {ATTRIBUTION_LABELS.undetermined}
            </span>
            {" "}
            {e.note ?? "未找到可核对的图变化"}
          </div>
        ))}
      </div>
    );
  }

  return (
    <details className="tc-decision-evolution" open>
      <summary>
        演进（共 {topic.versions.length} 版）
      </summary>
      {topic.versions.map(v => {
        const replaced = v.decision.replaces ? versionById.get(v.decision.replaces) : undefined;
        return (
          <div
            key={v.decision.id}
            className="tc-evolution-version"
            data-current={v.isCurrent ? "true" : "false"}
          >
            <div className="tc-evolution-ver-head">
              <strong>
                {topic.topic} · 第 {v.versionNumber} 版
              </strong>
              <span>
                （{v.isCurrent ? "现行" : "已替代"}，{decisionSources[v.decision.source]}，
                {formatVersionTimeSummary(v)}）
              </span>
            </div>
            <div>
              {v.decision.statement}
              {replaced && (
                <span className="tc-decision-meta">
                  {" "}
                  替代第 {replaced.versionNumber} 版“{replaced.decision.statement}”
                </span>
              )}
            </div>
            <div>
              理由：
              {v.reasonStatus === "present" && v.decision.reason ? (
                v.decision.reason
              ) : (
                <span className="tc-decision-meta">
                  原因未记录
                  {v.reasonStatus === "restatement" ? "（原填写仅复述变化，可纳入复盘线索）" : ""}
                </span>
              )}
            </div>
            {v.directBasis.length > 0 && (
              <div>
                直接依据：
                {v.directBasis.map(b => (
                  <div key={b.id} className="tc-evolution-subitem">
                    {b.statement}（{BASIS_KIND_LABELS[b.kind]}）
                  </div>
                ))}
                {v.basisOnlyEstimates && (
                  <div className="tc-decision-alert">依据为测算，未实测</div>
                )}
              </div>
            )}
            {v.lateExplanations.length > 0 && (
              <div>
                事后补录：
                {v.lateExplanations.map(b => (
                  <div key={b.id} className="tc-evolution-subitem">
                    {b.statement}（{decisionSources[b.source]}）
                  </div>
                ))}
              </div>
            )}
            {v.alternatives.length > 0 && (
              <div>
                当时的备选：
                {v.alternatives.map(alt => (
                  <div key={`${alt.kind}:${alt.id}`} className="tc-evolution-subitem">
                    {alt.kind === "shelved_sibling_option" ? (
                      <>
                        <button
                          type="button"
                          className="tc-inline-link"
                          onClick={() => jump(alt.id)}
                        >
                          {alt.id} {alt.label}
                        </button>
                        （已{alt.status === "discarded" ? "否决" : "搁置"}）
                      </>
                    ) : alt.kind === "replaced_version" ? (
                      <>已替代前版 · {alt.label}</>
                    ) : (
                      <>同议题否决 · {alt.label}</>
                    )}
                  </div>
                ))}
              </div>
            )}
            {renderEffects(v)}
            <div
              className={
                v.verification.status === "passed" ? "tc-decision-meta" : "tc-decision-alert"
              }
            >
              验证：{formatSidebarVerification(v.verification)}
            </div>
            {v.relatedBackground.length > 0 && (
              <details className="tc-decision-related-bg">
                <summary>
                  关联背景（{v.relatedBackground.length}，非本决定直接依据）
                </summary>
                {v.relatedBackground.map(rb => (
                  <div key={rb.decisionId} className="tc-decision-meta">
                    {rb.topic}：{rb.statement}（共享节点：{rb.sharedTargetNodeIds.join("、")}；
                    {rb.note}）
                  </div>
                ))}
              </details>
            )}
          </div>
        );
      })}
    </details>
  );
}

export function NodeDecisionsSection({ graphId, workspaceId, nodeId, pending, report, spine = false }: Props) {
  const [items, setItems] = useState<DecisionSummary[]>([]);
  const [decisionHistory, setDecisionHistory] = useState<DecisionHistoryData | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const jump = useWorkbenchStore(s => s.jumpToNode);
  const review = useWorkbenchStore(s => s.openPatchReview);

  useEffect(() => {
    let disposed = false;
    setFailed(false);
    void fetchNodeContext(graphId, nodeId, workspaceId, "inspector").then(result => {
      if (!disposed) {
        setItems(result.data.decisions?.items ?? []);
        setDecisionHistory(result.data.decisionHistory);
      }
    }, () => { if (!disposed) setFailed(true); });
    return () => { disposed = true; };
  }, [graphId, nodeId, workspaceId, pending]);

  if (failed) return <div role="alert" className="tc-decision-alert">未能核对该节点的决定与验证，请刷新重试。</div>;
  return <DecisionList {...{ items, decisionHistory, workspaceId, report, spine, jump, review }} />;
}

export function DecisionList({ items, decisionHistory, workspaceId, report, spine = false, jump, review }: {
  items: DecisionSummary[];
  decisionHistory?: DecisionHistoryData;
  workspaceId: string | null;
  report: boolean;
  spine?: boolean;
  jump: (id: string) => void;
  review: (id: string) => void;
}) {
  const isProjectionOnlyReviewed = report || spine;
  const visible = items.filter(i => isProjectionOnlyReviewed ? i.state === "active" : i.state !== "replaced");
  const history = isProjectionOnlyReviewed ? [] : items.filter(i => i.state === "replaced");
  const spinePendingCount = spine
    ? (() => {
        const pendingKeys = new Set<string>();
        for (const item of items) {
          if (item.state === "pending") {
            pendingKeys.add(`rec:${item.patchId ?? ""}:${item.id}`);
          } else if (item.state === "active" && item.proposals?.length) {
            for (const p of item.proposals) {
              pendingKeys.add(`prop:${p.patchId}:${p.goal}`);
            }
          }
        }
        return pendingKeys.size;
      })()
    : 0;
  if (!visible.length && !history.length && spinePendingCount === 0) return null;

  const topicByDecisionId = new Map<string, DecisionTopicHistory>();
  if (!report && decisionHistory?.hasDecisionHistory) {
    for (const topic of decisionHistory.topics) {
      for (const ver of topic.versions) {
        topicByDecisionId.set(ver.decision.id, topic);
      }
    }
  }

  function target(t: GraphRecord["targets"][number]) {
    const label = t.nodeId + " " + t.title + (t.subtree ? "（含子树）" : "");
    return t.deleted ? <div key={t.nodeId}>{label}（原节点已删除）</div> :
      <div key={t.nodeId}><button type="button" className="tc-inline-link" onClick={() => jump(t.nodeId)}>{label}</button></div>;
  }
  function card(item: DecisionSummary) {
    const { detail, patchId, state, sync } = item;
    const view = detail?.view;
    const record = detail?.record;
    const topicHistory = !report && item.type === "decision" ? topicByDecisionId.get(item.id) : undefined;
    return (
      <article key={item.id + (patchId ?? "")} className="tc-decision" data-state={state}>
        <div className="tc-decision-head">
          <strong>{state === "pending" ? "待审 · " : ""}{decisionLabel(item)}{item.choice === "reject" && "「" + item.topic + "」"}</strong>
          {!report && <span>{decisionSources[item.source]}</span>}
          {item.scope && <span>{item.scope}</span>}
        </div>
        <div>{item.statement}</div>
        {item.currentStatement && <div>现行决定 · {item.currentStatement}</div>}
        {!report && item.conflict && (!sync || item.conflict !== decisionSync[sync]) &&
          <div className="tc-decision-alert">{item.conflict}</div>}
        {sync && <div className={sync === "pending" || sync === "conflict" ? "tc-decision-alert" : "tc-decision-meta"}>{decisionSync[sync]}</div>}
        {item.goals?.map((goal, i) => <div key={i}>{state === "pending" ? "拟实施" : "缺项"} · {goal}</div>)}
        {view && (!view.evidence.length ? <div className="tc-decision-meta">本版未见证据</div> :
          view.evidence.map(e => <div key={e.coverage} className={e.result === "passed" ? "tc-decision-meta" : "tc-decision-alert"}>
            仅限「{e.coverage}」{evidenceResults[e.result]}{e.missing && e.result !== "missing" && "（有文件缺失）"}
          </div>))}
        {patchId && !spine && <button type="button" className="tc-inline-link" onClick={() => review(patchId)}>查看待审提案</button>}
        {!isProjectionOnlyReviewed && item.proposals?.map(p => <div key={p.patchId + p.goal}>
          <button type="button" className="tc-inline-link" onClick={() => review(p.patchId)}>待审实施 · {p.goal}</button>
        </div>)}
        {!report && detail && record && "recordedAt" in record && (
          <details>
            <summary>为什么</summary>
            {topicHistory && <DecisionEvolutionBlock topic={topicHistory} jump={jump} />}
            <div className="tc-decision-meta">{record.id} · {record.recordedAt}</div>
            {record.occurredAt && <div>发生时间 · {record.occurredAt}</div>}
            {record.learnedAt && <div>获知时间 · {record.learnedAt}</div>}
            {item.topic && <div>议题 · {item.topic}</div>}
            {item.reason && <div>理由 · {item.reason}</div>}
            {view?.decision.reconsiderWhen && <div>重审条件 · {view.decision.reconsiderWhen}</div>}
            {view?.previous.map(r => <div key={r.id}>前版（已替代）· {r.statement} <small>{r.id}</small></div>)}
            {view?.basedOn.map(r => <div key={r.id}>当时依据 · {decisionSources[r.source]} · {r.statement}</div>)}
            {view?.explains.map(r => <div key={r.id}>事后补录 · {decisionSources[r.source]} · {r.statement} <small>{r.recordedAt}</small></div>)}
            {record.targets.map(target)}
            {view?.pending.map(g => <div key={g.id}>待同步 · {g.goal} <small>{g.id}</small></div>)}
            {view?.implemented.map(g => <div key={g.id}>
              {g.kind === "optional" ? decisionSources[g.source ?? "agent"] + " 建议已采用" : "已实施"} · {g.goal}
              {g.addedTargets.map(target)}
              <div className="tc-decision-meta">{g.id} · {g.applicationId} · {g.patchId}</div>
            </div>)}
            {view?.evidence.map(e => e.items.map(o => <div key={o.id}>
              {o.coverage} · {evidenceResults[o.result]} · {o.statement}
              <div>{e.missing ? o.evidence.path :
                <a href={buildWorkspaceFileUrl(o.evidence.path, workspaceId)} target="_blank" rel="noopener noreferrer">{o.evidence.path}</a>}
                {" · "}{o.evidence.revision} · {o.evidence.observedAt}</div>
            </div>))}
            {detail.recordedBy && <div className="tc-decision-meta">应用凭据 · {detail.recordedBy.applicationId} · {detail.recordedBy.patchId}</div>}
            {!spine && <div className="tc-decision-meta">{detail.localSource}</div>}
          </details>
        )}
      </article>
    );
  }
  const inferred = !isProjectionOnlyReviewed ? (decisionHistory?.inferredTradeoffs ?? []) : [];
  return <section className="tc-insp-section tc-decisions">
    <div className="tc-decisions-header">
      <div className="tc-insp-section-label">相关决定与验证</div>
      {spine && spinePendingCount > 0 && (
        <span
          className="tc-spine-badge tc-spine-badge-pending"
          data-spine-pending={spinePendingCount}
          title={`有 ${spinePendingCount} 条待审记录`}
        >
          待审 {spinePendingCount}
        </span>
      )}
    </div>
    {visible.map(card)}
    {history.length > 0 && <details><summary>已替代的决定（{history.length}）</summary>{history.map(card)}</details>}
    {inferred.length > 0 && (
      <details className="tc-decision-inferred">
        <summary>图历史推断的搁置/否决（{inferred.length}，快照可能过期）</summary>
        <div className="tc-decision-meta">仅来自保留历史快照的只读推断，未写入正式决定记录。</div>
        {inferred.map((inf, idx) => (
          <div key={`${inf.nodeId}-${inf.fromRev}-${idx}`} className="tc-evolution-subitem">
            <button type="button" className="tc-inline-link" onClick={() => jump(inf.nodeId)}>
              {inf.nodeId} {inf.nodeTitle}
            </button>
            {" · "}
            {inf.fromStatus ? `${inf.fromStatus} → ` : ""}
            {inf.toStatus}（快照 {inf.fromRev} → {inf.toRev}）
            {inf.statusNote ? ` · ${inf.statusNote}` : ""}
          </div>
        ))}
      </details>
    )}
  </section>;
}
