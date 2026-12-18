import { useEffect, useRef, useState } from "react";
import type { Graph } from "@tchain/core";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  GitBranch,
  Loader2,
  Send,
  Terminal
} from "lucide-react";
import { ApiRequestError, dispatchNodeApi, type AgentKind } from "../api.js";
import { copyTextToClipboard } from "../utils/clipboard.js";
import {
  compileNodeDispatchPayload,
  DISPATCH_AGENT_OPTIONS,
  formatNodeDispatchCopyToast
} from "../utils/contextCopy.js";

interface NodeDispatchButtonProps {
  graph: Graph;
  nodeId: string;
  workspaceId: string | null;
  onNotify: (tone: "success" | "error" | "info", message: string) => void;
  compact?: boolean;
  menuPlacement?: "down" | "up";
  menuAlign?: "left" | "right";
}

interface DispatchFallbackInfo {
  message: string;
  fallbackPrompt?: string;
  fallbackCommand?: string;
}

export function NodeDispatchButton({
  graph,
  nodeId,
  workspaceId,
  onNotify,
  compact = false,
  menuPlacement = "down",
  menuAlign = "left"
}: NodeDispatchButtonProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [useWorktree, setUseWorktree] = useState(false);
  const [customNote, setCustomNote] = useState("");
  const [launchingAgent, setLaunchingAgent] = useState<AgentKind | null>(null);
  const [fallback, setFallback] = useState<DispatchFallbackInfo | null>(null);

  const anchorRef = useRef<HTMLDivElement | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setMenuOpen(false);
    setCopied(false);
    setUseWorktree(false);
    setCustomNote("");
    setLaunchingAgent(null);
    setFallback(null);
  }, [graph.id, nodeId]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const markCopied = () => {
    setCopied(true);
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = setTimeout(() => setCopied(false), 2000);
  };

  const handleCopyPrompt = async (closeMenu = false) => {
    try {
      const compiled = compileNodeDispatchPayload(
        graph,
        nodeId,
        workspaceId,
        customNote.trim() || undefined
      );
      const ok = await copyTextToClipboard(compiled.text);
      if (ok) {
        markCopied();
        setFallback(null);
        if (closeMenu) setMenuOpen(false);
        onNotify("success", formatNodeDispatchCopyToast(nodeId, compiled.estimatedTokens));
      } else {
        onNotify("error", "剪贴板写入失败，请检查浏览器权限");
      }
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : "开工指令生成失败");
    }
  };

  const handleLaunchTerminal = async (agent: AgentKind) => {
    if (launchingAgent) return;
    setLaunchingAgent(agent);
    setFallback(null);
    const agentOption = DISPATCH_AGENT_OPTIONS.find((opt) => opt.id === agent);
    const agentLabel = agentOption?.shortLabel ?? agent;

    try {
      const res = await dispatchNodeApi(
        graph.id,
        nodeId,
        {
          agent,
          mode: "terminal",
          useWorktree,
          ...(customNote.trim() ? { customNote: customNote.trim() } : {})
        },
        workspaceId
      );
      setMenuOpen(false);
      if (res.worktreePath && res.worktreeBranch) {
        onNotify(
          "success",
          `已在 Windows Terminal 启动 ${agentLabel} 推进 ${nodeId}（${
            res.worktreeReused ? "复用" : "新建"
          } worktree：${res.worktreeBranch}）`
        );
      } else {
        onNotify(
          "success",
          `已在 Windows Terminal 启动 ${agentLabel} 推进 ${nodeId}（已注入 0 秒绑定环境）`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onNotify("error", msg);
      if (err instanceof ApiRequestError && (err.fallbackPrompt || err.fallbackCommand)) {
        setFallback({
          message: err.message,
          fallbackPrompt: err.fallbackPrompt,
          fallbackCommand: err.fallbackCommand
        });
      }
    } finally {
      setLaunchingAgent(null);
    }
  };

  const handleCopyFallbackPrompt = async () => {
    if (!fallback?.fallbackPrompt) return;
    const ok = await copyTextToClipboard(fallback.fallbackPrompt);
    if (ok) {
      markCopied();
      onNotify("success", `已复制 ${nodeId} 的降级开工指令`);
    } else {
      onNotify("error", "剪贴板写入失败，请检查浏览器权限");
    }
  };

  const handleCopyFallbackCommand = async () => {
    if (!fallback?.fallbackCommand) return;
    const ok = await copyTextToClipboard(fallback.fallbackCommand);
    if (ok) {
      onNotify("success", `已复制终端启动命令：${fallback.fallbackCommand}`);
    } else {
      onNotify("error", "剪贴板写入失败，请检查浏览器权限");
    }
  };

  return (
    <div
      className={`tc-split-btn-anchor tc-dispatch-anchor${compact ? " tc-dispatch-compact" : ""}`}
      ref={anchorRef}
    >
      <div className="tc-split-btn tc-dispatch-split-btn">
        <button
          type="button"
          className={`tc-tool-btn tc-tool-sm tc-split-btn-main tc-dispatch-main-btn${
            copied ? " tc-dispatch-main-copied" : ""
          }`}
          disabled={launchingAgent !== null}
          title="一键复制标准开工指令（首行带 tchain-dispatch 锚点，适配 Codex 桌面端与 Antigravity IDE）"
          onClick={() => void handleCopyPrompt(false)}
        >
          {copied ? <Check size={12} /> : <Send size={12} />}
          <span>{copied ? "已复制开工指令" : "复制开工指令"}</span>
        </button>
        <button
          type="button"
          className={`tc-tool-btn tc-tool-sm tc-split-btn-caret tc-dispatch-caret-btn${
            menuOpen ? " tc-tool-active" : ""
          }`}
          disabled={launchingAgent !== null}
          title="更多派发方式（Windows Terminal 启动 CLI / git worktree 隔离）"
          aria-label="展开节点派发菜单"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((v) => !v)}
        >
          {launchingAgent ? <Loader2 size={12} className="tc-spin" /> : <ChevronDown size={12} />}
        </button>
      </div>

      {menuOpen && (
        <div
          className={`tc-dispatch-menu${
            menuPlacement === "up" ? " tc-dispatch-menu-up" : ""
          }${menuAlign === "right" ? " tc-dispatch-menu-right" : ""}`}
          role="menu"
          aria-label={`派发节点 ${nodeId}`}
        >
          <div className="tc-dispatch-section">
            <div className="tc-dispatch-section-title">桌面端快速开工（推荐）</div>
            <button
              type="button"
              role="menuitem"
              className="tc-dispatch-item tc-dispatch-item-primary"
              disabled={launchingAgent !== null}
              onClick={() => void handleCopyPrompt(true)}
            >
              <div className="tc-dispatch-item-head">
                <Copy size={13} />
                <span className="tc-dispatch-item-title">复制标准开工指令</span>
              </div>
              <div className="tc-dispatch-item-desc">
                首行含 tchain-dispatch 锚点，粘贴到 Codex 桌面端 / Antigravity IDE 即可自动绑定
              </div>
            </button>
          </div>

          <div className="tc-dispatch-divider" />

          <div className="tc-dispatch-section">
            <div className="tc-dispatch-section-title">
              <Terminal size={11} />
              <span>在 Windows Terminal 启动 CLI（0 秒绑定）</span>
            </div>
            {DISPATCH_AGENT_OPTIONS.map((opt) => {
              const isLaunching = launchingAgent === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="menuitem"
                  className="tc-dispatch-item"
                  disabled={launchingAgent !== null}
                  onClick={() => void handleLaunchTerminal(opt.id)}
                >
                  <div className="tc-dispatch-item-head">
                    {isLaunching ? (
                      <Loader2 size={13} className="tc-spin" />
                    ) : (
                      <Terminal size={13} />
                    )}
                    <span className="tc-dispatch-item-title">
                      {isLaunching ? `正在启动 ${opt.shortLabel}…` : `启动 ${opt.shortLabel}`}
                    </span>
                  </div>
                  <div className="tc-dispatch-item-desc">{opt.description}</div>
                </button>
              );
            })}
          </div>

          <div className="tc-dispatch-divider" />

          <div className="tc-dispatch-section tc-dispatch-options">
            <label className="tc-dispatch-toggle">
              <input
                type="checkbox"
                checked={useWorktree}
                disabled={launchingAgent !== null}
                onChange={(e) => setUseWorktree(e.target.checked)}
              />
              <span className="tc-dispatch-toggle-body">
                <span className="tc-dispatch-toggle-title">
                  <GitBranch size={12} />
                  <span>启用 git worktree 物理隔离</span>
                </span>
                <span className="tc-dispatch-toggle-desc">
                  在 <code>.tchain-worktrees/…/{nodeId}</code> 切出分支{" "}
                  <code>tchain/{nodeId}</code>，防止并行泳道改同一目录冲突
                </span>
              </span>
            </label>

            <div className="tc-dispatch-note-field">
              <label
                className="tc-dispatch-note-label"
                htmlFor={`tc-dispatch-note-${nodeId}`}
              >
                补充指令（可选，同步作用于复制与 CLI 启动）
              </label>
              <textarea
                id={`tc-dispatch-note-${nodeId}`}
                className="tc-textarea tc-dispatch-note-input"
                rows={2}
                maxLength={1000}
                placeholder="临时补充一两句约束或重点要求…"
                value={customNote}
                disabled={launchingAgent !== null}
                onChange={(e) => setCustomNote(e.target.value)}
              />
            </div>
          </div>

          {fallback && (
            <div className="tc-dispatch-fallback" role="alert">
              <div className="tc-dispatch-fallback-msg">
                <AlertTriangle size={13} />
                <span>{fallback.message}</span>
              </div>
              {fallback.fallbackCommand && (
                <code className="tc-dispatch-fallback-cmd">{fallback.fallbackCommand}</code>
              )}
              <div className="tc-dispatch-fallback-actions">
                {fallback.fallbackPrompt && (
                  <button
                    type="button"
                    className="tc-runtime-mini-btn tc-runtime-mini-btn-primary"
                    onClick={() => void handleCopyFallbackPrompt()}
                  >
                    <Copy size={11} />
                    <span>复制开工指令</span>
                  </button>
                )}
                {fallback.fallbackCommand && (
                  <button
                    type="button"
                    className="tc-runtime-mini-btn"
                    onClick={() => void handleCopyFallbackCommand()}
                  >
                    <Terminal size={11} />
                    <span>复制终端命令</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
