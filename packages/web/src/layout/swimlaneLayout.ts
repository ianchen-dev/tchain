import {
  deriveGraph,
  normalizeMultilineText,
  type EdgeKind,
  type Graph,
  type RenderEdge,
  type RenderEdgeOrigin,
  type RenderNode,
  type Status,
  type TaskLaneItem,
  type TaskLaneStage,
  type TaskLanesResult,
  type ViewMode
} from "@tchain/core";
import type { ElkPoint, LayoutResult, PositionedEdge, PositionedNode } from "./elkGraph.js";
import { estimateWrappedLines } from "./sizing.js";

export interface SwimlaneRowBand {
  id: string;
  lane: TaskLaneItem;
  x: number;
  y: number;
  width: number;
  height: number;
  headerWidth: number;
  collapsibleContainerId?: string;
  isModuleCollapsed: boolean;
}

export interface SwimlaneStageBand {
  id: string;
  stage: TaskLaneStage;
  x: number;
  y: number;
  width: number;
  headerHeight: number;
  totalHeight: number;
}

export interface SwimlaneLayoutResult extends LayoutResult {
  rows: SwimlaneRowBand[];
  stages: SwimlaneStageBand[];
  collapsibleContainerIds: string[];
}

const LANE_HEADER_WIDTH = 228;
const STAGE_HEADER_HEIGHT = 54;
const BOARD_PADDING = 24;
const ROW_GAP = 14;
const ROW_PAD_Y = 18;
const CELL_CARD_GAP_Y = 14;
const COLUMN_GAP = 84;
const FIRST_COL_OFFSET_X = 28;
const RIGHT_PAD = 36;

export function getSwimlaneCardWidth(view: ViewMode): number {
  return view === "report" ? 304 : 284;
}

export function getSwimlaneCollapsedKey(collapsed?: readonly string[]): string {
  if (!collapsed || collapsed.length === 0) return "";
  return [...collapsed].sort().join(",");
}

export function getSwimlaneCollapsibleContainerIds(taskLanes: TaskLanesResult): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const lane of taskLanes.lanes) {
    const primary = resolveLanePrimaryContainerId(lane);
    if (primary && !seen.has(primary)) {
      seen.add(primary);
      ids.push(primary);
    }
  }
  return ids;
}

export function resolveLanePrimaryContainerId(lane: TaskLaneItem): string | undefined {
  if (lane.containerId && lane.ownedContainerIds.includes(lane.containerId)) {
    return lane.containerId;
  }
  return undefined;
}

/**
 * Estimates compact swimlane card height (matches `.tc-card-swimlane` where
 * conclusion is clamped to 3 lines and metrics are capped to 2 pills).
 */
export function estimateSwimlaneCardHeight(rn: RenderNode, view: ViewMode): number {
  const isReport = view === "report";
  const width = getSwimlaneCardWidth(view);
  const innerWidth = width - (isReport ? 34 : 28);

  const titleFont = isReport ? 15 : 13;
  const titleLineHeight = isReport ? 21 : 18.5;
  const bodyFont = isReport ? 12.5 : 11.5;
  const bodyLineHeight = isReport ? 18 : 16.5;

  let height = isReport ? 52 : 44;
  const titleLines = estimateWrappedLines(rn.node.title, innerWidth, titleFont);
  height += titleLines * titleLineHeight;

  if (rn.node.conclusion) {
    const cLines = estimateWrappedLines(
      normalizeMultilineText(rn.node.conclusion),
      innerWidth - 16,
      bodyFont,
      3
    );
    height += 10 + cLines * bodyLineHeight + 6;
  } else if (!isReport && rn.node.description && rn.isCollapsed) {
    const dLines = estimateWrappedLines(
      normalizeMultilineText(rn.node.description),
      innerWidth,
      11.5,
      2
    );
    height += 8 + dLines * 16;
  } else if (
    rn.node.statusNote &&
    (rn.effectiveStatus === "blocked" ||
      rn.effectiveStatus === "parked" ||
      rn.effectiveStatus === "discarded")
  ) {
    const nLines = estimateWrappedLines(
      normalizeMultilineText(rn.node.statusNote),
      innerWidth,
      11.5,
      2
    );
    height += 8 + nLines * 16;
  }

  const metrics = rn.node.metrics ?? [];
  if (metrics.length > 0) {
    const shownCount = Math.min(metrics.length, 2) + (metrics.length > 2 ? 1 : 0);
    const rows = shownCount > 2 ? 2 : 1;
    height += 6 + rows * 21 + (rows - 1) * 5;
  }

  if (rn.isCollapsed) {
    height += isReport ? 30 : 26;
  }

  if (rn.node.linkedGraph) {
    height += isReport ? 40 : 34;
  }

  return Math.max(isReport ? 84 : 74, Math.ceil(height));
}

