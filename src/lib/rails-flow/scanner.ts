import { execFile } from "node:child_process";
import { access, readdir, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const SKIP_DIRS = new Set([
  "node_modules", ".git", "vendor", "tmp", "dist", "build", "coverage",
  "storage", "log", ".next", ".bundle", "public", "assets",
]);

export interface DiscoveredRailsRepo {
  name: string;
  path: string;
  branch: string;
  revision: string;
  alreadyRegistered: boolean;
}

export class ScanDirectoryError extends Error {
  constructor(
    message: string,
    public readonly statusCode: 400 | 403 | 404 = 400
  ) {
    super(message);
    this.name = "ScanDirectoryError";
  }
}

async function runGit(repoPath: string, args: string[], fallback: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", repoPath, ...args], { timeout: 3000 });
    return stdout.trim() || fallback;
  } catch {
    return fallback;
  }
}

async function isRailsAppDir(dirPath: string): Promise<boolean> {
  try {
    await Promise.all([
      access(path.join(dirPath, "config/routes.rb")),
      access(path.join(dirPath, "Gemfile")),
    ]);
    return true;
  } catch {
    return false;
  }
}

/** Expand ~/ paths and resolve canonical directory while refusing filesystem root. */
export async function resolveScanRoot(rawDir: string): Promise<string> {
  const trimmed = rawDir.trim() || "~/projects";
  const expanded =
    trimmed === "~"
      ? os.homedir()
      : trimmed.startsWith("~/")
        ? path.join(os.homedir(), trimmed.slice(2))
        : trimmed;

  let resolved: string;
  try {
    resolved = await realpath(expanded);
    const info = await stat(resolved);
    if (!info.isDirectory()) throw new ScanDirectoryError(`Not a directory: ${rawDir}`, 400);
  } catch (err) {
    if (err instanceof ScanDirectoryError) throw err;
    throw new ScanDirectoryError(`Directory not found: ${rawDir}`, 404);
  }

  if (resolved === path.parse(resolved).root) {
    throw new ScanDirectoryError("Refusing to scan filesystem root /", 403);
  }
  return resolved;
}

async function walkDirectory(options: {
  rootReal: string;
  dir: string;
  depth: number;
  maxDepth: number;
  found: string[];
}): Promise<void> {
  if (await isRailsAppDir(options.dir)) {
    options.found.push(options.dir);
    return;
  }
  if (options.depth >= options.maxDepth) return;

  const entries = await readdir(options.dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
    const child = path.join(options.dir, entry.name);
    await walkDirectory({ ...options, dir: child, depth: options.depth + 1 });
  }
}

/** Scan a directory up to maxDepth for Rails projects containing config/routes.rb. */
export async function discoverRailsProjects(
  scanDir: string,
  registeredPaths: Set<string> = new Set(),
  maxDepth = 3
): Promise<DiscoveredRailsRepo[]> {
  const rootReal = await resolveScanRoot(scanDir);
  const found: string[] = [];
  await walkDirectory({ rootReal, dir: rootReal, depth: 0, maxDepth, found });

  return Promise.all(
    found.map(async (repoPath) => ({
      name: path.basename(repoPath),
      path: repoPath,
      branch: await runGit(repoPath, ["rev-parse", "--abbrev-ref", "HEAD"], "local"),
      revision: await runGit(repoPath, ["rev-parse", "--short", "HEAD"], "working-tree"),
      alreadyRegistered: registeredPaths.has(repoPath),
    }))
  );
}
