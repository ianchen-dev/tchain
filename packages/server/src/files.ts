import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { normalizeAttachmentPath } from "@tchain/core";

export const ALLOWED_FILE_EXTENSIONS = new Set<string>([
  ".md",
  ".markdown",
  ".txt",
  ".json",
  ".yaml",
  ".yml",
  ".csv",
  ".html",
  ".htm",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".svg",
  ".webp",
  ".pdf"
]);

const MIME_TYPES: Record<string, string> = {
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".pdf": "application/pdf"
};

export interface SafeFileOk {
  ok: true;
  absPath: string;
  relPosixPath: string;
  ext: string;
  contentType: string;
  size: number;
}

export interface SafeFileErr {
  ok: false;
  status: 400 | 403 | 404;
  code: string;
  message: string;
}

export type SafeFileResult = SafeFileOk | SafeFileErr;

export interface SafeRevealOk {
  ok: true;
  absPath: string;
  relPosixPath: string;
  isDirectory: boolean;
}

export type SafeRevealResult = SafeRevealOk | SafeFileErr;

export interface RevealCommandSpec {
  command: string;
  args: string[];
  windowsVerbatimArguments: boolean;
}

function isDeniedRelativePath(relPosix: string): boolean {
  const segments = relPosix.split("/").filter(Boolean);
  for (let i = 0; i < segments.length; i++) {
    const segLower = segments[i]!.toLowerCase();
    if (segLower === ".git") return true;
    if (segLower === ".env" || segLower.startsWith(".env.")) return true;
    if (
      segLower === ".thoughtchain" &&
      (segments[i + 1]?.toLowerCase() === ".lock" ||
        segments[i + 1]?.toLowerCase() === ".server-token")
    ) {
      return true;
    }
  }
  return false;
}

function isRealPathInside(realRoot: string, realTarget: string): boolean {
  const rel = path.relative(realRoot, realTarget);
  if (rel === "") return false;
  if (rel.startsWith("..") || path.isAbsolute(rel)) return false;
  return true;
}

interface ResolvedSafeEntryOk {
  ok: true;
  absPath: string;
  relPosixPath: string;
  ext: string;
  stat: fs.Stats;
}

function resolveSafeWorkspaceEntry(
  workspaceRoot: string,
  rawPath: string,
  options: { enforceExtensionAllowlist: boolean }
): ResolvedSafeEntryOk | SafeFileErr {
  if (!rawPath || rawPath.includes("\0")) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_PATH",
      message: "Missing or invalid file path"
    };
  }

  const normalized = normalizeAttachmentPath(rawPath).trim();
  if (
    !normalized ||
    normalized.startsWith("/") ||
    /^[A-Za-z]:\//.test(normalized) ||
    normalized.split("/").some((seg) => seg === "..")
  ) {
    return {
      ok: false,
      status: 403,
      code: "PATH_OUTSIDE_WORKSPACE",
      message: "Path must be a relative path inside the workspace"
    };
  }

  if (isDeniedRelativePath(normalized)) {
    return {
      ok: false,
      status: 403,
      code: "PATH_DENIED",
      message: "Access to sensitive files (.env, .git, .lock, .server-token) is forbidden"
    };
  }

  const ext = path.extname(normalized).toLowerCase();
  if (options.enforceExtensionAllowlist && !ALLOWED_FILE_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      status: 403,
      code: "EXTENSION_NOT_ALLOWED",
      message: `File extension "${ext || "(none)"}" is not in the allowed list`
    };
  }

  let realRoot: string;
  try {
    realRoot = fs.realpathSync(workspaceRoot);
  } catch {
    return {
      ok: false,
      status: 404,
      code: "WORKSPACE_NOT_FOUND",
      message: "Workspace root does not exist"
    };
  }

  const candidate = path.resolve(realRoot, ...normalized.split("/"));
  if (!isRealPathInside(realRoot, candidate)) {
    return {
      ok: false,
      status: 403,
      code: "PATH_OUTSIDE_WORKSPACE",
      message: "Resolved path escapes workspace root"
    };
  }

  if (!fs.existsSync(candidate)) {
    return {
      ok: false,
      status: 404,
      code: "FILE_NOT_FOUND",
      message: `File not found: ${normalized}`
    };
  }

  let realTarget: string;
  let stat: fs.Stats;
  try {
    realTarget = fs.realpathSync(candidate);
    stat = fs.statSync(realTarget);
  } catch {
    return {
      ok: false,
      status: 404,
      code: "FILE_NOT_FOUND",
      message: `Unable to stat file: ${normalized}`
    };
  }

  if (!isRealPathInside(realRoot, realTarget)) {
    return {
      ok: false,
      status: 403,
      code: "SYMLINK_OUTSIDE_WORKSPACE",
      message: "Symlink target escapes workspace root"
    };
  }

  // Re-check denied path segments on the realpath relative path
  const realRelPosix = path.relative(realRoot, realTarget).replace(/\\/g, "/");
  if (isDeniedRelativePath(realRelPosix)) {
    return {
      ok: false,
      status: 403,
      code: "PATH_DENIED",
      message: "Real path points to a restricted file"
    };
  }

  return {
    ok: true,
    absPath: realTarget,
    relPosixPath: realRelPosix,
    ext,
    stat
  };
}

