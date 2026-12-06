import { useEffect, useRef, useState } from "react";
import {
  CalendarRange,
  Check,
  ClipboardList,
  Copy,
  FileText,
  GitFork,
  ListChecks
} from "lucide-react";
import {
  fetchGraphActivity,
  fetchGraphDecouplingBrief,
  fetchGraphPlanBrief,
  fetchWorkspaceActivity,
  fetchWorkspaceDecouplingBrief
} from "../api.js";
import { useWorkbenchStore } from "../store.js";
import {
  ACTIVITY_RANGE_OPTIONS,
  formatActivityCopyToast,
  formatDecouplingBriefCopyToast,
  formatPlanBriefCopyToast,
  shouldShowActivityEntry,
  shouldShowScopeSelector,
  type ActivityRangePreset,
  type ActivityScope,
  type AiMaterialTab,
  type DecouplingBriefScope,
  type PlanBriefScope
} from "../utils/activity.js";
import { copyTextToClipboard } from "../utils/clipboard.js";
import { formatRelativeTime } from "../utils/time.js";

export function ActivityReportMenu() {
  const view = useWorkbenchStore((s) => s.view);
  const activeWorkspaceId = useWorkbenchStore((s) => s.activeWorkspaceId);
  const graphs = useWorkbenchStore((s) => s.graphs);
  const activeGraphId = useWorkbenchStore((s) => s.activeGraphId);
  const graph = useWorkbenchStore((s) => s.graph);
  const drillRoot = useWorkbenchStore((s) => s.drillRoot);
  const planDoc = useWorkbenchStore((s) => s.planDoc);
  const previewHistory = useWorkbenchStore((s) => s.previewHistory);
  const previewIndex = useWorkbenchStore((s) => s.previewIndex);
  const openPreviewDoc = useWorkbenchStore((s) => s.openPreviewDoc);
  const showToast = useWorkbenchStore((s) => s.showToast);

  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<AiMaterialTab>("weekly");
  const [range, setRange] = useState<ActivityRangePreset>("7d");
  const [scope, setScope] = useState<ActivityScope>("current");
  const [planScope, setPlanScope] = useState<PlanBriefScope>("graph");
  const [decoupleScope, setDecoupleScope] = useState<DecouplingBriefScope>("graph");
  const [copying, setCopying] = useState(false);
  const [copied, setCopied] = useState(false);

  const anchorRef = useRef<HTMLDivElement | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const visible = shouldShowActivityEntry(view);
  const multiGraph = shouldShowScopeSelector(graphs);
  const effectiveScope: ActivityScope = multiGraph ? scope : "current";
  const effectivePlanScope: PlanBriefScope = drillRoot ? planScope : "graph";
  const effectiveDecoupleScope: DecouplingBriefScope =
    decoupleScope === "all" && !multiGraph
      ? "graph"
      : decoupleScope === "subtree" && !drillRoot
        ? "graph"
        : decoupleScope;
  const currentPreview = previewIndex >= 0 ? previewHistory[previewIndex] : null;
  const isViewingPlan = Boolean(
    planDoc?.exists &&
      currentPreview &&
      currentPreview.path.toLowerCase() === planDoc.path.toLowerCase()
  );

  useEffect(() => {
    if (!visible) {
      setOpen(false);
    }
  }, [visible]);

  useEffect(() => {
    if (!drillRoot) {
      setPlanScope("graph");
      setDecoupleScope((prev) => (prev === "subtree" ? "graph" : prev));
    }
  }, [drillRoot]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  if (!visible) return null;

  const currentRangeLabel =
    ACTIVITY_RANGE_OPTIONS.find((opt) => opt.id === range)?.label ?? "近 7 天";

  const markCopied = () => {
    setCopied(true);
    setOpen(false);
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = setTimeout(() => setCopied(false), 2000);
  };

  const handleCopyWeekly = async () => {
    if (copying) return;
    if (effectiveScope === "current" && !activeGraphId) {
      showToast("error", "当前没有已加载的图谱");
      return;
    }

    setCopying(true);
    try {
      const res =
        effectiveScope === "all"
          ? await fetchWorkspaceActivity({ since: range, format: "md" }, activeWorkspaceId)
          : await fetchGraphActivity(activeGraphId!, { since: range, format: "md" }, activeWorkspaceId);

      const ok = await copyTextToClipboard(res.text);
      if (!ok) {
        showToast("error", "剪贴板写入失败，请检查浏览器权限");
        return;
      }

      markCopied();
      showToast("success", formatActivityCopyToast(currentRangeLabel, effectiveScope, res));
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "生成周报素材失败");
    } finally {
      setCopying(false);
    }
  };

  const handleCopyPlanBrief = async () => {
    if (copying) return;
    if (!activeGraphId) {
      showToast("error", "当前没有已加载的图谱");
      return;
    }

    setCopying(true);
    try {
      const res = await fetchGraphPlanBrief(
        activeGraphId,
        {
          nodeId: effectivePlanScope === "subtree" && drillRoot ? drillRoot : undefined,
          format: "md",
          includeGuide: true
        },
        activeWorkspaceId
      );

      const ok = await copyTextToClipboard(res.text);
      if (!ok) {
        showToast("error", "剪贴板写入失败，请检查浏览器权限");
        return;
      }

      markCopied();
      showToast("success", formatPlanBriefCopyToast(effectivePlanScope, res));
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "生成排期素材失败");
    } finally {
      setCopying(false);
    }
  };

  const handleCopyDecouplingBrief = async () => {
    if (copying) return;
    if (effectiveDecoupleScope !== "all" && !activeGraphId) {
      showToast("error", "当前没有已加载的图谱");
      return;
    }

    setCopying(true);
    try {
      const res =
        effectiveDecoupleScope === "all"
          ? await fetchWorkspaceDecouplingBrief({ format: "md", includeGuide: true }, activeWorkspaceId)
          : await fetchGraphDecouplingBrief(
              activeGraphId!,
              {
                nodeId: effectiveDecoupleScope === "subtree" && drillRoot ? drillRoot : undefined,
                format: "md",
                includeGuide: true
              },
              activeWorkspaceId
            );

      const ok = await copyTextToClipboard(res.text);
      if (!ok) {
        showToast("error", "剪贴板写入失败，请检查浏览器权限");
        return;
      }

      markCopied();
      showToast("success", formatDecouplingBriefCopyToast(effectiveDecoupleScope, res));
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "生成解耦素材失败");
    } finally {
      setCopying(false);
    }
  };

  const handleOpenPlaybook = () => {
    if (!planDoc?.exists) return;
    openPreviewDoc({ path: planDoc.path, title: "当前执行排期剧本" });
    setOpen(false);
  };

  return (
    <div className="tc-activity-group">
      {planDoc?.exists && (
        <button
          type="button"
          className={`tc-tool-btn ${isViewingPlan ? "tc-tool-active" : ""}`}
          title={`预览当前图谱的执行排期剧本（${planDoc.path}）`}
          onClick={handleOpenPlaybook}
        >
          <ListChecks size={14} />
          <span>执行剧本</span>
        </button>
      )}

      <div className="tc-activity-anchor" ref={anchorRef}>
        <button
          type="button"
          className={`tc-tool-btn ${open || copied ? "tc-tool-active" : ""}`}
          disabled={!graph && !multiGraph}
          aria-expanded={open}
          aria-haspopup="dialog"
          title="复制周报素材、执行排期素材或解耦诊断素材给外部 AI"
          onClick={() => setOpen((v) => !v)}
        >
          {copied ? <Check size={14} /> : <ClipboardList size={14} />}
          <span>{copied ? "已复制" : "AI 素材"}</span>
        </button>

        {open && (
          <div className="tc-activity-popover" role="dialog" aria-label="AI 素材与诊断工具">
            <div className="tc-activity-tabs" role="tablist" aria-label="素材类型">
              <button
                type="button"
                role="tab"
                aria-selected={tab === "weekly"}
                className={`tc-activity-tab ${tab === "weekly" ? "tc-activity-tab-active" : ""}`}
                onClick={() => setTab("weekly")}
              >
                <CalendarRange size={13} />
                <span>周报素材</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "plan"}
                className={`tc-activity-tab ${tab === "plan" ? "tc-activity-tab-active" : ""}`}
                onClick={() => setTab("plan")}
              >
                <ListChecks size={13} />
                <span>排期素材</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "decouple"}
                className={`tc-activity-tab ${tab === "decouple" ? "tc-activity-tab-active" : ""}`}
                onClick={() => setTab("decouple")}
              >
                <GitFork size={13} />
                <span>解耦素材</span>
              </button>
            </div>

            {tab === "weekly" ? (
              <>
                <div className="tc-activity-section">
                  <div className="tc-activity-label">时间范围</div>
                  <div className="tc-activity-choices">
                    {ACTIVITY_RANGE_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`tc-activity-choice ${
                          range === opt.id ? "tc-activity-choice-active" : ""
                        }`}
                        onClick={() => setRange(opt.id)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {multiGraph && (
                  <div className="tc-activity-section">
                    <div className="tc-activity-label">图谱范围</div>
                    <div className="tc-activity-choices">
                      <button
                        type="button"
                        className={`tc-activity-choice ${
                          effectiveScope === "current" ? "tc-activity-choice-active" : ""
                        }`}
                        onClick={() => setScope("current")}
                      >
                        当前图谱
                      </button>
                      <button
                        type="button"
                        className={`tc-activity-choice ${
                          effectiveScope === "all" ? "tc-activity-choice-active" : ""
                        }`}
                        onClick={() => setScope("all")}
                      >
                        全部图谱
                      </button>
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  className="tc-btn tc-btn-primary tc-activity-copy-btn"
                  disabled={copying}
                  onClick={() => void handleCopyWeekly()}
                >
                  <Copy size={13} />
                  <span>{copying ? "生成中…" : "复制周报素材"}</span>
                </button>

                <div className="tc-activity-hint">
                  复制后可直接粘贴到 Codex / Antigravity 对话中润色为周报。
                </div>
              </>
            ) : tab === "plan" ? (
              <>
                {drillRoot && (
                  <div className="tc-activity-section">
                    <div className="tc-activity-label">排期范围</div>
                    <div className="tc-activity-choices">
                      <button
                        type="button"
                        className={`tc-activity-choice ${
                          effectivePlanScope === "graph" ? "tc-activity-choice-active" : ""
                        }`}
                        onClick={() => setPlanScope("graph")}
                      >
                        全图
                      </button>
                      <button
                        type="button"
                        className={`tc-activity-choice ${
                          effectivePlanScope === "subtree" ? "tc-activity-choice-active" : ""
                        }`}
                        onClick={() => setPlanScope("subtree")}
                      >
                        当前子树 ({drillRoot})
                      </button>
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  className="tc-btn tc-btn-primary tc-activity-copy-btn"
                  disabled={copying || !activeGraphId}
                  onClick={() => void handleCopyPlanBrief()}
                >
                  <Copy size={13} />
                  <span>{copying ? "编译中…" : "复制排期素材"}</span>
                </button>

                {planDoc?.exists ? (
                  <div className="tc-plan-doc-box">
                    <div className="tc-plan-doc-meta">
                      <FileText size={13} />
                      <span>
                        剧本更新于{" "}
                        {planDoc.updatedAt ? formatRelativeTime(planDoc.updatedAt) : "本地"}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="tc-btn tc-btn-ghost tc-btn-sm tc-activity-copy-btn"
                      onClick={handleOpenPlaybook}
                    >
                      <span>预览执行剧本</span>
                    </button>
                  </div>
                ) : (
                  <div className="tc-activity-hint">
                    已内嵌排期与落盘规约；复制后粘贴给任意 AI，或在已连 MCP 的 Agent
                    中直接询问任务优先级即可生成剧本。
                  </div>
                )}
              </>
            ) : (
              <>
                {(drillRoot || multiGraph) && (
                  <div className="tc-activity-section">
                    <div className="tc-activity-label">诊断范围</div>
                    <div className="tc-activity-choices">
                      <button
                        type="button"
                        className={`tc-activity-choice ${
                          effectiveDecoupleScope === "graph" ? "tc-activity-choice-active" : ""
                        }`}
                        onClick={() => setDecoupleScope("graph")}
                      >
                        当前图谱
                      </button>
                      {drillRoot && (
                        <button
                          type="button"
                          className={`tc-activity-choice ${
                            effectiveDecoupleScope === "subtree" ? "tc-activity-choice-active" : ""
                          }`}
                          onClick={() => setDecoupleScope("subtree")}
                        >
                          当前子树 ({drillRoot})
                        </button>
                      )}
                      {multiGraph && (
                        <button
                          type="button"
                          className={`tc-activity-choice ${
                            effectiveDecoupleScope === "all" ? "tc-activity-choice-active" : ""
                          }`}
                          onClick={() => setDecoupleScope("all")}
                        >
                          全工作区扫描
                        </button>
                      )}
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  className="tc-btn tc-btn-primary tc-activity-copy-btn"
                  disabled={copying || (effectiveDecoupleScope !== "all" && !activeGraphId)}
                  onClick={() => void handleCopyDecouplingBrief()}
                >
                  <Copy size={13} />
                  <span>{copying ? "诊断中…" : "复制解耦素材"}</span>
                </button>

                <div className="tc-activity-hint">
                  已内嵌边级两问测试与两阶段提案规约；复制后粘贴给 AI 先审阅解耦提案与保留卡点，同意后再提交图谱
                  Patch。
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
