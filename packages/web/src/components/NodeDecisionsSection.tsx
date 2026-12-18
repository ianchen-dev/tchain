import { useEffect, useState } from "react";
import {
  decisionLabel, decisionSources, decisionSync, evidenceResults,
  type DecisionSummary, type GraphRecord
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
};

export function NodeDecisionsSection({ graphId, workspaceId, nodeId, pending, report }: Props) {
  const [items, setItems] = useState<DecisionSummary[]>([]);
  const [failed, setFailed] = useState(false);
  const jump = useWorkbenchStore(s => s.jumpToNode);
  const review = useWorkbenchStore(s => s.openPatchReview);

  useEffect(() => {
    let disposed = false;
    setFailed(false);
    void fetchNodeContext(graphId, nodeId, workspaceId, "inspector").then(result => {
      if (!disposed) setItems(result.data.decisions?.items ?? []);
    }, () => { if (!disposed) setFailed(true); });
    return () => { disposed = true; };
  }, [graphId, nodeId, workspaceId, pending]);

  if (failed) return <div role="alert" className="tc-decision-alert">未能核对该节点的决定与验证，请刷新重试。</div>;
  return <DecisionList {...{ items, workspaceId, report, jump, review }} />;
}

export function DecisionList({ items, workspaceId, report, jump, review }: {
  items: DecisionSummary[];
  workspaceId: string | null;
  report: boolean;
  jump: (id: string) => void;
  review: (id: string) => void;
}) {
  const visible = items.filter(i => report ? i.state === "active" : i.state !== "replaced");
  const history = report ? [] : items.filter(i => i.state === "replaced");
  if (!visible.length && !history.length) return null;
  function target(t: GraphRecord["targets"][number]) {
    const label = t.nodeId + " " + t.title + (t.subtree ? "（含子树）" : "");
    return t.deleted ? <div key={t.nodeId}>{label}（原节点已删除）</div> :
      <div key={t.nodeId}><button type="button" className="tc-inline-link" onClick={() => jump(t.nodeId)}>{label}</button></div>;
  }
  function card(item: DecisionSummary) {
    const { detail, patchId, state, sync } = item;
    const view = detail?.view;
    const record = detail?.record;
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
        {patchId && <button type="button" className="tc-inline-link" onClick={() => review(patchId)}>查看待审提案</button>}
        {!report && item.proposals?.map(p => <div key={p.patchId + p.goal}>
          <button type="button" className="tc-inline-link" onClick={() => review(p.patchId)}>待审实施 · {p.goal}</button>
        </div>)}
        {!report && detail && record && "recordedAt" in record && (
          <details>
            <summary>为什么</summary>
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
            <div className="tc-decision-meta">{detail.localSource}</div>
          </details>
        )}
      </article>
    );
  }
  return <section className="tc-insp-section tc-decisions">
    <div className="tc-insp-section-label">相关决定与验证</div>
    {visible.map(card)}
    {history.length > 0 && <details><summary>已替代的决定（{history.length}）</summary>{history.map(card)}</details>}
  </section>;
}