function buildStatusSummary(
  containerId: string,
  derived: ReturnType<typeof deriveGraph>
): Partial<Record<Status, number>> {
  const counts: Partial<Record<Status, number>> = {};
  for (const did of derived.descendantsMap.get(containerId) ?? []) {
    if (derived.isContainer.has(did)) continue;
    const eff = derived.effectiveStatus.get(did) ?? "todo";
    counts[eff] = (counts[eff] ?? 0) + 1;
  }
  return counts;
}

function buildSwimlaneRenderNode(
  derived: ReturnType<typeof deriveGraph>,
  nodeId: string,
  isCollapsedContainer: boolean,
  focusSet: ReadonlySet<string>,
  activeSet: ReadonlySet<string>,
  nextSet: ReadonlySet<string>,
  pathSet: ReadonlySet<string>,
  view: ViewMode
): RenderNode | null {
  const node = derived.nodeMap.get(nodeId);
  if (!node) return null;
  const effectiveStatus: Status = derived.effectiveStatus.get(nodeId) ?? "todo";
  const resolvedStatus: Status = derived.resolvedStatus.get(nodeId) ?? "todo";
  const inheritedStatusFrom = derived.inheritedStatusFrom.get(nodeId);
  const isContainer = derived.isContainer.has(nodeId);

  let focusRole: RenderNode["focusRole"] = "none";
  if (activeSet.has(nodeId)) focusRole = "active";
  else if (nextSet.has(nodeId)) focusRole = "next";
  else if (pathSet.has(nodeId)) focusRole = "path";

  const dimmed = view === "focus" && !focusSet.has(nodeId);

  return {
    id: node.id,
    ...(node.parentId ? { parentId: node.parentId } : {}),
    node,
    isContainer,
    isCollapsed: isContainer && isCollapsedContainer,
    depth: 0,
    resolvedStatus,
    effectiveStatus,
    ...(inheritedStatusFrom ? { inheritedStatusFrom } : {}),
    dimmed,
    focusRole,
    childCount: (derived.childrenMap.get(nodeId) ?? []).length,
    descendantCount: (derived.descendantsMap.get(nodeId) ?? new Set<string>()).size,
    statusSummary: isContainer ? buildStatusSummary(nodeId, derived) : {}
  };
}

/**
 * Deterministic 2D horizontal swimlane layout engine:
 * - Rows = independent task lanes (#1..#N), top to bottom.
 * - Columns = topological waves (Completed stages -> L0 ready frontier -> L1..Lk), left to right.
 * - Defaults to expanded leaf tasks, while supporting per-module and global container collapse/expand
 *   via `collapsed`: collapsed module containers render as summary cards at their entry stage column
 *   with edges cleanly lifted.
 */
