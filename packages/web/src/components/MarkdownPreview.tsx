import { useEffect, useId, useMemo, useRef, useState, type ComponentPropsWithoutRef } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Code2,
  Copy,
  ExternalLink,
  FileText,
  FolderOpen,
  Maximize2,
  Minimize2,
  X
} from "lucide-react";
import {
  buildWorkspaceFileUrl,
  fetchWorkspaceTextFile,
  isWorkspaceHtmlFile,
  revealWorkspaceFile
} from "../api.js";
import { useWorkbenchStore } from "../store.js";
import { useAttachmentPathCopy } from "../utils/useAttachmentPathCopy.js";

export const MARKDOWN_REMARK_PLUGINS = [
  [remarkGfm, { singleTilde: false }]
] as NonNullable<ComponentPropsWithoutRef<typeof ReactMarkdown>["remarkPlugins"]>;

/**
 * Safely converts simple raw HTML `<table>...</table>` blocks (commonly exported from
 * Feishu/Notion notes) into GFM pipe tables surrounded by blank lines, without enabling
 * `rehype-raw` (preserving strict XSS safety per PRD §8.1).
 */
function normalizeSimpleHtmlTables(markdown: string): string {
  return markdown.replace(
    /<table\b[^>]*>([\s\S]*?)<\/table>/gi,
    (_full, inner: string) => {
      const rowMatches = [...inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
      if (rowMatches.length === 0) return _full;

      const rows: string[][] = [];
      for (const rm of rowMatches) {
        const cellMatches = [...rm[1]!.matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)];
        if (cellMatches.length === 0) continue;
        const cells = cellMatches.map((cm) =>
          cm[1]!
            .replace(/<br\s*\/?>/gi, " ")
            .replace(/<[^>]+>/g, "")
            .replace(/\|/g, "\\|")
            .replace(/\s+/g, " ")
            .trim()
        );
        rows.push(cells);
      }

      if (rows.length === 0) return _full;
      const colCount = Math.max(...rows.map((r) => r.length));
      const padRow = (r: string[]) => {
        const out = [...r];
        while (out.length < colCount) out.push("");
        return `| ${out.join(" | ")} |`;
      };

      const header = padRow(rows[0]!);
      const sep = `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`;
      const body = rows.slice(1).map(padRow);
      return `\n\n${[header, sep, ...body].join("\n")}\n\n`;
    }
  );
}

