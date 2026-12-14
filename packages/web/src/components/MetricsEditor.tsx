import { useEffect, useRef } from "react";
import type { MetricTone } from "@tchain/core";
import { ArrowDown, ArrowUp, Check, Copy, Plus, Trash2 } from "lucide-react";
import type { ClipboardToastKind } from "../utils/clipboard.js";
import {
  formatMetricsList,
  formatMetricText,
  METRIC_TONE_OPTIONS,
  type MetricDraft,
  type MetricRowError
} from "../utils/metrics.js";
import { useCopyFeedback } from "../utils/useAttachmentPathCopy.js";

export interface MetricFocusRequest {
  nonce: number;
  key: string;
  field: "label" | "value";
}

interface MetricsEditorProps {
  drafts: MetricDraft[];
  errors: Record<string, MetricRowError>;
  disabled?: boolean;
  focusRequest: MetricFocusRequest | null;
  resetKey?: string | null;
  onAdd: () => void;
  onChange: (key: string, patch: Partial<Pick<MetricDraft, "label" | "value" | "tone">>) => void;
  onMove: (index: number, delta: -1 | 1) => void;
  onRemove: (key: string) => void;
  onSaveShortcut: () => void;
  onNotify?: (kind: ClipboardToastKind, message: string) => void;
}

export function MetricsEditor({
  drafts,
  errors,
  disabled,
  focusRequest,
  resetKey,
  onAdd,
  onChange,
  onMove,
  onRemove,
  onSaveShortcut,
  onNotify
}: MetricsEditorProps) {
  const inputRefs = useRef<Map<string, HTMLInputElement>>(new Map());
  const { copiedKey, copyText } = useCopyFeedback(onNotify, resetKey);
  const allMetrics = formatMetricsList(drafts);
  const copiedAll = copiedKey === "all";

  useEffect(() => {
    if (!focusRequest) return;
    const el = inputRefs.current.get(`${focusRequest.key}:${focusRequest.field}`);
    if (el) {
      el.focus();
    }
  }, [focusRequest]);

  const registerInput = (key: string, field: "label" | "value") => (el: HTMLInputElement | null) => {
    const mapKey = `${key}:${field}`;
    if (el) inputRefs.current.set(mapKey, el);
    else inputRefs.current.delete(mapKey);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      onSaveShortcut();
    }
  };

  return (
    <div className="tc-insp-section">
      <div className="tc-insp-section-head">
        <span className="tc-insp-section-label">
          量化指标{drafts.length > 0 ? ` (${drafts.length})` : ""}
        </span>
        <div className="tc-insp-section-actions">
          {drafts.length > 0 && (
            <button
              type="button"
              className={`tc-tool-btn tc-tool-sm${copiedAll ? " tc-tool-active" : ""}`}
              title={copiedAll ? "已复制全部量化指标" : "复制全部量化指标"}
              aria-label="复制全部量化指标"
              disabled={allMetrics.count === 0}
              onClick={() =>
                void copyText(
                  allMetrics.text,
                  `已复制全部 ${allMetrics.count} 项量化指标`,
                  "all"
                )
              }
            >
              {copiedAll ? <Check size={12} /> : <Copy size={12} />}
              <span>{copiedAll ? "已复制" : "复制全部"}</span>
            </button>
          )}
          <button
            type="button"
            className="tc-tool-btn tc-tool-sm"
            disabled={disabled}
            onClick={onAdd}
          >
            <Plus size={12} />
            <span>添加指标</span>
          </button>
        </div>
      </div>

      {drafts.length === 0 ? (
        <div className="tc-metric-editor-empty">
          暂无量化指标，点击右上角「添加指标」补充关键数据
        </div>
      ) : (
        <div className="tc-metric-editor-list">
          {drafts.map((item, idx) => {
            const rowErr = errors[item.key];
            const rowText = formatMetricText(item);
            const isRowCopied = copiedKey === `row:${item.key}`;
            return (
              <div
                key={item.key}
                className={`tc-metric-editor-item tc-metric-${item.tone}`}
              >
                <div className="tc-metric-editor-inputs">
                  <input
                    ref={registerInput(item.key, "label")}
                    type="text"
                    className={`tc-input tc-input-sm tc-metric-input-label${
                      rowErr?.label ? " tc-input-error" : ""
                    }`}
                    aria-label={`第 ${idx + 1} 项指标名`}
                    placeholder="指标名（如：延迟）"
                    disabled={disabled}
                    value={item.label}
                    onChange={(e) => onChange(item.key, { label: e.target.value })}
                    onKeyDown={handleKeyDown}
                  />
                  <input
                    ref={registerInput(item.key, "value")}
                    type="text"
                    className={`tc-input tc-input-sm tc-metric-input-value${
                      rowErr?.value ? " tc-input-error" : ""
                    }`}
                    aria-label={`第 ${idx + 1} 项指标值`}
                    placeholder="指标值（如：12ms）"
                    disabled={disabled}
                    value={item.value}
                    onChange={(e) => onChange(item.key, { value: e.target.value })}
                    onKeyDown={handleKeyDown}
                  />
                </div>

                <div className="tc-metric-editor-footer">
                  <div className="tc-metric-tone-group" role="group" aria-label={`第 ${idx + 1} 项指标色调`}>
                    {METRIC_TONE_OPTIONS.map((opt) => {
                      const active = item.tone === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          disabled={disabled}
                          aria-pressed={active}
                          className={`tc-metric-tone-btn tc-metric-tone-${opt.value}${
                            active ? " tc-metric-tone-active" : ""
                          }`}
                          onClick={() => onChange(item.key, { tone: opt.value as MetricTone })}
                        >
                          <span className="tc-metric-tone-dot" aria-hidden="true" />
                          <span>{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="tc-metric-row-actions">
                    {drafts.length > 1 && (
                      <>
                        <button
                          type="button"
                          className="tc-icon-btn tc-metric-row-btn"
                          title="上移"
                          aria-label={`上移第 ${idx + 1} 项指标`}
                          disabled={disabled || idx === 0}
                          onClick={() => onMove(idx, -1)}
                        >
                          <ArrowUp size={12} />
                        </button>
                        <button
                          type="button"
                          className="tc-icon-btn tc-metric-row-btn"
                          title="下移"
                          aria-label={`下移第 ${idx + 1} 项指标`}
                          disabled={disabled || idx === drafts.length - 1}
                          onClick={() => onMove(idx, 1)}
                        >
                          <ArrowDown size={12} />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className={`tc-icon-btn tc-metric-row-btn${
                        isRowCopied ? " tc-icon-btn-copied" : ""
                      }`}
                      title={isRowCopied ? "已复制此指标" : "复制此指标"}
                      aria-label={`复制第 ${idx + 1} 项指标`}
                      disabled={!rowText}
                      onClick={() =>
                        void copyText(
                          rowText,
                          `已复制量化指标：${rowText}`,
                          `row:${item.key}`
                        )
                      }
                    >
                      {isRowCopied ? <Check size={12} /> : <Copy size={12} />}
                    </button>
                    <button
                      type="button"
                      className="tc-icon-btn tc-metric-row-btn tc-metric-row-del"
                      title="删除此指标"
                      aria-label={`删除第 ${idx + 1} 项指标`}
                      disabled={disabled}
                      onClick={() => onRemove(item.key)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
