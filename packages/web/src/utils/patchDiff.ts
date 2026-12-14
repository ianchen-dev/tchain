import {
  normalizeMultilineText,
  type Attachment,
  type LinkedGraph,
  type Metric
} from "@tchain/core";

export interface DiffTokenSegment {
  kind: "equal" | "remove" | "add";
  text: string;
}

export interface TextDiffStats {
  beforeChars: number;
  afterChars: number;
  addedChars: number;
  removedChars: number;
  hasChanges: boolean;
}

export interface UnifiedDiffLine {
  kind: "equal" | "remove" | "add";
  beforeLineNo?: number;
  afterLineNo?: number;
  text: string;
  segments?: DiffTokenSegment[];
}

export interface SplitDiffRow {
  kind: "equal" | "modify" | "remove" | "add";
  beforeLineNo?: number;
  afterLineNo?: number;
  beforeText?: string;
  afterText?: string;
  beforeSegments?: DiffTokenSegment[];
  afterSegments?: DiffTokenSegment[];
  mergedSegments?: DiffTokenSegment[];
}

export interface TextDiffResult {
  beforeText: string;
  afterText: string;
  stats: TextDiffStats;
  unifiedLines: UnifiedDiffLine[];
  splitRows: SplitDiffRow[];
}

export interface CompactTextSnippet {
  segments: DiffTokenSegment[];
  truncated: boolean;
  stats: TextDiffStats;
}

export interface MetricDiffEntry {
  kind: "equal" | "modified" | "added" | "removed";
  label: string;
  before?: Metric;
  after?: Metric;
}

export interface AttachmentDiffEntry {
  kind: "equal" | "modified" | "added" | "removed";
  key: string;
  displayName: string;
  before?: Attachment;
  after?: Attachment;
}

const MAX_LCS_CELLS = 250_000;

/**
 * Splits a single line into readable inline tokens:
 * - ASCII identifiers/numbers stay grouped (`Q_FILTER_2`, `2026`, `Stage`)
 * - horizontal whitespace stays grouped
 * - CJK characters and punctuation are individual tokens for crisp Chinese diffs
 */
export function tokenizeInline(text: string): string[] {
  if (!text) return [];
  return text.match(/[A-Za-z0-9_]+|[ \t]+|./gu) ?? Array.from(text);
}

function mergeSegments(segments: DiffTokenSegment[]): DiffTokenSegment[] {
  const out: DiffTokenSegment[] = [];
  for (const seg of segments) {
    if (!seg.text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.kind === seg.kind) {
      prev.text += seg.text;
    } else {
      out.push({ kind: seg.kind, text: seg.text });
    }
  }
  return out;
}

function lcsDiffItems(a: string[], b: string[]): Array<{ kind: "equal" | "remove" | "add"; value: string }> {
  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const head = a.slice(0, prefix).map((value) => ({ kind: "equal" as const, value }));
  const tail = a.slice(a.length - suffix).map((value) => ({ kind: "equal" as const, value }));

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);

  if (midA.length === 0 && midB.length === 0) {
    return [...head, ...tail];
  }
  if (midA.length === 0) {
    return [...head, ...midB.map((value) => ({ kind: "add" as const, value })), ...tail];
  }
  if (midB.length === 0) {
    return [...head, ...midA.map((value) => ({ kind: "remove" as const, value })), ...tail];
  }

  // Guard against quadratic blow-up on huge completely-rewritten blocks
  if (midA.length * midB.length > MAX_LCS_CELLS) {
    return [
      ...head,
      ...midA.map((value) => ({ kind: "remove" as const, value })),
      ...midB.map((value) => ({ kind: "add" as const, value })),
      ...tail
    ];
  }

  const m = midA.length;
  const n = midB.length;
  const cols = n + 1;
  const dp = new Int32Array((m + 1) * cols);

  for (let i = m - 1; i >= 0; i--) {
    const rowOffset = i * cols;
    const nextRowOffset = (i + 1) * cols;
    const ai = midA[i]!;
    for (let j = n - 1; j >= 0; j--) {
      if (ai === midB[j]) {
        dp[rowOffset + j] = dp[nextRowOffset + j + 1]! + 1;
      } else {
        const down = dp[nextRowOffset + j]!;
        const right = dp[rowOffset + j + 1]!;
        dp[rowOffset + j] = down >= right ? down : right;
      }
    }
  }

  const middle: Array<{ kind: "equal" | "remove" | "add"; value: string }> = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (midA[i] === midB[j]) {
      middle.push({ kind: "equal", value: midA[i]! });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * cols + j]! >= dp[i * cols + (j + 1)]!) {
      middle.push({ kind: "remove", value: midA[i]! });
      i += 1;
    } else {
      middle.push({ kind: "add", value: midB[j]! });
      j += 1;
    }
  }
  while (i < m) {
    middle.push({ kind: "remove", value: midA[i]! });
    i += 1;
  }
  while (j < n) {
    middle.push({ kind: "add", value: midB[j]! });
    j += 1;
  }

  return [...head, ...middle, ...tail];
}

