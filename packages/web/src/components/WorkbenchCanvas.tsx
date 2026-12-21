import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  getNodesBounds,
  getViewportForBounds,
  useReactFlow,
  useStore,
  type Connection,
  type Edge as RfEdge,
  type Node as RfNode
} from "@xyflow/react";
import {
  applySelectedPatchOps,
  computePatchPreviewHighlights,
  computeTaskLanes,
  deriveGraph,
  edgeKey,
  projectGraph,
  type EdgeKind,
  type Graph,
  type PatchPreviewHighlights,
  type RenderEdge,
  type RenderGraph,
  type TaskLaneItem,
  type TaskLanesResult
} from "@tchain/core";
import { GitPullRequest, Info, Route, Trash2, X } from "lucide-react";
import { reviewNodeIds } from "../reviewNavigation.js";
import { runElkLayout, type LayoutResult } from "../layout/layoutClient.js";
import {
  computeSwimlaneLayout,
  getSwimlaneCollapsedKey,
  type SwimlaneLayoutResult
} from "../layout/swimlaneLayout.js";
import { useWorkbenchStore, type ReviewFocusMode } from "../store.js";
import { CapsuleNode } from "./CapsuleNode.js";
import { ContainerNode } from "./ContainerNode.js";
import { ElkEdge } from "./ElkEdge.js";
import { ExternalStubNode } from "./ExternalStubNode.js";
import { PatchUnlockBanner } from "./PatchUnlockBanner.js";
import { SwimlaneRowNode, SwimlaneStageNode } from "./SwimlaneNodes.js";
import { TaskLaneLegend } from "./TaskLaneLegend.js";
import {
  TASK_LANE_PALETTE,
  getTaskLaneColor,
  type NodeLaneHighlight
} from "./taskLaneTheme.js";
import { ThoughtNode } from "./ThoughtNode.js";
import {
  getPrimaryLiveSessionsForNode,
  summarizeLaneLiveSessions,
  type LaneLiveSessionSummary
} from "../utils/runtimeSessions.js";

const nodeTypes = {
  thought: ThoughtNode,
  container: ContainerNode,
  stub: ExternalStubNode,
  capsule: CapsuleNode,
  swimlaneRow: SwimlaneRowNode,
  swimlaneStage: SwimlaneStageNode
};

const edgeTypes = {
  elk: ElkEdge
};

function captureSwimlanePan(event: PointerEvent<HTMLDivElement>) {
  if (event.pointerType !== "mouse" || event.button !== 0 || event.shiftKey) return;
  const target = event.target;
  if (!(target instanceof Element) || !target.closest(".react-flow__pane")) return;
  if (target.closest("button, .nopan, .react-flow__handle")) return;

  // Keep hover on the original target while panning. Crossing cards or the legend
  // otherwise rebuilds the highlights for the whole graph. Up/cancel releases capture.
  target.setPointerCapture(event.pointerId);
}

const REVIEW_FOCUS_OPTIONS: Array<{ id: ReviewFocusMode; label: string; title: string }> = [
  { id: "hide", label: "仅变更", title: "只保留本次提案涉及的节点与连线，隐匿其余内容" },
  { id: "dim", label: "降噪", title: "保留全图，仅淡化与提案无关的节点与连线" },
  { id: "off", label: "全图", title: "显示完整图谱，不做焦点处理" }
];

const EDGE_KIND_OPTIONS: Array<{ id: EdgeKind; label: string }> = [
  { id: "flow", label: "主推进 (flow)" },
  { id: "depends_on", label: "前置依赖 (depends_on)" },
  { id: "revises", label: "回流修正 (revises)" }
];

