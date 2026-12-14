import type { Metric, MetricTone } from "@tchain/core";

export interface MetricDraft {
  key: string;
  label: string;
  value: string;
  tone: MetricTone;
}

export interface MetricRowError {
  label?: boolean;
  value?: boolean;
}

export interface MetricValidationResult {
  valid: boolean;
  metrics: Metric[];
  errors: Record<string, MetricRowError>;
  firstErrorMessage?: string;
  firstErrorKey?: string;
  firstErrorField?: "label" | "value";
}

export type MetricsPatchResult =
  | {
      valid: true;
      changed: boolean;
      set?: Metric[];
      unset?: boolean;
    }
  | {
      valid: false;
      validation: MetricValidationResult;
    };

export const METRIC_TONE_OPTIONS: Array<{
  value: MetricTone;
  label: string;
}> = [
  { value: "neutral", label: "中性" },
  { value: "positive", label: "正向" },
  { value: "warning", label: "警示" }
];

const METRIC_TONE_LABEL: Record<MetricTone, string> = Object.fromEntries(
  METRIC_TONE_OPTIONS.map((opt) => [opt.value, opt.label])
) as Record<MetricTone, string>;

export function metricsToDrafts(
  metrics: Metric[] | undefined,
  nextKey: () => string
): MetricDraft[] {
  return (metrics ?? []).map((m) => ({
    key: nextKey(),
    label: m.label,
    value: m.value,
    tone: m.tone ?? "neutral"
  }));
}

export function createEmptyMetricDraft(nextKey: () => string): MetricDraft {
  return {
    key: nextKey(),
    label: "",
    value: "",
    tone: "neutral"
  };
}

export function moveMetricDraft(
  drafts: MetricDraft[],
  index: number,
  delta: -1 | 1
): MetricDraft[] {
  const target = index + delta;
  if (index < 0 || index >= drafts.length || target < 0 || target >= drafts.length) {
    return drafts;
  }
  const next = [...drafts];
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item!);
  return next;
}

export function hasMetricsChanged(
  drafts: MetricDraft[],
  original: Metric[] | undefined
): boolean {
  const orig = original ?? [];
  if (drafts.length !== orig.length) return true;
  for (let i = 0; i < drafts.length; i++) {
    const d = drafts[i]!;
    const o = orig[i]!;
    if (
      d.label.trim() !== o.label ||
      d.value.trim() !== o.value ||
      d.tone !== (o.tone ?? "neutral")
    ) {
      return true;
    }
  }
  return false;
}

export function validateMetricDrafts(drafts: MetricDraft[]): MetricValidationResult {
  const errors: Record<string, MetricRowError> = {};
  const metrics: Metric[] = [];
  let firstErrorMessage: string | undefined;
  let firstErrorKey: string | undefined;
  let firstErrorField: "label" | "value" | undefined;

  for (let i = 0; i < drafts.length; i++) {
    const d = drafts[i]!;
    const label = d.label.trim();
    const value = d.value.trim();

    if (!label || !value) {
      errors[d.key] = {
        ...(!label ? { label: true } : {}),
        ...(!value ? { value: true } : {})
      };
      if (!firstErrorMessage) {
        firstErrorKey = d.key;
        if (!label && !value) {
          firstErrorMessage = `第 ${i + 1} 项量化指标为空，请填写指标名和指标值，或删除该行`;
          firstErrorField = "label";
        } else if (!label) {
          firstErrorMessage = `第 ${i + 1} 项量化指标缺少指标名`;
          firstErrorField = "label";
        } else {
          firstErrorMessage = `第 ${i + 1} 项量化指标缺少指标值`;
          firstErrorField = "value";
        }
      }
      continue;
    }

    metrics.push({
      label,
      value,
      tone: d.tone
    });
  }

  if (firstErrorMessage) {
    return {
      valid: false,
      metrics: [],
      errors,
      firstErrorMessage,
      firstErrorKey,
      firstErrorField
    };
  }

  return {
    valid: true,
    metrics,
    errors: {}
  };
}

export function formatMetricText(
  metric: Pick<Metric, "label" | "value" | "tone">
): string {
  const label = metric.label.trim();
  const value = metric.value.trim();
  const body = label && value ? `${label}: ${value}` : label || value;
  if (!body) return "";
  const toneLabel = METRIC_TONE_LABEL[metric.tone ?? "neutral"];
  return `${toneLabel}|${body}`;
}

export function formatMetricsList(
  metrics: ReadonlyArray<Pick<Metric, "label" | "value" | "tone">>
): { text: string; count: number } {
  const lines = metrics.map(formatMetricText).filter((line) => line.length > 0);
  return {
    text: lines.join("\n"),
    count: lines.length
  };
}

export function buildMetricsPatch(
  drafts: MetricDraft[],
  original: Metric[] | undefined
): MetricsPatchResult {
  if (!hasMetricsChanged(drafts, original)) {
    return { valid: true, changed: false };
  }

  const validation = validateMetricDrafts(drafts);
  if (!validation.valid) {
    return { valid: false, validation };
  }

  if (validation.metrics.length === 0) {
    return { valid: true, changed: true, unset: true };
  }

  return { valid: true, changed: true, set: validation.metrics };
}