export function computeInlineDiff(before: string, after: string): DiffTokenSegment[] {
  if (before === after) {
    return before ? [{ kind: "equal", text: before }] : [];
  }
  const diff = lcsDiffItems(tokenizeInline(before), tokenizeInline(after));
  return mergeSegments(diff.map((d) => ({ kind: d.kind, text: d.value })));
}

export function normalizeDiffText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") {
    return normalizeMultilineText(value).replace(/\r\n?/g, "\n");
  }
  return String(value);
}

/**
 * Computes full line-level + inline-token diff for both unified and side-by-side rendering.
 */
export function computeTextDiff(beforeRaw: unknown, afterRaw: unknown): TextDiffResult {
  const beforeText = normalizeDiffText(beforeRaw);
  const afterText = normalizeDiffText(afterRaw);

  const beforeLines = beforeText === "" ? [] : beforeText.split("\n");
  const afterLines = afterText === "" ? [] : afterText.split("\n");

  const lineOps = lcsDiffItems(beforeLines, afterLines);

  const unifiedLines: UnifiedDiffLine[] = [];
  const splitRows: SplitDiffRow[] = [];

  let beforeLineNo = 1;
  let afterLineNo = 1;
  let addedChars = 0;
  let removedChars = 0;

  let idx = 0;
  while (idx < lineOps.length) {
    const cur = lineOps[idx]!;
    if (cur.kind === "equal") {
      unifiedLines.push({
        kind: "equal",
        beforeLineNo,
        afterLineNo,
        text: cur.value
      });
      splitRows.push({
        kind: "equal",
        beforeLineNo,
        afterLineNo,
        beforeText: cur.value,
        afterText: cur.value
      });
      beforeLineNo += 1;
      afterLineNo += 1;
      idx += 1;
      continue;
    }

    // Collect contiguous remove/add hunk so paired lines get fine-grained inline highlighting
    const removedBlock: string[] = [];
    const addedBlock: string[] = [];
    while (idx < lineOps.length && lineOps[idx]!.kind !== "equal") {
      if (lineOps[idx]!.kind === "remove") {
        removedBlock.push(lineOps[idx]!.value);
      } else {
        addedBlock.push(lineOps[idx]!.value);
      }
      idx += 1;
    }

    const pairCount = Math.min(removedBlock.length, addedBlock.length);
    const pairedBeforeSegs: DiffTokenSegment[][] = [];
    const pairedAfterSegs: DiffTokenSegment[][] = [];
    const pairedMergedSegs: DiffTokenSegment[][] = [];

    for (let p = 0; p < pairCount; p++) {
      const bLine = removedBlock[p]!;
      const aLine = addedBlock[p]!;
      const segs = computeInlineDiff(bLine, aLine);
      const bSegs: DiffTokenSegment[] = [];
      const aSegs: DiffTokenSegment[] = [];
      for (const s of segs) {
        if (s.kind === "equal") {
          bSegs.push(s);
          aSegs.push(s);
        } else if (s.kind === "remove") {
          bSegs.push(s);
          removedChars += Array.from(s.text).length;
        } else {
          aSegs.push(s);
          addedChars += Array.from(s.text).length;
        }
      }
      pairedBeforeSegs.push(bSegs);
      pairedAfterSegs.push(aSegs);
      pairedMergedSegs.push(segs);
    }

    // Emit unified lines: removed lines first, then added lines
    const startBeforeNo = beforeLineNo;
    const startAfterNo = afterLineNo;

    for (let r = 0; r < removedBlock.length; r++) {
      const text = removedBlock[r]!;
      if (r >= pairCount) {
        removedChars += Array.from(text).length;
      }
      unifiedLines.push({
        kind: "remove",
        beforeLineNo: startBeforeNo + r,
        text,
        ...(r < pairCount ? { segments: pairedBeforeSegs[r] } : {})
      });
    }
    for (let a = 0; a < addedBlock.length; a++) {
      const text = addedBlock[a]!;
      if (a >= pairCount) {
        addedChars += Array.from(text).length;
      }
      unifiedLines.push({
        kind: "add",
        afterLineNo: startAfterNo + a,
        text,
        ...(a < pairCount ? { segments: pairedAfterSegs[a] } : {})
      });
    }

    // Emit split side-by-side rows
    const maxCount = Math.max(removedBlock.length, addedBlock.length);
    for (let k = 0; k < maxCount; k++) {
      const hasBefore = k < removedBlock.length;
      const hasAfter = k < addedBlock.length;
      if (hasBefore && hasAfter) {
        splitRows.push({
          kind: "modify",
          beforeLineNo: startBeforeNo + k,
          afterLineNo: startAfterNo + k,
          beforeText: removedBlock[k],
          afterText: addedBlock[k],
          beforeSegments: pairedBeforeSegs[k],
          afterSegments: pairedAfterSegs[k],
          mergedSegments: pairedMergedSegs[k]
        });
      } else if (hasBefore) {
        splitRows.push({
          kind: "remove",
          beforeLineNo: startBeforeNo + k,
          beforeText: removedBlock[k]
        });
      } else if (hasAfter) {
        splitRows.push({
          kind: "add",
          afterLineNo: startAfterNo + k,
          afterText: addedBlock[k]
        });
      }
    }

    beforeLineNo += removedBlock.length;
    afterLineNo += addedBlock.length;
  }

  return {
    beforeText,
    afterText,
    stats: {
      beforeChars: Array.from(beforeText).length,
      afterChars: Array.from(afterText).length,
      addedChars,
      removedChars,
      hasChanges: beforeText !== afterText
    },
    unifiedLines,
    splitRows
  };
}

