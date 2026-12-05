import type {
  ExplorerMode,
  FeatureGraph,
  ImpactReport,
  SequenceStep,
} from "@/lib/rails-flow/schema";

export interface RepoSummary {
  id: string;
  name: string;
  path: string;
  branch: string;
  revision: string;
  updatedAt: string;
}

export interface DiscoveredRepo {
  name: string;
  path: string;
  branch: string;
  revision: string;
  alreadyRegistered: boolean;
}

export interface GraphExplorePayload {
  cached: boolean;
  graph: FeatureGraph;
  sequenceSteps: SequenceStep[];
  impact: ImpactReport | null;
}

export interface SourcePayload {
  file: string;
  totalLines: number;
  startLine: number;
  endLine: number;
  lines: Array<{ number: number; content: string }>;
}

const HEADERS = { "x-workbench-fs": "1" };

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { ...HEADERS, ...init?.headers },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `Request failed (${response.status})`);
  }
  return (await response.json()) as T;
}

export async function scanRailsRepos(scanDir?: string): Promise<{
  repos: RepoSummary[];
  discovered: DiscoveredRepo[];
}> {
  const q = scanDir ? `?scanDir=${encodeURIComponent(scanDir)}` : "";
  return fetchJson(`/api/rails-flow/repos${q}`);
}

export async function registerRailsRepo(path: string, name?: string): Promise<RepoSummary> {
  return fetchJson("/api/rails-flow/repos", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path, name }),
  });
}

export async function fetchRailsGraph(params: {
  repoId: string;
  query: string;
  mode: ExplorerMode;
  focus?: string;
  refresh?: boolean;
  signal?: AbortSignal;
}): Promise<GraphExplorePayload> {
  const search = new URLSearchParams({
    repoId: params.repoId,
    q: params.query,
    mode: params.mode,
  });
  if (params.focus) search.set("focus", params.focus);
  if (params.refresh) search.set("refresh", "1");
  return fetchJson(`/api/rails-flow/graph?${search.toString()}`, params.signal ? { signal: params.signal } : undefined);
}

export async function fetchRailsSource(
  repoId: string,
  file: string,
  startLine?: number,
  endLine?: number,
  signal?: AbortSignal
): Promise<SourcePayload> {
  const search = new URLSearchParams({ repoId, file });
  if (startLine) search.set("startLine", String(startLine));
  if (endLine) search.set("endLine", String(endLine));
  return fetchJson(`/api/rails-flow/source?${search.toString()}`, signal ? { signal } : undefined);
}

export async function reindexRailsRepo(repoId: string): Promise<void> {
  await fetchJson("/api/rails-flow/path", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ repoId }),
  });
}
