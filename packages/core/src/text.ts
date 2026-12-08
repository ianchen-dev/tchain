import type { Op } from "./schema.js";

const WINDOWS_SEGMENT_STOP_LOOKAHEAD =
  "(?!(?:r\\\\+)?n(?:$|\\s|[\\u4e00-\\u9fffA-Z]|[-*•]|\\d+[.)、]|\\\\+n))";

const RELATIVE_PATH_SEGMENT = "(?:(?!n(?![a-z_]))[A-Za-z0-9_.-]+)";

/**
 * Matches spans that must remain verbatim when unescaping literal `\n` / `\\n`:
 * 1. Fenced code blocks (```...```)
 * 2. Inline code spans (`...`)
 * 3. Standalone quoted escape literals ("\n", '\n', "\\n", "\r\n", etc.)
 * 4. Windows drive paths (e.g. C:\notes\new.txt, D:\\node_modules\\pkg)
 * 5. UNC paths (e.g. \\server\new\share)
 * 6. Relative Windows paths (.\node_modules, ..\next, src\new\file.ts, docs\notes.md)
 */
const PROTECTED_SPAN_RE = new RegExp(
  [
    "```[\\s\\S]*?```",
    "`[^`\\r\\n]+`",
    "\"(?:\\\\+r)?\\\\+n\"",
    "'(?:\\\\+r)?\\\\+n'",
    `(?<![A-Za-z0-9_])[A-Za-z]:(?:\\\\+${WINDOWS_SEGMENT_STOP_LOOKAHEAD}[A-Za-z0-9_.-]+)+`,
    `(?<![A-Za-z0-9_])\\\\\\\\[A-Za-z0-9_.-]+(?:\\\\+${WINDOWS_SEGMENT_STOP_LOOKAHEAD}[A-Za-z0-9_.-]+)+`,
    `(?<![A-Za-z0-9_.-])\\.{1,2}(?:\\\\${RELATIVE_PATH_SEGMENT})+`,
    `(?<![A-Za-z0-9_.-])[A-Za-z0-9_-]+(?:\\\\${RELATIVE_PATH_SEGMENT}){2,}`,
    `(?<![A-Za-z0-9_.-])[A-Za-z0-9_-]+\\\\${RELATIVE_PATH_SEGMENT}(?:\\.[A-Za-z0-9]{1,8})+(?=$|[\\s)\\]}\"'）】；，。！？:,])`
  ].join("|"),
  "g"
);

const ESCAPED_NEWLINE_RE = /(?:\\+r)?\\+n/g;

/**
 * Conservatively converts literal escaped newlines (such as `\n`, `\\n`, `\r\n`)
 * produced by double/multi-escaped JSON payloads into real LF (`\n`) characters,
 * while preserving code spans, quoted escape literals, and Windows paths.
 */
export function normalizeMultilineText(text: string): string {
  if (!text.includes("\\")) return text;

  let out = "";
  let lastIndex = 0;
  PROTECTED_SPAN_RE.lastIndex = 0;

  for (const match of text.matchAll(PROTECTED_SPAN_RE)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      out += text.slice(lastIndex, start).replace(ESCAPED_NEWLINE_RE, "\n");
    }
    out += match[0];
    lastIndex = start + match[0].length;
  }

  if (lastIndex < text.length) {
    out += text.slice(lastIndex).replace(ESCAPED_NEWLINE_RE, "\n");
  }

  return out;
}

const MULTILINE_NODE_FIELDS = ["conclusion", "description", "statusNote"] as const;

/**
 * Returns a copy of `ops` with multiline node text fields (`conclusion`,
 * `description`, `statusNote`) conservatively normalized for escaped newlines.
 * Invalid op shapes are left untouched so downstream schema validation reports
 * accurate diagnostics.
 */
export function normalizeOpsMultilineText(ops: readonly Op[]): Op[] {
  return ops.map((op) => {
    if (!op || typeof op !== "object") return op;

    if (op.op === "add_node" && op.node && typeof op.node === "object") {
      let changed = false;
      const nextNode = { ...op.node };
      for (const field of MULTILINE_NODE_FIELDS) {
        const val = nextNode[field];
        if (typeof val === "string") {
          const normalized = normalizeMultilineText(val);
          if (normalized !== val) {
            nextNode[field] = normalized;
            changed = true;
          }
        }
      }
      return changed ? { ...op, node: nextNode } : op;
    }

    if (op.op === "update_node" && op.set && typeof op.set === "object") {
      let changed = false;
      const nextSet = { ...op.set };
      for (const field of MULTILINE_NODE_FIELDS) {
        const val = nextSet[field];
        if (typeof val === "string") {
          const normalized = normalizeMultilineText(val);
          if (normalized !== val) {
            nextSet[field] = normalized;
            changed = true;
          }
        }
      }
      return changed ? { ...op, set: nextSet } : op;
    }

    return op;
  });
}