function collapseToSingleLine(text: string): string {
  return text.replace(/\n+/g, " ↵ ").replace(/[ \t]+/g, " ").trim();
}

function sliceHeadChars(text: string, maxChars: number): { text: string; cut: boolean } {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return { text, cut: false };
  return { text: `${chars.slice(0, maxChars).join("")}…`, cut: true };
}

function sliceTailChars(text: string, maxChars: number): { text: string; cut: boolean } {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return { text, cut: false };
  return { text: `…${chars.slice(chars.length - maxChars).join("")}`, cut: true };
}

function flattenSplitRowsToInline(splitRows: SplitDiffRow[]): DiffTokenSegment[] {
  const flat: DiffTokenSegment[] = [];
  for (let i = 0; i < splitRows.length; i++) {
    const row = splitRows[i]!;
    if (i > 0) {
      flat.push({ kind: "equal", text: " ↵ " });
    }
    if (row.kind === "equal") {
      if (row.afterText) flat.push({ kind: "equal", text: row.afterText });
    } else if (row.kind === "modify") {
      const segs = row.mergedSegments ?? computeInlineDiff(row.beforeText ?? "", row.afterText ?? "");
      for (const s of segs) flat.push(s);
    } else if (row.kind === "remove") {
      if (row.beforeText) flat.push({ kind: "remove", text: row.beforeText });
    } else if (row.kind === "add") {
      if (row.afterText) flat.push({ kind: "add", text: row.afterText });
    }
  }
  return mergeSegments(flat);
}

/**
 * Builds a compact inline diff snippet centered around the FIRST actual change,
 * derived from line-aligned `computeTextDiff` so long multiline texts never fall back
 * prematurely and always match the exact character diff stats in the detail pane.
 */