function resolveRelativePosixPath(baseFilePath: string, href: string): string {
  const cleanHref = href.split("#")[0]?.split("?")[0] ?? "";
  let decoded = cleanHref;
  try {
    decoded = decodeURIComponent(cleanHref);
  } catch {
    // keep raw
  }

  const baseParts = baseFilePath.split("/");
  baseParts.pop(); // remove filename

  const rawParts = decoded.startsWith("/")
    ? decoded.slice(1).split("/")
    : [...baseParts, ...decoded.split("/")];

  const resolved: string[] = [];
  for (const part of rawParts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return resolved.join("/");
}

function buildVscodeFileUrl(workspaceRoot: string, posixRelPath: string): string {
  const cleanRoot = workspaceRoot.replace(/\\/g, "/").replace(/\/+$/, "");
  const joined = `${cleanRoot}/${posixRelPath.replace(/^\/+/, "")}`;
  // VS Code URI format: vscode://file/c:/... or vscode://file//...
  const prefix = joined.startsWith("/") ? "vscode://file" : "vscode://file/";
  return `${prefix}${encodeURI(joined)}`;
}

let mermaidInitialized = false;

function MermaidBlock({ chart }: { chart: string }) {
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setSvg(null);
    setError(null);

    import("mermaid")
      .then(async (mod) => {
        const mermaid = mod.default;
        if (!mermaidInitialized) {
          mermaid.initialize({
            startOnLoad: false,
            securityLevel: "strict",
            theme: "neutral"
          });
          mermaidInitialized = true;
        }
        const rendered = await mermaid.render(`mmd_${reactId}_${Date.now()}`, chart);
        if (active) setSvg(rendered.svg);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      active = false;
    };
  }, [chart, reactId]);

  if (error) {
    return (
      <div className="tc-mermaid-err">
        <div>Mermaid 渲染失败：{error}</div>
        <pre>
          <code>{chart}</code>
        </pre>
      </div>
    );
  }

  if (!svg) {
    return <div className="tc-mermaid-loading">正在渲染 Mermaid 图表…</div>;
  }

  return (
    <div
      className="tc-mermaid-box"
      // Safe: Mermaid rendered with securityLevel: "strict"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

export function MarkdownPreview() {
  const activeWorkspaceId = useWorkbenchStore((s) => s.activeWorkspaceId);
  const workspaceRoot = useWorkbenchStore((s) => s.workspaceRoot);
  const previewHistory = useWorkbenchStore((s) => s.previewHistory);
  const previewIndex = useWorkbenchStore((s) => s.previewIndex);
  const previewFullscreen = useWorkbenchStore((s) => s.previewFullscreen);
  const previewReloadNonce = useWorkbenchStore((s) => s.previewReloadNonce);
  const openPreviewDoc = useWorkbenchStore((s) => s.openPreviewDoc);
  const navigatePreview = useWorkbenchStore((s) => s.navigatePreview);
  const togglePreviewFullscreen = useWorkbenchStore((s) => s.togglePreviewFullscreen);
  const closePreviewDoc = useWorkbenchStore((s) => s.closePreviewDoc);
  const showToast = useWorkbenchStore((s) => s.showToast);

  const currentDoc = previewIndex >= 0 ? previewHistory[previewIndex] : null;
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [content, setContent] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [revealing, setRevealing] = useState<boolean>(false);
  const { copiedKey: copiedDocPath, copyPath: handleCopyCurrentDocPath } =
    useAttachmentPathCopy(showToast, `${activeWorkspaceId ?? ""}:${currentDoc?.path ?? ""}`);
  const renderedMarkdown = useMemo(() => normalizeSimpleHtmlTables(content), [content]);

  useEffect(() => {
    if (!currentDoc) return;
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  }, [currentDoc?.path, activeWorkspaceId]);

  useEffect(() => {
    if (!currentDoc) return;
    if (isWorkspaceHtmlFile(currentDoc.path)) {
      setContent("");
      setLoading(false);
      setError(null);
      return;
    }
    let active = true;
    setLoading(true);
    setError(null);

    fetchWorkspaceTextFile(currentDoc.path, activeWorkspaceId)
      .then((text) => {
        if (active) {
          setContent(text);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [currentDoc, previewReloadNonce, activeWorkspaceId]);

  if (!currentDoc) return null;

  const canBack = previewIndex > 0;
  const canForward = previewIndex < previewHistory.length - 1;
  const isPathCopied = copiedDocPath === currentDoc.path;
  const vscodeUrl = workspaceRoot
    ? buildVscodeFileUrl(workspaceRoot, currentDoc.path)
    : null;

  const handleRevealCurrentDoc = async () => {
    if (revealing) return;
    setRevealing(true);
    try {
      await revealWorkspaceFile(currentDoc.path, activeWorkspaceId);
      const fileName = currentDoc.path.split("/").pop() || currentDoc.path;
      showToast("success", `已在资源管理器中打开：${fileName}`);
    } catch (err) {
      showToast(
        "error",
        `无法在资源管理器中打开：${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setRevealing(false);
    }
  };

  return (
    <section
      className={`tc-md-pane ${previewFullscreen ? "tc-md-pane-fullscreen" : ""}`.trim()}
      aria-label="Markdown 证据预览"
      role={previewFullscreen ? "dialog" : undefined}
      aria-modal={previewFullscreen ? true : undefined}
      data-fullscreen={previewFullscreen ? "true" : "false"}
    >
      <div className="tc-md-header">
        <div className="tc-md-nav">
          <button
            type="button"
            className="tc-icon-btn"
            disabled={!canBack}
            title="后退"
            onClick={() => navigatePreview(-1)}
          >
            <ArrowLeft size={14} />
          </button>
          <button
            type="button"
            className="tc-icon-btn"
            disabled={!canForward}
            title="前进"
            onClick={() => navigatePreview(1)}
          >
            <ArrowRight size={14} />
          </button>
          <FileText size={15} className="tc-md-file-icon" />
          <div className="tc-md-title-block">
            <div className="tc-md-title">
              {currentDoc.title ?? currentDoc.path.split("/").pop()}
            </div>
            <div className="tc-md-path" title={currentDoc.path}>
              {currentDoc.path}
            </div>
          </div>
        </div>

        <div className="tc-md-actions">
          <a
            href={buildWorkspaceFileUrl(currentDoc.path, activeWorkspaceId)}
            target="_blank"
            rel="noopener noreferrer"
            className="tc-tool-btn tc-tool-sm"
            title="在浏览器新标签页中打开"
          >
            <ExternalLink size={13} />
            <span>浏览器打开</span>
          </a>
          <button
            type="button"
            className="tc-tool-btn tc-tool-sm"
            disabled={revealing}
            title="在系统资源管理器中定位该文件"
            onClick={() => void handleRevealCurrentDoc()}
          >
            <FolderOpen size={13} />
            <span>资源管理器</span>
          </button>
          {vscodeUrl && (
            <a
              href={vscodeUrl}
              className="tc-tool-btn tc-tool-sm"
              title="通过 vscode:// 协议在本地 IDE 中打开"
            >
              <Code2 size={13} />
              <span>IDE 打开</span>
            </a>
          )}
          <button
            type="button"
            className={`tc-tool-btn tc-tool-sm ${isPathCopied ? "tc-tool-active" : ""}`}
            title={`复制文件路径：${currentDoc.path}`}
            aria-label="复制文件路径"
            onClick={() => void handleCopyCurrentDocPath(currentDoc.path)}
          >
            {isPathCopied ? <Check size={13} /> : <Copy size={13} />}
            <span>{isPathCopied ? "已复制" : "复制路径"}</span>
          </button>
          <button
            type="button"
            className={`tc-tool-btn tc-tool-sm ${previewFullscreen ? "tc-tool-active" : ""}`}
            title={previewFullscreen ? "退出全屏查看 (Esc)" : "全屏查看"}
            aria-label={previewFullscreen ? "退出全屏查看" : "全屏查看"}
            aria-pressed={previewFullscreen}
            onClick={togglePreviewFullscreen}
          >
            {previewFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            <span>{previewFullscreen ? "退出全屏" : "全屏"}</span>
          </button>
          <button
            type="button"
            className="tc-icon-btn"
            title={previewFullscreen ? "关闭预览" : "关闭预览 (Esc)"}
            aria-label="关闭预览"
            onClick={closePreviewDoc}
          >
            <X size={15} />
          </button>
        </div>
      </div>

      <div ref={bodyRef} className="tc-md-body">
        {loading && <div className="tc-md-state">正在加载文档…</div>}
        {error && (
          <div className="tc-md-state tc-md-state-err">
            无法加载文档：{error}
          </div>
        )}
        {isWorkspaceHtmlFile(currentDoc.path) && (
          <div className="tc-md-state">请点击「浏览器打开」查看交互式 HTML 文档。</div>
        )}
        {!loading && !error && !isWorkspaceHtmlFile(currentDoc.path) && (
          <article className="tc-markdown">
            <ReactMarkdown
              remarkPlugins={MARKDOWN_REMARK_PLUGINS}
              rehypePlugins={[rehypeHighlight]}
              components={{
                a({ href, children, ...rest }) {
                  if (!href) return <a {...rest}>{children}</a>;
                  if (/^https?:\/\//i.test(href)) {
                    return (
                      <a href={href} target="_blank" rel="noopener noreferrer" {...rest}>
                        {children}
                        <ExternalLink size={11} className="tc-inline-ext" />
                      </a>
                    );
                  }
                  if (href.startsWith("#")) {
                    return (
                      <a href={href} {...rest}>
                        {children}
                      </a>
                    );
                  }
                  const targetPath = resolveRelativePosixPath(currentDoc.path, href);
                  const isPreviewable = /\.(md|markdown|txt|json|yaml|yml|csv)$/i.test(
                    targetPath
                  );
                  if (isPreviewable) {
                    return (
                      <a
                        href={`#${targetPath}`}
                        onClick={(e) => {
                          e.preventDefault();
                          openPreviewDoc({ path: targetPath });
                        }}
                        {...rest}
                      >
                        {children}
                      </a>
                    );
                  }
                  return (
                    <a
                      href={buildWorkspaceFileUrl(targetPath, activeWorkspaceId)}
                      target="_blank"
                      rel="noopener noreferrer"
                      {...rest}
                    >
                      {children}
                    </a>
                  );
                },
                img({ src, alt, ...rest }) {
                  if (!src) return null;
                  const resolvedSrc = /^https?:\/\/|^data:/i.test(src)
                    ? src
                    : buildWorkspaceFileUrl(
                        resolveRelativePosixPath(currentDoc.path, src),
                        activeWorkspaceId
                      );
                  return <img src={resolvedSrc} alt={alt ?? ""} loading="lazy" {...rest} />;
                },
                code(codeProps: ComponentPropsWithoutRef<"code">) {
                  const { className, children, ...rest } = codeProps;
                  const match = /language-([\w-]+)/.exec(className ?? "");
                  if (match && match[1] === "mermaid") {
                    const chartText = String(children).replace(/\n$/, "");
                    return <MermaidBlock chart={chartText} />;
                  }
                  return (
                    <code className={className} {...rest}>
                      {children}
                    </code>
                  );
                }
              }}
            >
              {renderedMarkdown}
            </ReactMarkdown>
          </article>
        )}
      </div>
    </section>
  );
}
