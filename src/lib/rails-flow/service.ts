import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { CacheStore, type RepoRecord } from "./cache";
import { exploreRailsFeature } from "./mcpAdapter";
import { discoverRailsProjects, type DiscoveredRailsRepo } from "./scanner";
import type { ExplorerMode, FeatureGraph } from "./schema";
import { buildSequenceSteps, computeImpact, findShortestPath, sliceByMode } from "./traversal";

const execFileAsync = promisify(execFile);

export type GraphFetcher = (params: { repository: string; revision: string; query: string }) => Promise<FeatureGraph>;

export class RepoValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RepoValidationError";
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

export class RailsFlowService {
  constructor(
    private readonly cache: CacheStore,
    private readonly fetchGraph: GraphFetcher = exploreRailsFeature
  ) {}

  listRepos(): RepoRecord[] {
    return this.cache.listRepos();
  }

  getRepo(id: string): RepoRecord | undefined {
    return this.cache.getRepo(id);
  }

  async discover(scanDir: string): Promise<DiscoveredRailsRepo[]> {
    const registered = new Set(this.cache.listRepos().map((r) => r.path));
    return discoverRailsProjects(scanDir, registered);
  }

  async registerRepo(inputPath: string, customName?: string): Promise<RepoRecord> {
    const resolved = await realpath(inputPath);
    try {
      await access(path.join(resolved, "config/routes.rb"));
    } catch {
      throw new RepoValidationError(`Not a Rails app (missing config/routes.rb): ${inputPath}`);
    }
    const existing = this.cache.listRepos().find((r) => r.path === resolved);
    const branch = await runGit(resolved, ["rev-parse", "--abbrev-ref", "HEAD"], "local");
    const revision = await runGit(resolved, ["rev-parse", "--short", "HEAD"], "working-tree");
    const id = existing?.id ?? createHash("sha256").update(resolved).digest("hex").slice(0, 12);
    const record: RepoRecord = {
      id,
      name: customName?.trim() || path.basename(resolved),
      path: resolved,
      branch,
      revision,
      updatedAt: new Date().toISOString(),
    };
    this.cache.upsertRepo(record);
    return record;
  }

  async exploreGraph(options: {
    repoId: string;
    query: string;
    mode: ExplorerMode;
    focusNodeId?: string;
    refresh?: boolean;
  }) {
    const repo = this.cache.getRepo(options.repoId);
    if (!repo) throw new RepoValidationError(`Unknown repository id: ${options.repoId}`);
    const cleanQuery = options.query.trim() || "routes";
    let baseGraph = options.refresh ? undefined : this.cache.getGraph(repo.id, cleanQuery, repo.revision);
    const cached = Boolean(baseGraph);
    if (!baseGraph) {
      const fetched = await this.fetchGraph({ repository: repo.path, revision: repo.revision, query: cleanQuery });
      baseGraph = { ...fetched, revision: repo.revision, query: cleanQuery };
      this.cache.saveGraph(repo.id, baseGraph);
    }
    return {
      graph: sliceByMode(baseGraph, options.mode, options.focusNodeId),
      cached,
      sequenceSteps: buildSequenceSteps(baseGraph, options.focusNodeId),
      impact: options.focusNodeId ? computeImpact(baseGraph, options.focusNodeId) : null,
    };
  }

  findPath(repoId: string, query: string, sourceId: string, targetId: string): string[] {
    const repo = this.cache.getRepo(repoId);
    if (!repo) return [];
    const baseGraph = this.cache.getGraph(repo.id, query, repo.revision);
    return baseGraph ? findShortestPath(baseGraph, sourceId, targetId) : [];
  }

  reindexRepo(repoId: string): void {
    this.cache.invalidateRepo(repoId);
  }
}

let singleton: { dbPath: string; service: RailsFlowService } | undefined;

export function getRailsFlowService(): RailsFlowService {
  const dbPath = process.env.RAILS_FLOW_DB_PATH ?? path.join(process.cwd(), "db", "rails-flow-cache.db");
  if (!singleton || singleton.dbPath !== dbPath) {
    singleton = { dbPath, service: new RailsFlowService(new CacheStore(dbPath)) };
  }
  return singleton.service;
}