/**
 * Resolves a workspace-relative file path enforcing PRD §8.5 security boundaries:
 * 1. Rejects empty, null-byte, absolute, or `..` traversal paths.
 * 2. Resolves `realpathSync` on both workspace root and target to prevent symlink escape.
 * 3. Denies `.env*`, `.git/`, `.thoughtchain/.lock`, and `.thoughtchain/.server-token`.
 * 4. Enforces strict extension allowlist.
 */
export function resolveSafeWorkspaceFile(
  workspaceRoot: string,
  rawPath: string
): SafeFileResult {
  const entry = resolveSafeWorkspaceEntry(workspaceRoot, rawPath, {
    enforceExtensionAllowlist: true
  });
  if (!entry.ok) return entry;

  if (!entry.stat.isFile()) {
    return {
      ok: false,
      status: 400,
      code: "NOT_A_FILE",
      message: "Target path is not a regular file"
    };
  }

  return {
    ok: true,
    absPath: entry.absPath,
    relPosixPath: entry.relPosixPath,
    ext: entry.ext,
    contentType: MIME_TYPES[entry.ext] ?? "application/octet-stream",
    size: entry.stat.size
  };
}

/**
 * Resolves a workspace-relative path for revealing in the OS file manager.
 * Enforces the same workspace sandbox, symlink check, and sensitive-path denylist,
 * without restricting file extensions (never reads content or executes the target).
 */
export function resolveSafeWorkspaceRevealTarget(
  workspaceRoot: string,
  rawPath: string
): SafeRevealResult {
  const entry = resolveSafeWorkspaceEntry(workspaceRoot, rawPath, {
    enforceExtensionAllowlist: false
  });
  if (!entry.ok) return entry;

  if (!entry.stat.isFile() && !entry.stat.isDirectory()) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_TARGET",
      message: "Target path is neither a regular file nor a directory"
    };
  }

  return {
    ok: true,
    absPath: entry.absPath,
    relPosixPath: entry.relPosixPath,
    isDirectory: entry.stat.isDirectory()
  };
}

/**
 * Builds the platform-specific OS file manager command without shell interpolation.
 */
export function buildRevealInFileManagerCommand(
  absPath: string,
  isDirectory: boolean,
  platform: NodeJS.Platform = process.platform
): RevealCommandSpec {
  if (platform === "win32") {
    const winPath = path.win32.normalize(absPath).replace(/"/g, "");
    return {
      command: "explorer.exe",
      args: isDirectory ? [`"${winPath}"`] : [`/select,"${winPath}"`],
      windowsVerbatimArguments: true
    };
  }
  if (platform === "darwin") {
    return {
      command: "open",
      args: isDirectory ? [absPath] : ["-R", absPath],
      windowsVerbatimArguments: false
    };
  }
  return {
    command: "xdg-open",
    args: [isDirectory ? absPath : path.dirname(absPath)],
    windowsVerbatimArguments: false
  };
}

/**
 * Reveals a resolved workspace file or directory in the native OS file manager.
 * Never executes the target file itself and never invokes a shell.
 */
export function revealInFileManager(
  absPath: string,
  isDirectory: boolean,
  platform: NodeJS.Platform = process.platform
): Promise<void> {
  const spec = buildRevealInFileManagerCommand(absPath, isDirectory, platform);
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    try {
      const child = spawn(spec.command, spec.args, {
        detached: true,
        stdio: "ignore",
        windowsHide: false,
        windowsVerbatimArguments: spec.windowsVerbatimArguments
      });
      child.once("error", (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      });
      child.once("spawn", () => {
        if (settled) return;
        settled = true;
        child.unref();
        resolve();
      });
    } catch (err) {
      if (!settled) {
        settled = true;
        reject(err);
      }
    }
  });
}