export function WorkbenchCanvas() {
  const graph = useWorkbenchStore((s) => s.graph);
  const activeWorkspaceId = useWorkbenchStore((s) => s.activeWorkspaceId);
  const activeGraphId = useWorkbenchStore((s) => s.activeGraphId);
  const sessionsByNodeId = useWorkbenchStore((s) => s.sessionsByNodeId);
  const view = useWorkbenchStore((s) => s.view);
  const drillRoot = useWorkbenchStore((s) => s.drillRoot);
  const collapsed = useWorkbenchStore((s) => s.collapsedByView[s.view]);
  const showDiscarded = useWorkbenchStore((s) => s.showDiscarded);
  const showParked = useWorkbenchStore((s) => s.showParked);
  const focusHideDimmed = useWorkbenchStore((s) => s.focusHideDimmed);
  const dimCrossHierarchyEdges = useWorkbenchStore((s) => s.dimCrossHierarchyEdges);
  const swimlaneMode = useWorkbenchStore((s) => s.swimlaneMode);
  const swimlaneCollapsed = useWorkbenchStore((s) => s.swimlaneCollapsed);
  const activeTaskLaneIndex = useWorkbenchStore((s) => s.activeTaskLaneIndex);
  const hoveredTaskLaneIndex = useWorkbenchStore((s) => s.hoveredTaskLaneIndex);
  const taskLaneLegendCollapsed = useWorkbenchStore((s) => s.taskLaneLegendCollapsed);

  const reviewTarget = useWorkbenchStore((s) => s.reviewTarget);
  const reviewFocusMode = useWorkbenchStore((s) => s.reviewFocusMode);
  const setReviewFocusMode = useWorkbenchStore((s) => s.setReviewFocusMode);
  const pendingPatches = useWorkbenchStore((s) => s.pendingPatches);
  const pendingExternalChange = useWorkbenchStore((s) => s.pendingExternalChange);
  const reviewSelectedIndices = useWorkbenchStore((s) => s.reviewSelectedIndices);

  const selectedNodeId = useWorkbenchStore((s) => s.selectedNodeId);
  const selectedEdge = useWorkbenchStore((s) => s.selectedEdge);
  const hoveredNodeId = useWorkbenchStore((s) => s.hoveredNodeId);
  const fitViewNonce = useWorkbenchStore((s) => s.fitViewNonce);
  const fitViewTarget = useWorkbenchStore((s) => s.fitViewTarget);
  const mutating = useWorkbenchStore((s) => s.mutating);

  const selectNode = useWorkbenchStore((s) => s.selectNode);
  const selectEdge = useWorkbenchStore((s) => s.selectEdge);
  const setHoveredNode = useWorkbenchStore((s) => s.setHoveredNode);
  const toggleCollapse = useWorkbenchStore((s) => s.toggleCollapse);
  const drillInto = useWorkbenchStore((s) => s.drillInto);
  const jumpToNode = useWorkbenchStore((s) => s.jumpToNode);
  const openPreviewDoc = useWorkbenchStore((s) => s.openPreviewDoc);
  const setShowDiscarded = useWorkbenchStore((s) => s.setShowDiscarded);
  const setShowParked = useWorkbenchStore((s) => s.setShowParked);
  const setSwimlaneMode = useWorkbenchStore((s) => s.setSwimlaneMode);
  const toggleTaskLaneFilter = useWorkbenchStore((s) => s.toggleTaskLaneFilter);
  const setHoveredTaskLane = useWorkbenchStore((s) => s.setHoveredTaskLane);
  const setTaskLaneLegendCollapsed = useWorkbenchStore((s) => s.setTaskLaneLegendCollapsed);
  const focusTaskLaneNodes = useWorkbenchStore((s) => s.focusTaskLaneNodes);
  const setLayoutStats = useWorkbenchStore((s) => s.setLayoutStats);
  const submitOps = useWorkbenchStore((s) => s.submitOps);

  const reactFlow = useReactFlow();
  const viewportWidth = useStore((s) => s.width);
  const viewportHeight = useStore((s) => s.height);
  const [layoutResult, setLayoutResult] = useState<LayoutResult | null>(null);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const [nodeMeasurements, setNodeMeasurements] = useState<{
    renderHash: string;
    heights: ReadonlyMap<string, number>;
  } | null>(null);
  const latestReqRef = useRef(0);

  const isPresentation = view === "report" || view === "spine";
  const canEdit = !isPresentation && reviewTarget === null;

  // Compute effective preview graph & diff highlights when in Review Mode (PRD §7.6)
  const { displayGraph, previewHighlights, reviewLabel, reviewChangedIds } = useMemo<{
    displayGraph: Graph | null;
    previewHighlights: PatchPreviewHighlights | null;
    reviewLabel: string | null;
    reviewChangedIds: string[];
  }>(() => {
    if (!graph) {
      return { displayGraph: null, previewHighlights: null, reviewLabel: null, reviewChangedIds: [] };
    }
    if (!reviewTarget) {
      return { displayGraph: graph, previewHighlights: null, reviewLabel: null, reviewChangedIds: [] };
    }

    if (reviewTarget.kind === "external" && pendingExternalChange) {
      const highlights = computePatchPreviewHighlights(
        graph,
        pendingExternalChange.nextGraph,
        pendingExternalChange.ops
      );
      return {
        displayGraph: pendingExternalChange.nextGraph,
        previewHighlights: highlights,
        reviewLabel: `正在预览外部修改（${pendingExternalChange.file}）`,
        reviewChangedIds: reviewNodeIds(graph, pendingExternalChange.nextGraph, pendingExternalChange.ops)
      };
    }

    if (reviewTarget.kind === "patch") {
      const item = pendingPatches.find((p) => p.patch.id === reviewTarget.patchId);
      if (item) {
        if (reviewSelectedIndices.length === 0) {
          return {
            displayGraph: graph,
            previewHighlights: null,
            reviewLabel: `正在审查 AI 提案「${item.patch.title}」（未勾选任何变更）`,
            reviewChangedIds: []
          };
        }
        try {
          const applied = applySelectedPatchOps(graph, item.patch, reviewSelectedIndices);
          const selectedOps = item.patch.ops.filter((_, i) => reviewSelectedIndices.includes(i));
          const highlights = computePatchPreviewHighlights(graph, applied.graph, selectedOps);
          return {
            displayGraph: applied.graph,
            previewHighlights: highlights,
            reviewLabel: selectedOps.length
              ? `正在预览 AI 提案「${item.patch.title}」（绿色虚线 = 新增，琥珀光晕 = 修改）`
              : `正在预览「${item.patch.title}」（仅记录，任务和排期不变）`,
            reviewChangedIds: reviewNodeIds(graph, applied.graph, selectedOps)
          };
        } catch {
          return {
            displayGraph: graph,
            previewHighlights: null,
            reviewLabel: `正在审查 AI 提案「${item.patch.title}」（当前勾选存在校验错误）`,
            reviewChangedIds: []
          };
        }
      }
    }

    return { displayGraph: graph, previewHighlights: null, reviewLabel: null, reviewChangedIds: [] };
  }, [graph, reviewTarget, pendingPatches, pendingExternalChange, reviewSelectedIndices]);

  // Review focus: reuse the focus-view treatment so only the proposal's changes stand out.
  const reviewFocusActive = reviewFocusMode !== "off" && reviewChangedIds.length > 0;
  const previewFocus = useMemo(
    () =>
      reviewFocusActive
        ? { nodeIds: reviewChangedIds, hideOthers: reviewFocusMode === "hide" && !swimlaneMode }
        : undefined,
    [reviewFocusActive, reviewChangedIds, reviewFocusMode, swimlaneMode]
  );
  // Swimlane layout ignores projection visibility, so it can only dim (never hide) unrelated cards.
  const swimlaneReviewBright = useMemo(() => {
    if (!swimlaneMode || !reviewFocusActive || !displayGraph) return null;
    const derived = deriveGraph(displayGraph);
    const bright = new Set<string>(reviewChangedIds);
    for (const id of reviewChangedIds) {
      for (const anc of derived.ancestorsMap.get(id) ?? []) bright.add(anc);
    }
    return bright;
  }, [swimlaneMode, reviewFocusActive, displayGraph, reviewChangedIds]);

  const pendingPatchFiles = useMemo(
    () => (view === "spine" ? pendingPatches.map((item) => item.patch) : undefined),
    [view, pendingPatches]
  );

  const renderGraph: RenderGraph | null = useMemo(() => {
    if (!displayGraph) return null;
    return projectGraph(displayGraph, {
      view,
      drillRoot,
      collapsed,
      showDiscarded,
      showParked,
      focusHideDimmed,
      ...(previewFocus ? { previewFocus } : {}),
      ...(pendingPatchFiles ? { pendingPatches: pendingPatchFiles } : {}),
      revealNodeIds: fitViewTarget?.nonce === fitViewNonce ? fitViewTarget.nodeIds : []
    });
  }, [
    displayGraph,
    view,
    drillRoot,
    collapsed,
    showDiscarded,
    showParked,
    focusHideDimmed,
    previewFocus,
    pendingPatchFiles,
    fitViewTarget,
    fitViewNonce
  ]);

  const taskLanesResult: TaskLanesResult | null = useMemo(() => {
    if (!displayGraph) return null;
    return computeTaskLanes(displayGraph, {
      scopeNodeId: drillRoot,
      includeDone: true
    });
  }, [displayGraph, drillRoot]);

  const swimlaneCollapsedKey = getSwimlaneCollapsedKey(swimlaneCollapsed);
  const activeExpectedHash = renderGraph
    ? swimlaneMode
      ? `swimlane::${renderGraph.renderHash}::${swimlaneCollapsedKey}`
      : renderGraph.renderHash
    : undefined;

  const measuredContentHeights = nodeMeasurements?.renderHash === activeExpectedHash
    ? nodeMeasurements?.heights
    : undefined;
  const handleMeasureHeight = useCallback((id: string, layoutHash: string, height: number) => {
    // Measurements from the preceding projection must not size newly edited cards.
    if (layoutHash !== activeExpectedHash) return;
    setNodeMeasurements((previous) => {
      const heights = previous?.renderHash === layoutHash ? previous.heights : new Map<string, number>();
      if ((heights.get(id) ?? 0) >= height) return previous;
      return { renderHash: layoutHash, heights: new Map(heights).set(id, height) };
    });
  }, [activeExpectedHash]);

  const swimlaneLayout: SwimlaneLayoutResult | null = useMemo(() => {
    if (!swimlaneMode || !displayGraph || !renderGraph || !taskLanesResult) return null;
    return computeSwimlaneLayout({
      graph: displayGraph,
      taskLanes: taskLanesResult,
      view,
      renderHash: renderGraph.renderHash,
      collapsed: swimlaneCollapsed,
      focusIds: renderGraph.focus.focusIds,
      activeIds: renderGraph.focus.activeIds,
      nextIds: renderGraph.focus.nextIds,
      pathIds: renderGraph.focus.pathIds,
      measuredContentHeights
    });
  }, [
    swimlaneMode,
    displayGraph,
    renderGraph,
    taskLanesResult,
    view,
    swimlaneCollapsed,
    measuredContentHeights
  ]);

  useEffect(() => {
    if (swimlaneMode) {
      if (swimlaneLayout) {
        setLayoutStats(swimlaneLayout.durationMs, false);
        setLayoutError(null);
      }
      return;
    }
    if (!renderGraph) {
      setLayoutResult(null);
      return;
    }

    const reqId = ++latestReqRef.current;
    let cancelled = false;

    runElkLayout(renderGraph, measuredContentHeights, taskLanesResult)
      .then(({ result, cacheHit }) => {
        if (cancelled || reqId !== latestReqRef.current) return;
        setLayoutResult(result);
        setLayoutError(null);
        setLayoutStats(result.durationMs, cacheHit);
      })
      .catch((err) => {
        if (cancelled || reqId !== latestReqRef.current) return;
        setLayoutError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      cancelled = true;
    };
  }, [swimlaneMode, swimlaneLayout, renderGraph, measuredContentHeights, taskLanesResult, setLayoutStats]);

  const activeLayout: LayoutResult | null = swimlaneMode ? swimlaneLayout : layoutResult;

  const prevFitTriggerRef = useRef<string>("");
  useEffect(() => {
    // Never consume a focus request using coordinates from the previous projection.
    if (
      !activeLayout || activeLayout.renderHash !== activeExpectedHash || !renderGraph ||
      !viewportWidth || !viewportHeight || !reactFlow.viewportInitialized
    ) return;
    const targetIds = fitViewTarget?.nonce === fitViewNonce ? fitViewTarget.nodeIds : null;
    const key = JSON.stringify([
      renderGraph.graphId, view, drillRoot, swimlaneMode, fitViewNonce, targetIds,
      targetIds ? [activeLayout.renderHash, viewportWidth, viewportHeight] : null
    ]);
    if (prevFitTriggerRef.current === key) return;
    const targets = targetIds ? new Set(targetIds) : null;
    const focusedNodes = activeLayout.nodes.filter((node) => !targets || targets.has(node.id));
    const boxSources =
      !targets && swimlaneMode && swimlaneLayout && swimlaneLayout.rows.length > 0
        ? [
            ...swimlaneLayout.rows.map((r) => ({
              id: r.id,
              position: { x: r.x, y: r.y },
              width: r.width,
              height: r.height,
              data: {}
            })),
            ...swimlaneLayout.stages.map((s) => ({
              id: s.id,
              position: { x: s.x, y: s.y },
              width: s.width,
              height: s.totalHeight,
              data: {}
            }))
          ]
        : (focusedNodes.length > 0 ? focusedNodes : activeLayout.nodes).map((node) => ({
            id: node.id,
            position: { x: node.x, y: node.y },
            width: node.width,
            height: node.height,
            data: {}
          }));
    if (boxSources.length === 0) return;
    const bounds = getNodesBounds(boxSources);
    let cancelled = false;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const viewport = getViewportForBounds(bounds, viewportWidth, viewportHeight,
          0.05, targetIds ? 1 : 2, targetIds ? 0.2 : view === "report" ? 0.14 : 0.08);
        void reactFlow.setViewport(viewport, { duration: 220 }).then((applied) => {
          if (applied && !cancelled) prevFitTriggerRef.current = key;
        });
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [activeLayout, activeExpectedHash, swimlaneMode, swimlaneLayout, renderGraph, view, drillRoot, fitViewNonce, fitViewTarget,
    viewportWidth, viewportHeight, reactFlow]);

  const handleOpenFirstAttachment = useCallback(
    (nodeId: string) => {
      selectNode(nodeId);
      const node = displayGraph?.nodes.find((n) => n.id === nodeId);
      const firstLocal = node?.attachments?.find((a) => a.path);
      if (firstLocal?.path) {
        openPreviewDoc({ path: firstLocal.path, title: firstLocal.title });
      }
    },
    [displayGraph, selectNode, openPreviewDoc]
  );

  const handleRevealBucket = useCallback(
    (bucket: "discarded" | "parked") => {
      if (bucket === "discarded") setShowDiscarded(true);
      else setShowParked(true);
    },
    [setShowDiscarded, setShowParked]
  );

  // Handle-to-handle semantic edge creation (PRD §6.6)
  const handleConnect = useCallback(
    (conn: Connection) => {
      if (!canEdit || !conn.source || !conn.target || conn.source === conn.target) return;
      void submitOps(
        [
          {
            op: "add_edge",
            source: conn.source,
            target: conn.target,
            kind: "flow"
          }
        ],
        { label: `已新增连线 ${conn.source} → ${conn.target}` }
      );
    },
    [canEdit, submitOps]
  );

  const activeFocusTarget = hoveredNodeId ?? selectedNodeId;
  const focusedLaneIndex = swimlaneMode ? (hoveredTaskLaneIndex ?? activeTaskLaneIndex) : null;

  const laneByIndex = useMemo(() => {
    const byIdx = new Map<number, TaskLaneItem>();
    if (!taskLanesResult) return byIdx;
    for (const lane of taskLanesResult.lanes) {
      byIdx.set(lane.laneIndex, lane);
    }
    return byIdx;
  }, [taskLanesResult]);

  const laneLiveSummaries = useMemo(() => {
    const map = new Map<number, LaneLiveSessionSummary>();
    if (isPresentation || !taskLanesResult) return map;
    for (const lane of taskLanesResult.lanes) {
      const summary = summarizeLaneLiveSessions(
        lane.nodeIds,
        sessionsByNodeId,
        activeWorkspaceId,
        activeGraphId
      );
      if (summary.total > 0) {
        map.set(lane.laneIndex, summary);
      }
    }
    return map;
  }, [isPresentation, taskLanesResult, sessionsByNodeId, activeWorkspaceId, activeGraphId]);

  const handleLocateLane = useCallback(
    (lane: TaskLaneItem) => {
      focusTaskLaneNodes(lane.nodeIds, lane.laneIndex);
    },
    [focusTaskLaneNodes]
  );

  const resolveLaneHighlight = useCallback(
    (nodeId: string): {
      laneHighlight?: NodeLaneHighlight;
      laneUnassignedDimmed?: boolean;
    } => {
      if (!swimlaneMode || !taskLanesResult) return {};
      const laneIdx = taskLanesResult.nodeToLaneIndex.get(nodeId);
      if (laneIdx === undefined) return {};
      const lane = laneByIndex.get(laneIdx);
      if (!lane) return {};
      const color = getTaskLaneColor(laneIdx);
      const focused = focusedLaneIndex === laneIdx;
      const dimmed = focusedLaneIndex !== null && focusedLaneIndex !== laneIdx;
      return {
        laneHighlight: {
          laneIndex: laneIdx,
          laneTitle: lane.title,
          isDoneLane: lane.kind === "done",
          color,
          focused,
          dimmed
        }
      };
    },
    [swimlaneMode, taskLanesResult, laneByIndex, focusedLaneIndex]
  );

  const withSwimlaneReviewDim = useCallback(
    <T extends { dimmed: boolean }>(id: string, renderNode: T): T =>
      swimlaneReviewBright && !swimlaneReviewBright.has(id)
        ? { ...renderNode, dimmed: true }
        : renderNode,
    [swimlaneReviewBright]
  );

  const rfNodes: RfNode[] = useMemo(() => {
    if (!activeLayout) return [];
    const out: RfNode[] = [];

    if (swimlaneMode && swimlaneLayout) {
      for (const st of swimlaneLayout.stages) {
        out.push({
          id: st.id,
          type: "swimlaneStage",
          position: { x: st.x, y: st.y },
          width: st.width,
          height: st.totalHeight,
          style: { width: st.width, height: st.totalHeight, pointerEvents: "none" },
          zIndex: -200,
          draggable: false,
          selectable: false,
          data: {
            stage: st.stage,
            headerHeight: st.headerHeight
          }
        });
      }

      for (const row of swimlaneLayout.rows) {
        const isSelectedRow = activeTaskLaneIndex === row.lane.laneIndex;
        const isDimmedRow =
          focusedLaneIndex !== null && focusedLaneIndex !== row.lane.laneIndex;
        out.push({
          id: row.id,
          type: "swimlaneRow",
          position: { x: row.x, y: row.y },
          width: row.width,
          height: row.height,
          style: { width: row.width, height: row.height },
          zIndex: -150,
          draggable: false,
          selectable: false,
          data: {
            lane: row.lane,
            headerWidth: row.headerWidth,
            selected: isSelectedRow,
            dimmed: isDimmedRow,
            collapsibleContainerId: row.collapsibleContainerId,
            isModuleCollapsed: row.isModuleCollapsed,
            liveSummary: laneLiveSummaries.get(row.lane.laneIndex),
            onToggleCollapse: toggleCollapse,
            onToggleFilter: toggleTaskLaneFilter,
            onHoverLane: setHoveredTaskLane
          }
        });
      }
    }

    for (const pn of activeLayout.nodes) {
      const diffState = previewHighlights?.addedNodeIds.has(pn.id)
        ? ("added" as const)
        : previewHighlights?.modifiedNodeIds.has(pn.id)
          ? ("modified" as const)
          : undefined;
      const statusTransition = previewHighlights?.nodeStatusTransitions.get(pn.id);
      const fieldChanges = previewHighlights?.nodeFieldChanges.get(pn.id);
      const diffTooltip =
        fieldChanges && fieldChanges.length > 0
          ? fieldChanges.map((c) => `${c.field}: ${c.before} → ${c.after}`).join("\n")
          : undefined;

      if (pn.kind === "container" && pn.renderNode) {
        out.push({
          id: pn.id,
          type: "container",
          position: { x: pn.x, y: pn.y },
          width: pn.width,
          height: pn.height,
          style: { width: pn.width, height: pn.height },
          zIndex: pn.zIndex,
          selected: selectedNodeId === pn.id,
          draggable: false,
          selectable: true,
          data: {
            renderNode: withSwimlaneReviewDim(pn.id, pn.renderNode),
            view,
            connectable: canEdit,
            layoutHash: activeLayout.renderHash,
            onMeasureHeight: handleMeasureHeight,
            diffState,
            statusTransition,
            diffTooltip,
            onToggleCollapse: toggleCollapse,
            onDrillInto: drillInto,
            onOpenFirstAttachment: handleOpenFirstAttachment
          }
        });
        continue;
      }
      if (pn.kind === "stub" && pn.stub) {
        out.push({
          id: pn.id,
          type: "stub",
          position: { x: pn.x, y: pn.y },
          width: pn.width,
          height: pn.height,
          style: { width: pn.width, height: pn.height },
          zIndex: pn.zIndex,
          draggable: false,
          selectable: false,
          data: {
            stub: pn.stub,
            onJumpToNode: jumpToNode
          }
        });
        continue;
      }
      if (pn.kind === "capsule" && pn.capsule) {
        out.push({
          id: pn.id,
          type: "capsule",
          position: { x: pn.x, y: pn.y },
          width: pn.width,
          height: pn.height,
          style: { width: pn.width, height: pn.height },
          zIndex: pn.zIndex,
          draggable: false,
          selectable: false,
          data: {
            capsule: pn.capsule,
            onRevealBucket: handleRevealBucket
          }
        });
        continue;
      }
      const laneProps = resolveLaneHighlight(pn.id);
      const thoughtRenderNode = withSwimlaneReviewDim(pn.id, pn.renderNode!);
      const liveSessions =
        isPresentation
          ? undefined
          : getPrimaryLiveSessionsForNode(
              sessionsByNodeId[pn.id],
              activeWorkspaceId,
              activeGraphId,
              pn.id
            );
      out.push({
        id: pn.id,
        type: "thought",
        position: { x: pn.x, y: pn.y },
        width: pn.width,
        height: pn.height,
        style: { width: pn.width, height: pn.height },
        zIndex: laneProps.laneHighlight?.focused ? pn.zIndex + 10 : pn.zIndex,
        selected: selectedNodeId === pn.id,
        draggable: false,
        selectable: true,
        data: {
          renderNode: thoughtRenderNode,
          view,
          selected: selectedNodeId === pn.id,
          connectable: canEdit && !swimlaneMode,
          compactSwimlane: swimlaneMode,
          ...(liveSessions && liveSessions.length > 0 ? { liveSessions } : {}),
          layoutHash: activeLayout.renderHash,
          onMeasureHeight: handleMeasureHeight,
          diffState,
          statusTransition,
          diffTooltip,
          ...laneProps,
          onToggleCollapse: toggleCollapse,
          onDrillInto: drillInto,
          onOpenFirstAttachment: handleOpenFirstAttachment
        }
      });
    }
    return out;
  }, [
    activeLayout,
    swimlaneMode,
    swimlaneLayout,
    activeTaskLaneIndex,
    focusedLaneIndex,
    toggleTaskLaneFilter,
    setHoveredTaskLane,
    selectedNodeId,
    view,
    canEdit,
    handleMeasureHeight,
    previewHighlights,
    resolveLaneHighlight,
    withSwimlaneReviewDim,
    toggleCollapse,
    drillInto,
    handleOpenFirstAttachment,
    jumpToNode,
    handleRevealBucket,
    sessionsByNodeId,
    activeWorkspaceId,
    activeGraphId,
    laneLiveSummaries
  ]);

  const rfEdges: RfEdge[] = useMemo(() => {
    if (!activeLayout || !renderGraph) return [];
    const nodeDimMap = new Map<string, boolean>(
      activeLayout.nodes
        .filter((n) => n.renderNode)
        .map((n) => [n.id, withSwimlaneReviewDim(n.id, n.renderNode!).dimmed])
    );

    return activeLayout.edges.map((pe) => {
      const re = pe.edge;
      const connectedToActive =
        activeFocusTarget !== null &&
        (re.source === activeFocusTarget || re.target === activeFocusTarget);

      const isSelected =
        selectedEdge !== null &&
        re.originalEdges.some(
          (oe) => oe.source === selectedEdge.source && oe.target === selectedEdge.target
        );

      const diffAdded =
        previewHighlights !== null &&
        re.originalEdges.some((oe) =>
          previewHighlights.addedEdgeKeys.has(edgeKey(oe.source, oe.target))
        );

      const endpointDimmed =
        (view === "focus" || reviewFocusActive) &&
        (nodeDimMap.get(re.source) === true || nodeDimMap.get(re.target) === true);

      const crossLayerDimmed =
        dimCrossHierarchyEdges && re.isCrossHierarchy && !connectedToActive && !isSelected;

      let laneStroke: string | undefined;
      let laneMarkerId: string | undefined;
      let laneHandoff = false;
      let laneFocused = false;
      let laneDimmed = false;

      if (swimlaneMode && taskLanesResult && re.kind !== "revises" && !re.isCapsuleEdge) {
        const srcLane = taskLanesResult.nodeToLaneIndex.get(re.source);
        const tgtLane = taskLanesResult.nodeToLaneIndex.get(re.target);
        if (srcLane !== undefined && srcLane === tgtLane) {
          const color = getTaskLaneColor(srcLane);
          laneStroke = color.accent;
          laneMarkerId = color.markerId;
          if (focusedLaneIndex !== null) {
            laneFocused = focusedLaneIndex === srcLane;
            laneDimmed = focusedLaneIndex !== srcLane;
          }
        } else {
          laneHandoff = true;
          if (focusedLaneIndex !== null) {
            const touchesFocused =
              srcLane === focusedLaneIndex || tgtLane === focusedLaneIndex;
            laneDimmed = !touchesFocused;
          }
        }
      }

      return {
        id: pe.id,
        source: re.source,
        target: re.target,
        type: "elk",
        zIndex: isSelected || connectedToActive || diffAdded || laneFocused ? 150 : laneStroke ? 80 : 50,
        data: {
          renderEdge: re,
          points: pe.points,
          highlighted: connectedToActive,
          selected: isSelected,
          diffAdded,
          clickable: canEdit && !re.isCapsuleEdge && re.originalEdges.length > 0,
          isSpine: view === "spine",
          dimmed: endpointDimmed || crossLayerDimmed || laneDimmed,
          ...(laneStroke ? { laneStroke, laneMarkerId } : {}),
          ...(laneHandoff ? { laneHandoff } : {}),
          ...(laneFocused ? { laneFocused } : {})
        }
      };
    });
  }, [
    activeLayout,
    renderGraph,
    activeFocusTarget,
    selectedEdge,
    previewHighlights,
    view,
    canEdit,
    dimCrossHierarchyEdges,
    swimlaneMode,
    taskLanesResult,
    focusedLaneIndex,
    reviewFocusActive,
    withSwimlaneReviewDim
  ]);

  return (
    <div
      className={`tc-canvas-shell ${view === "report" ? "tc-canvas-report" : ""} ${
        view === "spine" ? "tc-canvas-spine" : ""
      }`.trim()}
    >
      {/* SVG Arrowhead marker defs shared by all ElkEdge instances */}
      <svg className="tc-svg-defs" aria-hidden="true">
        <defs>
          <marker
            id="tc-arrow-default"
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="#64748b" />
          </marker>
          <marker
            id="tc-arrow-highlight"
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerWidth="7.5"
            markerHeight="7.5"
            orient="auto-start-reverse"
          >
            <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="#2563eb" />
          </marker>
          <marker
            id="tc-arrow-added"
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerWidth="7.5"
            markerHeight="7.5"
            orient="auto-start-reverse"
          >
            <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="#10b981" />
          </marker>
          <marker
            id="tc-arrow-revises"
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerWidth="7.5"
            markerHeight="7.5"
            orient="auto-start-reverse"
          >
            <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="#d97706" />
          </marker>
          <marker
            id="tc-arrow-muted"
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerWidth="6.5"
            markerHeight="6.5"
            orient="auto-start-reverse"
          >
            <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="#94a3b8" />
          </marker>
          {TASK_LANE_PALETTE.map((palette) => (
            <marker
              key={palette.markerId}
              id={palette.markerId}
              viewBox="0 0 10 10"
              refX="8.5"
              refY="5"
              markerWidth="7.5"
              markerHeight="7.5"
              orient="auto-start-reverse"
            >
              <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill={palette.accent} />
            </marker>
          ))}
        </defs>
      </svg>

      {swimlaneMode && taskLanesResult && (
        <TaskLaneLegend
          result={taskLanesResult}
          activeLaneIndex={activeTaskLaneIndex}
          hoveredLaneIndex={hoveredTaskLaneIndex}
          collapsed={taskLaneLegendCollapsed}
          laneLiveSummaries={laneLiveSummaries}
          onToggleCollapsed={setTaskLaneLegendCollapsed}
          onToggleFilter={toggleTaskLaneFilter}
          onHoverLane={setHoveredTaskLane}
          onLocateLane={handleLocateLane}
          onClose={() => setSwimlaneMode(false)}
        />
      )}

      {reviewLabel && (
        <div className="tc-canvas-notice tc-canvas-notice-review">
          <GitPullRequest size={14} />
          <span className="tc-canvas-notice-text">{reviewLabel}</span>
          {reviewChangedIds.length > 0 && (
            <div className="tc-review-focus-group" role="group" aria-label="审阅焦点模式">
              {REVIEW_FOCUS_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`tc-review-focus-btn ${reviewFocusMode === opt.id ? "tc-review-focus-active" : ""}`}
                  title={opt.title}
                  onClick={() => setReviewFocusMode(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {!reviewLabel && selectedEdge && canEdit && (
        <div className="tc-edge-toolbar" role="toolbar" aria-label="编辑选中连线">
          <span className="tc-edge-toolbar-label">
            连线 <code>{selectedEdge.source}</code> → <code>{selectedEdge.target}</code>
          </span>
          <div className="tc-edge-kind-group">
            {EDGE_KIND_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={mutating}
                className={`tc-tool-btn tc-tool-sm ${
                  selectedEdge.kind === opt.id ? "tc-tool-active" : ""
                }`}
                onClick={() => {
                  void submitOps(
                    [
                      {
                        op: "add_edge",
                        source: selectedEdge.source,
                        target: selectedEdge.target,
                        kind: opt.id
                      }
                    ],
                    { label: `连线类型已切换为 ${opt.id}` }
                  ).then((ok) => {
                    if (ok) selectEdge({ ...selectedEdge, kind: opt.id });
                  });
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={mutating}
            className="tc-tool-btn tc-tool-sm tc-tool-danger"
            title="删除该连线 (Delete)"
            onClick={() => {
              void submitOps(
                [
                  {
                    op: "remove_edge",
                    source: selectedEdge.source,
                    target: selectedEdge.target
                  }
                ],
                { label: `已删除连线 ${selectedEdge.source} → ${selectedEdge.target}` }
              );
            }}
          >
            <Trash2 size={13} />
            <span>删除</span>
          </button>
          <button
            type="button"
            className="tc-icon-btn"
            title="取消选中"
            onClick={() => selectEdge(null)}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {!reviewLabel && !selectedEdge && view === "focus" && renderGraph?.focus.isFallback && (
        <div className="tc-canvas-notice">
          <Info size={14} />
          <span>
            {renderGraph.focus.message ?? "当前没有进行中的节点"} — 已展示就绪前沿与阻塞节点
          </span>
        </div>
      )}

      {!reviewLabel && !selectedEdge && !swimlaneMode && view === "spine" && renderGraph?.spine && (
        <div className="tc-canvas-notice tc-spine-summary-bar" role="status" data-spine-summary="true">
          <Route size={14} />
          <span>
            脉络视图 · {renderGraph.spine.visibleNodeCount}/{renderGraph.spine.totalNodeCount} 节点
          </span>
          {renderGraph.spine.collapsedShelvedContainerIds.length > 0 && (
            <span className="tc-spine-summary-chip">
              折叠 {renderGraph.spine.collapsedShelvedContainerIds.length} 处搁置/否决
            </span>
          )}
          {renderGraph.spine.effectiveDecisionCount > 0 && (
            <span
              className="tc-spine-summary-chip tc-spine-summary-decisions"
              data-spine-effective-decisions={renderGraph.spine.effectiveDecisionCount}
            >
              已审决定 {renderGraph.spine.effectiveDecisionCount}
            </span>
          )}
          {renderGraph.spine.pendingRecordCount > 0 && (
            <span
              className="tc-spine-summary-chip tc-spine-summary-pending"
              data-spine-pending-records={renderGraph.spine.pendingRecordCount}
            >
              待审 {renderGraph.spine.pendingRecordCount}
            </span>
          )}
        </div>
      )}

      {layoutError && (
        <div className="tc-canvas-notice tc-canvas-notice-err">
          布局计算失败：{layoutError}
        </div>
      )}

      <ReactFlow
        className={swimlaneMode ? "tc-swimlane-flow" : undefined}
        onPointerDown={swimlaneMode ? captureSwimlanePan : undefined}
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        nodesDraggable={false}
        nodesConnectable={canEdit}
        elementsSelectable={true}
        panOnScroll={false}
        zoomOnDoubleClick={false}
        minZoom={0.05}
        maxZoom={2.0}
        onConnect={handleConnect}
        onNodeClick={(_, node) => {
          if (node.type === "thought" || node.type === "container") {
            selectNode(node.id);
          }
        }}
        onEdgeClick={(_, edge) => {
          if (!canEdit) return;
          const re = (edge.data as { renderEdge?: RenderEdge } | undefined)?.renderEdge;
          const first = re?.originalEdges[0];
          if (first) {
            selectEdge({
              source: first.source,
              target: first.target,
              kind: first.kind ?? "flow"
            });
          }
        }}
        onNodeMouseEnter={(_, node) => {
          if (node.type === "thought" || node.type === "container") {
            setHoveredNode(node.id);
          }
        }}
        onNodeMouseLeave={() => setHoveredNode(null)}
        onPaneClick={() => {
          selectNode(null);
          selectEdge(null);
        }}
        proOptions={{ hideAttribution: true }}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={view === "report" ? 28 : 20}
          size={1.2}
          color={view === "report" ? "#e2e8f0" : "#cbd5e1"}
        />
        <Controls showInteractive={false} position="bottom-left" />
        {view !== "report" && (
          <MiniMap
            position="bottom-right"
            pannable
            zoomable
            nodeStrokeWidth={2}
            nodeColor={(n) => {
              if (n.type === "swimlaneRow" || n.type === "swimlaneStage") {
                return "transparent";
              }
              if (swimlaneMode && taskLanesResult) {
                const li = taskLanesResult.nodeToLaneIndex.get(n.id);
                if (li !== undefined) {
                  return getTaskLaneColor(li).accent;
                }
              }
              if (n.type === "container") return "#e2e8f0";
              if (n.type === "stub") return "#bfdbfe";
              if (n.type === "capsule") return "#cbd5e1";
              return "#94a3b8";
            }}
          />
        )}
      </ReactFlow>

      <PatchUnlockBanner />
    </div>
  );
}
