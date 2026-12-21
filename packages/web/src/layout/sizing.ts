import {
  normalizeMultilineText,
  type ExternalStub,
  type RenderCapsule,
  type RenderNode,
  type ViewMode
} from "@tchain/core";

export interface NodeSize {
  width: number;
  height: number;
}

export interface ContainerPadding {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

/**
 * Estimates the visual display width of a string in units of `fontSizePx`.
 * CJK / full-width characters count as ~1.02em; ASCII characters count as ~0.58em.
 */
export function estimateTextUnits(text: string): number {
  let units = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x2e80 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef) ||
      code >= 0x20000
    ) {
      units += 1.02;
    } else if (ch === " ") {
      units += 0.35;
    } else {
      units += 0.58;
    }
  }
  return units;
}

export function estimateWrappedLines(
  text: string,
  maxWidthPx: number,
  fontSizePx: number,
  maxLines?: number
): number {
  if (!text.trim()) return 0;
  const effectiveWidth = Math.max(40, maxWidthPx);
  const lines = text.split(/\r?\n/);
  let total = 0;
  for (const line of lines) {
    const px = estimateTextUnits(line) * fontSizePx;
    total += Math.max(1, Math.ceil(px / effectiveWidth));
  }
  return maxLines !== undefined ? Math.min(total, maxLines) : total;
}

const LONG_CONCLUSION_OVERFLOW_THRESHOLD = 5;
const DYNAMIC_WIDTH_STEP_PX: Record<"default" | "report", number> = {
  default: 16,
  report: 18
};
const DYNAMIC_WIDTH_MAX_PX: Record<"default" | "report", number> = {
  default: 560,
  report: 600
};

export function getCardWidth(
  view: ViewMode,
  isCollapsedContainer: boolean,
  conclusion?: string
): number {
  const isReport = view === "report";
  const baseWidth = isReport
    ? (isCollapsedContainer ? 344 : 316)
    : (isCollapsedContainer ? 360 : 320);

  if (!conclusion?.trim()) {
    return baseWidth;
  }

  const normalizedConclusion = normalizeMultilineText(conclusion);
  const conclusionChromeX = (isReport ? 34 : 28) + 16;
  const baseTextWidth = Math.max(40, baseWidth - conclusionChromeX);
  const bodyFont = isReport ? 13.5 : 12;

  let overflowLines = 0;
  let maxLinePx = 0;
  for (const line of normalizedConclusion.split(/\r?\n/)) {
    const linePx = estimateTextUnits(line) * bodyFont;
    if (linePx > maxLinePx) maxLinePx = linePx;
    const wrapped = Math.max(1, Math.ceil(linePx / baseTextWidth));
    overflowLines += wrapped - 1;
  }

  const excessOverflow = overflowLines - LONG_CONCLUSION_OVERFLOW_THRESHOLD;
  if (excessOverflow <= 0) {
    return baseWidth;
  }

  const profile = isReport ? "report" : "default";
  const targetWidth = baseWidth + excessOverflow * DYNAMIC_WIDTH_STEP_PX[profile];
  const contentCapWidth = Math.ceil(maxLinePx + conclusionChromeX);

  return Math.min(
    DYNAMIC_WIDTH_MAX_PX[profile],
    Math.max(baseWidth, Math.min(contentCapWidth, targetWidth))
  );
}

export function hasSpineBadgeRow(rn: RenderNode, view: ViewMode): boolean {
  if (view !== "spine" || !rn.spineMeta) return false;
  return (
    rn.spineMeta.decisionIds.length > 0 ||
    rn.spineMeta.pendingRecordCount > 0 ||
    rn.spineMeta.retentionReason === "implemented_target" ||
    rn.spineMeta.retentionReason === "decision_carrier"
  );
}

