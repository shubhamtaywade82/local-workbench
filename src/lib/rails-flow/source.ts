import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";

const MAX_SOURCE_BYTES = 512 * 1024;
const MAX_SLICE_LINES = 400;

export class SourceAccessError extends Error {
  constructor(
    message: string,
    public readonly statusCode: 403 | 404 | 413
  ) {
    super(message);
    this.name = "SourceAccessError";
  }
}

export interface SourceLine {
  number: number;
  content: string;
}

export interface SourceSlice {
  file: string;
  totalLines: number;
  startLine: number;
  endLine: number;
  lines: SourceLine[];
}

const BLOCKED_PATH_PATTERNS = [
  /(^|\/)\.env(\.|$|rc$)/i,
  /(^|\/)\.npmrc$/i,
  /(^|\/)\.bundle\/config$/i,
  /(^|\/)\.ssh(\/|$)/i,
  /(^|\/)\.git(\/|$)/i,
  /config\/(credentials|secrets\.ya?ml)/i,
  /config\/master\.key$/i,
  /\.(key|pem|p12|pfx|sqlite3?|db)$/i,
];

function assertSafeRelativePath(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized || path.isAbsolute(relativePath) || normalized.includes("..")) {
    throw new SourceAccessError(`Forbidden path: ${relativePath}`, 403);
  }
  for (const pattern of BLOCKED_PATH_PATTERNS) {
    if (pattern.test(normalized)) {
      throw new SourceAccessError(`Blocked sensitive file: ${relativePath}`, 403);
    }
  }
  return normalized;
}

/** Read a repository-contained source slice while blocking secret files and traversal. */
export async function readRepositorySource(
  repoRoot: string,
  relativePath: string,
  startLine?: number,
  endLine?: number
): Promise<SourceSlice> {
  const safeRelative = assertSafeRelativePath(relativePath);
  const rootReal = await realpath(repoRoot);
  const candidate = path.resolve(rootReal, safeRelative);

  let fileReal: string;
  try {
    fileReal = await realpath(candidate);
  } catch {
    throw new SourceAccessError(`File not found: ${safeRelative}`, 404);
  }

  if (fileReal !== rootReal && !fileReal.startsWith(rootReal + path.sep)) {
    throw new SourceAccessError(`Path escapes repository root: ${safeRelative}`, 403);
  }

  const info = await stat(fileReal);
  if (!info.isFile()) throw new SourceAccessError(`Not a regular file: ${safeRelative}`, 403);
  if (info.size > MAX_SOURCE_BYTES) throw new SourceAccessError(`File exceeds 512KB limit: ${safeRelative}`, 413);
  const buffer = await readFile(fileReal);
  if (buffer.includes(0)) throw new SourceAccessError(`Binary files are blocked: ${safeRelative}`, 403);

  const raw = buffer.toString("utf8");
  const allLines = raw.split(/\r?\n/);
  const from = Math.max(1, startLine ?? 1);
  const to = Math.min(allLines.length, endLine ?? allLines.length, from + MAX_SLICE_LINES - 1);
  const lines: SourceLine[] = [];
  for (let i = from; i <= to; i++) {
    lines.push({ number: i, content: allLines[i - 1] ?? "" });
  }

  return { file: safeRelative, totalLines: allLines.length, startLine: from, endLine: to, lines };
}
