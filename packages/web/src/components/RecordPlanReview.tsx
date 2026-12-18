import { resolveRecordPlan, type Graph, type PatchEvaluation, type PatchFile, type RecordDraft } from "@tchain/core";
import "./recordPlanReview.css";

const sources = {
  owner: "负责人", agent: "Agent", reported: "会外转述", test: "测试", document: "材料", estimate: "估算"
};
const basisKinds = { estimate: "估算", reported: "转述", measured: "实测", document: "材料事实" };
const results = { passed: "通过", failed: "未通过", insufficient: "证据不足" };

function recordLabel(r: RecordDraft) {
  if (r.type === "observation") return `验证 · ${results[r.result]}`;
  if (r.type === "basis") return `${r.explains ? "补录" : "依据"} · ${basisKinds[r.kind]}`;
  return (r.replaces ? "修订 · " : "") + (r.choice === "reject" ? "否决" : "确认");
}

export function RecordPlanReview({
  graph, patch, evaluation, selected, disabled, toggle
}: {
  graph: Graph | null;
  patch: PatchFile;
  evaluation: PatchEvaluation | null;
  selected: Set<number>;
  disabled: boolean;
  toggle: (index: number, checked: boolean) => void;
}) {
  const plan = patch.recordPlan;
  if (!plan) return null;
  const offset = patch.ops.length;
  const { records, groups } = resolveRecordPlan(patch.graphId, plan);
  const byId = new Map([...(graph?.records ?? []), ...records].map(r => [r.id, r]));
  const targets = new Map(graph?.nodes.map(n => [n.id, n.title]));
  for (const op of patch.ops) if (op.op === "add_node") targets.set(op.node.id, op.node.title);
  const reference = (id: string) => {
    const r = byId.get(id);
    return r ? `${r.statement}（${sources[r.source]} · ${id}）` : `${id}（未找到）`;
  };
  const opNumbers = (ops: number[]) => ops.map(i => `#${i + 1}`).join("、");

  return (
    <div className="tc-op-list tc-plan-review">
      {!!records.length && <span className="tc-insp-section-label">待审记录 · {records.length}</span>}
      {records.map((r, i) => {
        const index = offset + i;
        const conflict = evaluation?.records?.[i]?.conflictReason;
        const related = groups.filter(g => g.recordIds.includes(r.id));
        const missing = related.filter(g => g.kind === "required" && !selected.has(g.opIndices[0]!));
        const hasEvidence = records.some((v, j) =>
          v.type === "observation" && v.decisionId === r.id && selected.has(offset + j));
        return (
          <section key={r.id} className={`tc-op-item ${conflict ? "tc-op-conflicted" : ""}`}>
            <label>
              <input type="checkbox" className="tc-op-checkbox" disabled={disabled}
                checked={selected.has(index)} onChange={e => toggle(index, e.target.checked)} />
              <strong>{recordLabel(plan.records[i]!)} · {sources[r.source]}</strong>
              {r.statement}
            </label>
            <div className="tc-plan-scope">
              {r.type === "decision" && <span>{r.scope} · </span>}
              {r.type === "observation" && <span>{r.coverage} · </span>}
              {r.targets.map(t => t.nodeId + (t.subtree ? "（含子树）" : "")).join("、")}
            </div>
            {r.type === "decision" && (
              <div className="tc-plan-scope">
                {!selected.has(index) ? "暂缓记录" : !r.needsChanges ? "无需改图"
                  : missing.length ? <b>待同步 {missing.length} 组</b> : "随本案同步"}
                {" · "}{hasEvidence ? "有待审验证，按范围核对" : "本版未见验证证据"}
              </div>
            )}
            {conflict && <div className="tc-op-conflict-reason">{conflict}</div>}
            <details>
              <summary>查看来源与关联</summary>
              {r.targets.map(t => <p key={t.nodeId}>目标 · {t.nodeId} {targets.get(t.nodeId) ?? "未找到"}</p>)}
              {r.type === "decision" && <>
                <p>议题 · {r.topic}</p>
                {r.replaces && <p>前版 · {reference(r.replaces)}</p>}
                {r.basedOn?.map(id => <p key={id}>依据 · {reference(id)}</p>)}
                {r.reason && <p>理由 · {r.reason}</p>}
                {r.reconsiderWhen && <p>重审条件 · {r.reconsiderWhen}</p>}
              </>}
              {r.type === "basis" && r.explains?.map(id => <p key={id}>补充解释 · {reference(id)}</p>)}
              {r.type === "observation" && <>
                <p>检验决定 · {reference(r.decisionId)}</p>
                <p>证据 · {r.evidence.path} · {r.evidence.revision} · {r.evidence.observedAt}</p>
              </>}
              {r.occurredAt && <p>发生时间 · {r.occurredAt}</p>}
              {r.learnedAt && <p>获知时间 · {r.learnedAt}</p>}
              {related.map(g => <p key={g.id}>{g.goal} · {opNumbers(g.opIndices)}</p>)}
              <code>{r.id}</code>
            </details>
          </section>
        );
      })}
      {!!groups.length && <>
        <span className="tc-insp-section-label">实施组 · 勾选任一操作会联动整组及前置</span>
        {groups.map(g => {
          const first = g.opIndices[0]!;
          const conflict = g.opIndices.map(i => evaluation?.ops[i]?.conflictReason).find(Boolean);
          return (
            <section key={g.id} className={`tc-op-item ${conflict ? "tc-op-conflicted" : ""}`}>
              <label>
                <input type="checkbox" className="tc-op-checkbox" disabled={disabled}
                  checked={selected.has(first)} onChange={e => toggle(first, e.target.checked)} />
                <strong>{g.kind === "optional" ? "可选建议" : "必需修改"}{g.source && ` · ${sources[g.source]}`}</strong>
                {g.goal}
              </label>
              <div className="tc-plan-scope">
                {selected.has(first) ? "已选" : "暂缓"} · {opNumbers(g.opIndices)}
              </div>
              {conflict && <div className="tc-op-conflict-reason">{conflict}</div>}
              <details>
                <summary>关联记录 · {g.recordIds.length}</summary>
                {g.recordIds.map(id => <p key={id}>{reference(id)}</p>)}
                <code>{g.id}</code>
              </details>
            </section>
          );
        })}
      </>}
      <details>
        <summary>查看完整共享内容</summary>
        <pre>{JSON.stringify(patch, null, 2)}</pre>
      </details>
    </div>
  );
}