export function getContainerPadding(rn: RenderNode, view: ViewMode): ContainerPadding {
  const isReport = view === "report";
  const hasMetrics = (rn.node.metrics?.length ?? 0) > 0;
  const hasConclusion = Boolean(rn.node.conclusion);
  // Extra top padding to hold container header bar cleanly without overlapping child nodes
  let top = isReport ? 72 : 58;
  if (hasMetrics) top += isReport ? 28 : 24;
  if (isReport && hasConclusion) top += 34;
  // A linked container reserves room for the compact portal in its heading.
  if (rn.node.linkedGraph) top += isReport ? 18 : 14;
  if (
    hasSpineBadgeRow(rn, view) ||
    (view === "spine" && (rn.spineMeta?.hiddenExecutionCount ?? 0) > 0)
  ) {
    top += 22;
  }

  return {
    top,
    left: isReport ? 28 : 22,
    bottom: isReport ? 28 : 22,
    right: isReport ? 28 : 22
  };
}

/**
 * Deterministically estimates card dimensions for leaf nodes and collapsed containers.
 * Short conclusions keep the fixed base width; long wrapping conclusions widen
 * dynamically up to a view-specific cap to keep card proportions readable.
 */
export function estimateNodeSize(rn: RenderNode, view: ViewMode): NodeSize {
  const isReport = view === "report";
  const width = getCardWidth(view, rn.isCollapsed, rn.node.conclusion);
  const innerWidth = width - (isReport ? 34 : 28);

  const titleFont = isReport ? 16 : 13.5;
  const titleLineHeight = isReport ? 22 : 19;
  const bodyFont = isReport ? 13.5 : 12;
  const bodyLineHeight = isReport ? 19 : 17;

  // Base chrome: top/bottom padding + header badge row
  let height = isReport ? 58 : 48;
  if (hasSpineBadgeRow(rn, view)) {
    height += 24;
  }

  // Title lines
  const titleLines = estimateWrappedLines(rn.node.title, innerWidth, titleFont);
  height += titleLines * titleLineHeight;

  // Conclusion or compact description preview
  if (rn.node.conclusion) {
    const cLines = estimateWrappedLines(
      normalizeMultilineText(rn.node.conclusion),
      innerWidth - 16,
      bodyFont
    );
    // Match the conclusion's vertical padding (5px / 7px per side) and the card gap.
    height += (isReport ? 14 : 10) + cLines * bodyLineHeight + 6;
  } else if (!isReport && rn.node.description && rn.isCollapsed) {
    const dLines = estimateWrappedLines(
      normalizeMultilineText(rn.node.description),
      innerWidth,
      bodyFont,
      2
    );
    height += 8 + dLines * bodyLineHeight;
  }

  // Metrics pills
  const metrics = rn.node.metrics ?? [];
  if (metrics.length > 0) {
    const rows = Math.ceil(metrics.length / 2);
    // Include the card gap, row margin, and spacing between wrapped rows.
    height += 6 + 2 + rows * (isReport ? 24 : 21) + (rows - 1) * 5;
  }

  // Collapsed container footer (child count summary) or spine hidden-execution summary footer
  const portalHeight = rn.node.linkedGraph ? (isReport ? 44 : 38) : 0;
  if (rn.isCollapsed) {
    height += isReport ? 30 : 26;
  } else if (view === "spine" && rn.isContainer && (rn.spineMeta?.hiddenExecutionCount ?? 0) > 0) {
    height += 26;
  }

  // Status note preview for blocked/parked/discarded leaves when no conclusion
  if (
    !rn.node.conclusion &&
    rn.node.statusNote &&
    (rn.effectiveStatus === "blocked" ||
      rn.effectiveStatus === "parked" ||
      rn.effectiveStatus === "discarded")
  ) {
    const noteLines = estimateWrappedLines(
      normalizeMultilineText(rn.node.statusNote),
      innerWidth,
      11.5,
      2
    );
    height += 8 + noteLines * 16;
  }

  return {
    width,
    height: Math.max(isReport ? 96 : 78, Math.ceil(height)) + portalHeight
  };
}

export function estimateStubSize(stub: ExternalStub, view: ViewMode): NodeSize {
  const isReport = view === "report";
  const width = isReport ? 236 : 210;
  const lines = estimateWrappedLines(stub.title, width - 28, isReport ? 13 : 12, 2);
  return {
    width,
    height: Math.max(54, 34 + lines * 17)
  };
}

export function estimateCapsuleSize(capsule: RenderCapsule, view: ViewMode): NodeSize {
  const isReport = view === "report";
  return {
    width: isReport ? 210 : 186,
    height: isReport ? 44 : 38
  };
}