export function buildCompactTextDiffSnippet(
  beforeRaw: unknown,
  afterRaw: unknown,
  options?: { leadContext?: number; maxChangedChars?: number; trailContext?: number }
): CompactTextSnippet {
  const leadContext = options?.leadContext ?? 18;
  const maxChangedChars = options?.maxChangedChars ?? 120;
  const trailContext = options?.trailContext ?? 16;

  const diff = computeTextDiff(beforeRaw, afterRaw);
  const { stats } = diff;

  if (!stats.hasChanges) {
    const afterSingle = collapseToSingleLine(diff.afterText);
    const head = sliceHeadChars(afterSingle, maxChangedChars);
    return {
      segments: head.text ? [{ kind: "equal", text: head.text }] : [],
      truncated: head.cut,
      stats
    };
  }

  const inline = flattenSplitRowsToInline(diff.splitRows);
  const firstChangeIdx = inline.findIndex((s) => s.kind !== "equal");
  if (firstChangeIdx < 0) {
    const afterSingle = collapseToSingleLine(diff.afterText);
    const head = sliceHeadChars(afterSingle, maxChangedChars);
    return {
      segments: head.text ? [{ kind: "equal", text: head.text }] : [],
      truncated: head.cut,
      stats
    };
  }

  const out: DiffTokenSegment[] = [];
  let truncated = false;

  // Leading equal context before the first diff
  if (firstChangeIdx > 0) {
    const leadSeg = inline[firstChangeIdx - 1]!;
    const tail = sliceTailChars(leadSeg.text, leadContext);
    if (tail.cut || firstChangeIdx > 1) truncated = true;
    out.push({ kind: "equal", text: tail.text });
  }

  // Emit changed segments & small intervening equal bridges up to budget
  let budget = maxChangedChars;
  let lastEmittedIdx = firstChangeIdx - 1;
  for (let i = firstChangeIdx; i < inline.length; i++) {
    const seg = inline[i]!;
    const isLast = i === inline.length - 1;

    if (isLast && seg.kind === "equal") {
      const head = sliceHeadChars(seg.text, trailContext);
      if (head.cut) truncated = true;
      out.push({ kind: "equal", text: head.text });
      lastEmittedIdx = i;
      break;
    }

    const segLen = Array.from(seg.text).length;
    if (segLen <= budget) {
      out.push(seg);
      budget -= segLen;
      lastEmittedIdx = i;
    } else {
      if (budget > 0) {
        const head = sliceHeadChars(seg.text, budget);
        out.push({ kind: seg.kind, text: head.text });
        budget = 0;
      }
      truncated = true;
      break;
    }
  }

  if (lastEmittedIdx < inline.length - 1) {
    truncated = true;
  }

  return {
    segments: mergeSegments(out),
    truncated,
    stats
  };
}

function asMetricsArray(val: unknown): Metric[] {
  if (!Array.isArray(val)) return [];
  return val.filter(
    (item): item is Metric =>
      Boolean(item) &&
      typeof item === "object" &&
      typeof (item as Metric).label === "string" &&
      typeof (item as Metric).value === "string"
  );
}

export function diffMetrics(beforeRaw: unknown, afterRaw: unknown): MetricDiffEntry[] {
  const beforeList = asMetricsArray(beforeRaw);
  const afterList = asMetricsArray(afterRaw);

  const beforeByKey = new Map<string, Metric>();
  const beforeCounts = new Map<string, number>();
  const beforeOrder: string[] = [];

  for (const m of beforeList) {
    const n = (beforeCounts.get(m.label) ?? 0) + 1;
    beforeCounts.set(m.label, n);
    const key = `${m.label}#${n}`;
    beforeByKey.set(key, m);
    beforeOrder.push(key);
  }

  const matchedBefore = new Set<string>();
  const afterCounts = new Map<string, number>();
  const entries: MetricDiffEntry[] = [];

  for (const m of afterList) {
    const n = (afterCounts.get(m.label) ?? 0) + 1;
    afterCounts.set(m.label, n);
    const key = `${m.label}#${n}`;
    const prev = beforeByKey.get(key);
    if (!prev) {
      entries.push({ kind: "added", label: m.label, after: m });
    } else {
      matchedBefore.add(key);
      const same = prev.value === m.value && (prev.tone ?? "neutral") === (m.tone ?? "neutral");
      entries.push({
        kind: same ? "equal" : "modified",
        label: m.label,
        before: prev,
        after: m
      });
    }
  }

  for (const key of beforeOrder) {
    if (!matchedBefore.has(key)) {
      const prev = beforeByKey.get(key)!;
      entries.push({ kind: "removed", label: prev.label, before: prev });
    }
  }

  return entries;
}

export function summarizeMetricsDiff(entries: MetricDiffEntry[]): {
  added: number;
  modified: number;
  removed: number;
  unchanged: number;
  highlights: string[];
} {
  let added = 0;
  let modified = 0;
  let removed = 0;
  let unchanged = 0;
  const highlights: string[] = [];

  for (const e of entries) {
    if (e.kind === "added") {
      added += 1;
      if (highlights.length < 2 && e.after) {
        highlights.push(`+ ${e.label}: ${e.after.value}`);
      }
    } else if (e.kind === "modified") {
      modified += 1;
      if (highlights.length < 2 && e.before && e.after) {
        highlights.push(`~ ${e.label}: ${e.before.value} → ${e.after.value}`);
      }
    } else if (e.kind === "removed") {
      removed += 1;
      if (highlights.length < 2 && e.before) {
        highlights.push(`- ${e.label}: ${e.before.value}`);
      }
    } else {
      unchanged += 1;
    }
  }

  return { added, modified, removed, unchanged, highlights };
}