export function computeSwimlaneLayout(params: {
  graph: Graph;
  taskLanes: TaskLanesResult;
  view: ViewMode;
  renderHash: string;
  collapsed?: readonly string[];
  focusIds?: readonly string[];
  activeIds?: readonly string[];
  nextIds?: readonly string[];
  pathIds?: readonly string[];
  measuredContentHeights?: ReadonlyMap<string, number>;
}): SwimlaneLayoutResult {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const {
    graph,
    taskLanes,
    view,
    renderHash,
    collapsed = [],
    focusIds = [],
    activeIds = [],
    nextIds = [],
    pathIds = [],
    measuredContentHeights
  } = params;

  const derived = deriveGraph(graph);
  const collapsedSet = new Set(collapsed);
  const focusSet = new Set(focusIds);
  const activeSet = new Set(activeIds);
  const nextSet = new Set(nextIds);
  const pathSet = new Set(pathIds);

  const cardWidth = getSwimlaneCardWidth(view);
  const leafToRenderedId = new Map<string, string>();
  const collapsibleContainerIds = getSwimlaneCollapsibleContainerIds(taskLanes);

  // 1. Resolve visible items (leaves or collapsed owned containers) per lane
  interface LaneCellItem {
    id: string;
    rn: RenderNode;
    height: number;
    origColIdx: number;
  }

  const laneResolvedItems: Array<{
    lane: TaskLaneItem;
    items: LaneCellItem[];
    primaryContainerId?: string;
    isModuleCollapsed: boolean;
  }> = [];

  const occupiedOrigCols = new Set<number>();

  for (const lane of taskLanes.lanes) {
    const ownedSet = new Set(lane.ownedContainerIds);
    const primaryContainerId = resolveLanePrimaryContainerId(lane);
    const isModuleCollapsed = Boolean(
      primaryContainerId && collapsedSet.has(primaryContainerId)
    );

    const collapsedGroups = new Map<string, { minCol: number; firstIndex: number }>();
    const rawItems: Array<{ id: string; isCollapsedCard: boolean; origColIdx: number; order: number }> = [];

    for (const leafId of lane.nodeIds) {
      const origColIdx = taskLanes.leafToColumnIndex.get(leafId);
      if (origColIdx === undefined) continue;

      // Find outermost collapsed ancestor exclusively owned by this lane
      const ancestors = derived.ancestorsMap.get(leafId) ?? [];
      let foldedOwner: string | undefined;
      for (let i = ancestors.length - 1; i >= 0; i--) {
        const anc = ancestors[i]!;
        if (ownedSet.has(anc) && collapsedSet.has(anc)) {
          foldedOwner = anc;
          break;
        }
      }

      if (foldedOwner) {
        leafToRenderedId.set(leafId, foldedOwner);
        const existing = collapsedGroups.get(foldedOwner);
        if (!existing) {
          collapsedGroups.set(foldedOwner, {
            minCol: origColIdx,
            firstIndex: derived.nodeIndex.get(leafId) ?? 0
          });
        } else if (origColIdx < existing.minCol) {
          existing.minCol = origColIdx;
        }
      } else {
        leafToRenderedId.set(leafId, leafId);
        rawItems.push({
          id: leafId,
          isCollapsedCard: false,
          origColIdx,
          order: derived.nodeIndex.get(leafId) ?? 0
        });
      }
    }

    for (const [cid, info] of collapsedGroups.entries()) {
      rawItems.push({
        id: cid,
        isCollapsedCard: true,
        origColIdx: info.minCol,
        order: info.firstIndex
      });
    }

    rawItems.sort((a, b) => {
      if (a.origColIdx !== b.origColIdx) return a.origColIdx - b.origColIdx;
      return a.order - b.order;
    });

    const items: LaneCellItem[] = [];
    for (const item of rawItems) {
      const rn = buildSwimlaneRenderNode(
        derived,
        item.id,
        item.isCollapsedCard,
        focusSet,
        activeSet,
        nextSet,
        pathSet,
        view
      );
      if (!rn) continue;
      const estimatedH = estimateSwimlaneCardHeight(rn, view);
      const measuredH = measuredContentHeights?.get(item.id) ?? 0;
      const height = Math.max(estimatedH, measuredH);
      items.push({ id: item.id, rn, height, origColIdx: item.origColIdx });
      occupiedOrigCols.add(item.origColIdx);
    }

    laneResolvedItems.push({
      lane,
      items,
      ...(primaryContainerId ? { primaryContainerId } : {}),
      isModuleCollapsed
    });
  }

  // 2. Compact visible stage columns so collapsing a module doesn't leave dead blank gaps
  const visibleOrigStages = taskLanes.stages.filter((s) =>
    occupiedOrigCols.has(s.columnIndex)
  );
  const origColToDisplayCol = new Map<number, number>();
  visibleOrigStages.forEach((s, idx) => {
    origColToDisplayCol.set(s.columnIndex, idx);
  });

  const numCols = visibleOrigStages.length;
  const colPositions: Array<{ x: number; width: number }> = [];
  const gridStartX = BOARD_PADDING + LANE_HEADER_WIDTH + FIRST_COL_OFFSET_X;
  for (let c = 0; c < numCols; c++) {
    colPositions.push({
      x: gridStartX + c * (cardWidth + COLUMN_GAP),
      width: cardWidth
    });
  }

  const totalRowWidth =
    numCols > 0
      ? LANE_HEADER_WIDTH +
        FIRST_COL_OFFSET_X +
        numCols * cardWidth +
        Math.max(0, numCols - 1) * COLUMN_GAP +
        RIGHT_PAD
      : LANE_HEADER_WIDTH + 320;

  // 3. Position rows and cards
  const positionedNodes: PositionedNode[] = [];
  const nodeBoxMap = new Map<
    string,
    {
      x: number;
      y: number;
      width: number;
      height: number;
      laneIndex: number;
      colIndex: number;
      rowY: number;
      rowHeight: number;
    }
  >();

  const rows: SwimlaneRowBand[] = [];
  const laneOccupiedCols = new Map<number, Set<number>>();
  let cursorY = BOARD_PADDING + STAGE_HEADER_HEIGHT + ROW_GAP;

  for (const entry of laneResolvedItems) {
    const { lane, items, primaryContainerId, isModuleCollapsed } = entry;
    const byCol = new Map<number, LaneCellItem[]>();
    const occupied = new Set<number>();

    for (const item of items) {
      const displayCol = origColToDisplayCol.get(item.origColIdx);
      if (displayCol === undefined) continue;
      const list = byCol.get(displayCol);
      if (list) list.push(item);
      else byCol.set(displayCol, [item]);
      occupied.add(displayCol);
    }
    laneOccupiedCols.set(lane.laneIndex, occupied);

    let maxStackHeight = 88;
    for (const cellItems of byCol.values()) {
      const stackH =
        cellItems.reduce((acc, item) => acc + item.height, 0) +
        Math.max(0, cellItems.length - 1) * CELL_CARD_GAP_Y;
      if (stackH > maxStackHeight) maxStackHeight = stackH;
    }

    const rowHeight = maxStackHeight + ROW_PAD_Y * 2;
    const rowY = cursorY;

    rows.push({
      id: `__swimlane_row__${lane.laneIndex}`,
      lane,
      x: BOARD_PADDING,
      y: rowY,
      width: totalRowWidth,
      height: rowHeight,
      headerWidth: LANE_HEADER_WIDTH,
      ...(primaryContainerId ? { collapsibleContainerId: primaryContainerId } : {}),
      isModuleCollapsed
    });

    for (const [colIdx, cellItems] of byCol.entries()) {
      const col = colPositions[colIdx];
      if (!col) continue;
      const stackH =
        cellItems.reduce((acc, item) => acc + item.height, 0) +
        Math.max(0, cellItems.length - 1) * CELL_CARD_GAP_Y;
      let cellY = rowY + Math.round((rowHeight - stackH) / 2);

      for (const item of cellItems) {
        positionedNodes.push({
          id: item.rn.id,
          kind: "leaf",
          x: col.x,
          y: cellY,
          width: col.width,
          height: item.height,
          depth: 0,
          zIndex: 200,
          renderNode: item.rn
        });
        nodeBoxMap.set(item.rn.id, {
          x: col.x,
          y: cellY,
          width: col.width,
          height: item.height,
          laneIndex: lane.laneIndex,
          colIndex: colIdx,
          rowY,
          rowHeight
        });
        cellY += item.height + CELL_CARD_GAP_Y;
      }
    }

    cursorY += rowHeight + ROW_GAP;
  }

  const totalHeight = Math.max(240, cursorY + BOARD_PADDING - ROW_GAP);
  const stageTotalHeight = Math.max(
    STAGE_HEADER_HEIGHT,
    totalHeight - BOARD_PADDING * 2
  );

  const stages: SwimlaneStageBand[] = visibleOrigStages.map((stage, displayIdx) => {
    const col = colPositions[displayIdx]!;
    return {
      id: `__swimlane_stage__${stage.columnIndex}`,
      stage,
      x: col.x,
      y: BOARD_PADDING,
      width: col.width,
      headerHeight: STAGE_HEADER_HEIGHT,
      totalHeight: stageTotalHeight
    };
  });

  // 4. Lift & deduplicate leaf edges onto rendered items (leaves or collapsed containers)
  interface LiftedSwimlaneEdge {
    id: string;
    source: string;
    target: string;
    kind: EdgeKind;
    lifted: boolean;
    count: number;
    origins: RenderEdgeOrigin[];
  }

  const liftedEdgeMap = new Map<string, LiftedSwimlaneEdge>();
  for (const le of taskLanes.leafEdges) {
    const srcId = leafToRenderedId.get(le.source);
    const tgtId = leafToRenderedId.get(le.target);
    if (!srcId || !tgtId || srcId === tgtId) continue;
    const key = `${srcId}->${tgtId}::${le.kind}`;
    const existing = liftedEdgeMap.get(key);
    const isLifted = srcId !== le.source || tgtId !== le.target;
    if (!existing) {
      liftedEdgeMap.set(key, {
        id: `sl::${key}`,
        source: srcId,
        target: tgtId,
        kind: le.kind,
        lifted: isLifted,
        count: 1,
        origins: [{ source: le.source, target: le.target, kind: le.kind }]
      });
    } else {
      existing.count += 1;
      existing.lifted = existing.lifted || isLifted;
      existing.origins.push({ source: le.source, target: le.target, kind: le.kind });
    }
  }

  // 5. Route edges cleanly along inter-column orthogonal gutters
  const gutterUsage = new Map<string, number>();
  const allocateGutterOffset = (gutterKey: string, maxSpan = 26): number => {
    const idx = gutterUsage.get(gutterKey) ?? 0;
    gutterUsage.set(gutterKey, idx + 1);
    if (idx === 0) return 0;
    const step = 8;
    const mag = Math.min(maxSpan, Math.ceil(idx / 2) * step);
    return idx % 2 === 1 ? -mag : mag;
  };

  const positionedEdges: PositionedEdge[] = [];

  for (const le of liftedEdgeMap.values()) {
    const src = nodeBoxMap.get(le.source);
    const tgt = nodeBoxMap.get(le.target);
    if (!src || !tgt) continue;

    const srcRight = src.x + src.width;
    const srcMidY = src.y + src.height / 2;
    const tgtLeft = tgt.x;
    const tgtMidY = tgt.y + tgt.height / 2;
    const isIntraLane = src.laneIndex === tgt.laneIndex;

    let points: ElkPoint[];

    if (tgt.colIndex > src.colIndex) {
      if (isIntraLane) {
        const occupied = laneOccupiedCols.get(src.laneIndex);
        let hasIntermediateCard = false;
        for (let c = src.colIndex + 1; c < tgt.colIndex; c++) {
          if (occupied?.has(c)) {
            hasIntermediateCard = true;
            break;
          }
        }

        if (!hasIntermediateCard) {
          if (Math.abs(srcMidY - tgtMidY) <= 2) {
            points = [
              { x: srcRight, y: srcMidY },
              { x: tgtLeft, y: tgtMidY }
            ];
          } else {
            const offset = allocateGutterOffset(`intra:${src.laneIndex}:${tgt.colIndex}`, 18);
            const bendX = tgtLeft - COLUMN_GAP / 2 + offset;
            points = [
              { x: srcRight, y: srcMidY },
              { x: bendX, y: srcMidY },
              { x: bendX, y: tgtMidY },
              { x: tgtLeft, y: tgtMidY }
            ];
          }
        } else {
          const laneTrackY = src.rowY + 9;
          const exitX = srcRight + 18;
          const entryX = tgtLeft - 18;
          points = [
            { x: srcRight, y: srcMidY },
            { x: exitX, y: srcMidY },
            { x: exitX, y: laneTrackY },
            { x: entryX, y: laneTrackY },
            { x: entryX, y: tgtMidY },
            { x: tgtLeft, y: tgtMidY }
          ];
        }
      } else {
        const offset = allocateGutterOffset(`cross:col:${tgt.colIndex}`, 28);
        const gutterX = tgtLeft - COLUMN_GAP / 2 + offset;

        if (tgt.colIndex - src.colIndex === 1) {
          points = [
            { x: srcRight, y: srcMidY },
            { x: gutterX, y: srcMidY },
            { x: gutterX, y: tgtMidY },
            { x: tgtLeft, y: tgtMidY }
          ];
        } else {
          const exitOffset = allocateGutterOffset(`cross:src:${src.colIndex}`, 22);
          const exitX = srcRight + COLUMN_GAP / 2 + exitOffset;
          const bridgeY =
            tgt.rowY > src.rowY
              ? src.rowY + src.rowHeight + ROW_GAP / 2
              : src.rowY - ROW_GAP / 2;
          points = [
            { x: srcRight, y: srcMidY },
            { x: exitX, y: srcMidY },
            { x: exitX, y: bridgeY },
            { x: gutterX, y: bridgeY },
            { x: gutterX, y: tgtMidY },
            { x: tgtLeft, y: tgtMidY }
          ];
        }
      }
    } else if (tgt.colIndex === src.colIndex) {
      // Same-column cross-lane dependency (can occur when an upstream module is collapsed to its entry column)
      const offset = allocateGutterOffset(`samecol:${src.colIndex}`, 22);
      const loopX = srcRight + 20 + Math.abs(offset);
      const entryX = tgtLeft - 20 - Math.abs(offset);
      const bridgeY =
        tgt.rowY > src.rowY
          ? src.rowY + src.rowHeight + ROW_GAP / 2
          : src.rowY - ROW_GAP / 2;
      points = [
        { x: srcRight, y: srcMidY },
        { x: loopX, y: srcMidY },
        { x: loopX, y: bridgeY },
        { x: entryX, y: bridgeY },
        { x: entryX, y: tgtMidY },
        { x: tgtLeft, y: tgtMidY }
      ];
    } else {
      const exitX = srcRight + 22;
      const entryX = tgtLeft - 22;
      const loopY = Math.min(src.rowY, tgt.rowY) - ROW_GAP / 2;
      points = [
        { x: srcRight, y: srcMidY },
        { x: exitX, y: srcMidY },
        { x: exitX, y: loopY },
        { x: entryX, y: loopY },
        { x: entryX, y: tgtMidY },
        { x: tgtLeft, y: tgtMidY }
      ];
    }

    const renderEdge: RenderEdge = {
      id: le.id,
      source: le.source,
      target: le.target,
      kind: le.kind,
      lifted: le.lifted,
      bypassedCount: 0,
      count: le.count,
      isCrossHierarchy: !isIntraLane,
      isExternal: false,
      isCapsuleEdge: false,
      targetEffectiveStatus: derived.effectiveStatus.get(le.target),
      originalEdges: le.origins
    };

    positionedEdges.push({
      id: le.id,
      edge: renderEdge,
      points
    });
  }

  const durationMs =
    Math.round(((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0) * 10) /
    10;
  const collapsedKey = getSwimlaneCollapsedKey(collapsed);

  return {
    renderHash: `swimlane::${renderHash}::${collapsedKey}`,
    nodes: positionedNodes,
    edges: positionedEdges,
    rows,
    stages,
    collapsibleContainerIds,
    width: totalRowWidth + BOARD_PADDING * 2,
    height: totalHeight,
    durationMs
  };
}