function asAttachmentsArray(val: unknown): Attachment[] {
  if (!Array.isArray(val)) return [];
  return val.filter((item): item is Attachment => Boolean(item) && typeof item === "object");
}

function attachmentBaseKey(att: Attachment): string {
  if (att.path) return `path:${att.path}`;
  if (att.url) return `url:${att.url}`;
  return `title:${att.title ?? ""}`;
}

export function attachmentDisplayName(att: Attachment): string {
  if (att.title?.trim()) return att.title.trim();
  if (att.path) return att.path.split("/").pop() || att.path;
  if (att.url) return att.url;
  return "未命名文档";
}

export function diffAttachments(beforeRaw: unknown, afterRaw: unknown): AttachmentDiffEntry[] {
  const beforeList = asAttachmentsArray(beforeRaw);
  const afterList = asAttachmentsArray(afterRaw);

  const beforeByKey = new Map<string, Attachment>();
  const beforeCounts = new Map<string, number>();
  const beforeOrder: string[] = [];

  for (const att of beforeList) {
    const base = attachmentBaseKey(att);
    const n = (beforeCounts.get(base) ?? 0) + 1;
    beforeCounts.set(base, n);
    const key = `${base}#${n}`;
    beforeByKey.set(key, att);
    beforeOrder.push(key);
  }

  const matched = new Set<string>();
  const afterCounts = new Map<string, number>();
  const entries: AttachmentDiffEntry[] = [];

  for (const att of afterList) {
    const base = attachmentBaseKey(att);
    const n = (afterCounts.get(base) ?? 0) + 1;
    afterCounts.set(base, n);
    const key = `${base}#${n}`;
    const prev = beforeByKey.get(key);
    if (!prev) {
      entries.push({
        kind: "added",
        key,
        displayName: attachmentDisplayName(att),
        after: att
      });
    } else {
      matched.add(key);
      const same =
        (prev.path ?? "") === (att.path ?? "") &&
        (prev.url ?? "") === (att.url ?? "") &&
        (prev.title ?? "") === (att.title ?? "") &&
        (prev.note ?? "") === (att.note ?? "");
      entries.push({
        kind: same ? "equal" : "modified",
        key,
        displayName: attachmentDisplayName(att),
        before: prev,
        after: att
      });
    }
  }

  for (const key of beforeOrder) {
    if (!matched.has(key)) {
      const prev = beforeByKey.get(key)!;
      entries.push({
        kind: "removed",
        key,
        displayName: attachmentDisplayName(prev),
        before: prev
      });
    }
  }

  return entries;
}

export function summarizeAttachmentsDiff(entries: AttachmentDiffEntry[]): {
  added: number;
  modified: number;
  removed: number;
  unchanged: number;
  highlights: string[];
} {
  let added = 0;
  let modified = 0;
  let removed = 0;
  let unchanged = 0;
  const highlights: string[] = [];

  for (const e of entries) {
    if (e.kind === "added") {
      added += 1;
      if (highlights.length < 2) highlights.push(`+ ${e.displayName}`);
    } else if (e.kind === "modified") {
      modified += 1;
      if (highlights.length < 2) highlights.push(`~ ${e.displayName}`);
    } else if (e.kind === "removed") {
      removed += 1;
      if (highlights.length < 2) highlights.push(`- ${e.displayName}`);
    } else {
      unchanged += 1;
    }
  }

  return { added, modified, removed, unchanged, highlights };
}

export function formatLinkedGraphValue(val: unknown): string {
  if (val === null || val === undefined) return "无关联图谱";
  if (typeof val === "object" && "graphId" in (val as Record<string, unknown>)) {
    const lg = val as LinkedGraph;
    const target = lg.nodeId ? `${lg.graphId}#${lg.nodeId}` : lg.graphId;
    return lg.label ? `${lg.label} (${target})` : target;
  }
  return JSON.stringify(val);
}

export function isLongTextField(field: string, before: unknown, after: unknown): boolean {
  if (field === "description" || field === "conclusion" || field === "statusNote") {
    return true;
  }
  const bStr = typeof before === "string" ? normalizeMultilineText(before) : "";
  const aStr = typeof after === "string" ? normalizeMultilineText(after) : "";
  return bStr.includes("\n") || aStr.includes("\n") || bStr.length > 36 || aStr.length > 36;
}
