import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { EdgeKind, FeatureGraph, GraphEdge, GraphNode, NodeKind } from "./schema";
import { mergeFeatureGraphs } from "./traversal";

const ALLOWED_ENV_KEYS = new Set([
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE",
  "TERM", "TMPDIR", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "RUBY_ROOT",
  "RUBY_VERSION", "MY_RUBY_HOME", "GEM_HOME", "GEM_PATH", "GEM_ROOT",
  "RBENV_ROOT", "ASDF_DIR", "MISE_DATA_DIR",
]);
const SECRET_PATTERN = /(KEY|SECRET|TOKEN|PASSWORD|PASSWD|AUTH|CREDENTIAL|DATABASE_URL)/i;
const PROVIDER = "rails-ai-context";

export function buildSanitizedEnv(sourceEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const sanitized: Record<string, string> = { RAILS_ENV: "development" };
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (typeof value !== "string" || !value || !ALLOWED_ENV_KEYS.has(key) || SECRET_PATTERN.test(key)) continue;
    sanitized[key] = value;
  }
  return sanitized;
}

function camelize(segment: string): string {
  return segment.split("_").filter(Boolean).map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join("");
}

function classNameFromFile(filePath: string): string {
  return filePath
    .replace(/^app\/(controllers|services|models|jobs|mailers|workers|concerns)\//, "")
    .replace(/\.rb$/, "")
    .split("/")
    .map(camelize)
    .join("::");
}

function fileFromClassName(kind: "model" | "controller", className: string): string {
  const snake = className
    .split("::")
    .map((p) => p.replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").replace(/([a-z\d])([A-Z])/g, "$1_$2").toLowerCase())
    .join("/");
  return `${kind === "controller" ? "app/controllers" : "app/models"}/${snake}.rb`;
}

function nodeFromPath(filePath: string): { id: string; kind: NodeKind; label: string } {
  if (filePath.startsWith("app/controllers/")) { const l = classNameFromFile(filePath); return { id: `controller:${l}`, kind: "controller", label: l }; }
  if (filePath.startsWith("app/services/") || filePath.startsWith("app/interactions/")) { const l = classNameFromFile(filePath); return { id: `service:${l}`, kind: "service", label: l }; }
  if (filePath.startsWith("app/jobs/") || filePath.startsWith("app/workers/")) { const l = classNameFromFile(filePath); return { id: `job:${l}`, kind: "job", label: l }; }
  if (filePath.startsWith("app/models/")) { const l = classNameFromFile(filePath); return { id: `model:${l}`, kind: "model", label: l }; }
  if (filePath.startsWith("spec/") || filePath.startsWith("test/")) return { id: `test:${filePath}`, kind: "test", label: filePath };
  return { id: `file:${filePath}`, kind: "file", label: filePath };
}

function splitSections(markdown: string): Map<string, string> {
  const sections = new Map<string, string>();
  let title = "";
  const buf: string[] = [];
  for (const line of markdown.split("\n")) {
    const m = /^##\s+(.+)$/.exec(line.trim());
    if (m) {
      if (title) sections.set(title, buf.join("\n"));
      title = m[1]!.replace(/\s*\(\d+.*\)$/, "").trim();
      buf.length = 0;
      continue;
    }
    if (title) buf.push(line);
  }
  if (title) sections.set(title, buf.join("\n"));
  return sections;
}

function makeEdge(source: string, target: string, kind: EdgeKind, confidence: "explicit" | "inferred", description: string): GraphEdge {
  return {
    id: `${source}->${kind}->${target}`,
    source, target, kind, confidence,
    evidence: [{ provider: PROVIDER, kind: confidence === "explicit" ? "rails_metadata" : "static_analysis", description }],
  };
}

export interface ParseContext { repository: string; revision: string; query: string }

function parseAnalyzeFeature(markdown: string, ctx: ParseContext): FeatureGraph {
  const sections = splitSections(markdown);
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];

  for (const block of (sections.get("Models") ?? "").split(/^###\s+/m).filter((b) => b.trim())) {
    const name = block.split("\n")[0]?.trim();
    if (!name) continue;
    const table = /\*\*Table:\*\*\s*`([^`]+)`/.exec(block)?.[1];
    const file = fileFromClassName("model", name);
    nodes.push({ id: `model:${name}`, kind: "model", label: name, file, metadata: { table }, evidence: [{ provider: PROVIDER, kind: "rails_metadata", file, description: `Model ${name}` }] });
    if (table) {
      nodes.push({ id: `table:${table}`, kind: "database_table", label: table, file: "db/schema.rb", metadata: {}, evidence: [{ provider: PROVIDER, kind: "rails_metadata", description: `Table ${table}` }] });
      edges.push(makeEdge(`model:${name}`, `table:${table}`, "depends_on", "explicit", `${name} backed by ${table}`));
    }
  }

  for (const block of (sections.get("Controllers") ?? "").split(/^###\s+/m).filter((b) => b.trim())) {
    const name = block.split("\n")[0]?.trim();
    if (!name) continue;
    const file = fileFromClassName("controller", name);
    nodes.push({ id: `controller:${name}`, kind: "controller", label: name, file, metadata: {}, evidence: [{ provider: PROVIDER, kind: "rails_metadata", file, description: `Controller ${name}` }] });
  }

  for (const m of (sections.get("Routes") ?? "").matchAll(/^-\s*`([A-Z]+)`\s*`([^`]+)`\s*→\s*([^\s`]+)/gm)) {
    const [, verb, routePath, target] = m;
    if (!verb || !routePath || !target) continue;
    const ctrl = target.split("#")[0]!.split("/").map(camelize).join("::");
    const controllerId = `controller:${ctrl.endsWith("Controller") ? ctrl : `${ctrl}Controller`}`;
    const ctrlName = controllerId.replace(/^controller:/, "");
    const routeId = `route:${verb}:${routePath}`;
    nodes.push({ id: controllerId, kind: "controller", label: ctrlName, file: fileFromClassName("controller", ctrlName), metadata: {}, evidence: [{ provider: PROVIDER, kind: "rails_metadata", file: "config/routes.rb", description: `Target ${target}` }] });
    nodes.push({ id: routeId, kind: "route", label: `${verb} ${routePath}`, file: "config/routes.rb", metadata: { verb, path: routePath }, evidence: [{ provider: PROVIDER, kind: "rails_metadata", file: "config/routes.rb", description: `${verb} ${routePath}` }] });
    edges.push(makeEdge(routeId, controllerId, "routes_to", "explicit", `${verb} ${routePath} -> ${target}`));
  }

  const svcBlocks = (sections.get("Services") ?? "").split(/^-\s*`([^`]+)`/m);
  for (let i = 1; i < svcBlocks.length; i += 2) {
    const file = svcBlocks[i]?.trim();
    const detail = svcBlocks[i + 1] ?? "";
    if (!file) continue;
    const name = classNameFromFile(file);
    nodes.push({ id: `service:${name}`, kind: "service", label: name, file, metadata: {}, evidence: [{ provider: PROVIDER, kind: "static_analysis", file, description: `Service ${name}` }] });
    for (const c of (/Called by:\s*(.+)/.exec(detail)?.[1] ?? "").matchAll(/`([^`]+)`/g)) {
      const caller = nodeFromPath(c[1]!);
      nodes.push({ ...caller, file: c[1]!, metadata: {}, evidence: [{ provider: PROVIDER, kind: "static_analysis", file: c[1]!, description: `Caller ${caller.label}` }] });
      edges.push(makeEdge(caller.id, `service:${name}`, "calls", "inferred", `${caller.label} calls ${name}`));
    }
  }

  for (const m of (sections.get("Callbacks") ?? "").matchAll(/^-\s*([A-Z]\w*(?:::[A-Z]\w*)*)\s*:\s*(\w+)(?:\s*\[([^\]]+)\])?/gm)) {
    const [, owner, hook, mode] = m;
    if (!owner || !hook) continue;
    const isCtrl = owner.endsWith("Controller");
    const ownerId = isCtrl ? `controller:${owner}` : `model:${owner}`;
    const cbId = `callback:${owner}:${hook}`;
    const ownerFile = fileFromClassName(isCtrl ? "controller" : "model", owner);
    nodes.push({ id: ownerId, kind: isCtrl ? "controller" : "model", label: owner, file: ownerFile, metadata: {}, evidence: [{ provider: PROVIDER, kind: "rails_metadata", file: ownerFile, description: `Owner ${owner}` }] });
    nodes.push({ id: cbId, kind: "callback", label: `${owner}#${hook}`, file: ownerFile, metadata: mode ? { mode } : {}, evidence: [{ provider: PROVIDER, kind: "rails_metadata", file: ownerFile, description: `Callback ${hook}` }] });
    edges.push(makeEdge(ownerId, cbId, "calls", "inferred", `${owner} triggers ${hook}`));
  }

  for (const m of (sections.get("Tests") ?? "").matchAll(/^-\s*`([^`]+)`/gm)) {
    const file = m[1]!;
    const testId = `test:${file}`;
    nodes.push({ id: testId, kind: "test", label: file, file, metadata: {}, evidence: [{ provider: PROVIDER, kind: "source_reference", file, description: `Test ${file}` }] });
    const base = file.replace(/^spec\/(models|requests|services|jobs|controllers)\//, "").replace(/_spec\.rb$/, "").replace(/_/g, "").toLowerCase();
    const subject = nodes.find((n) => n.kind !== "test" && n.label.replace(/[:_\s]/g, "").toLowerCase().includes(base));
    if (subject) edges.push(makeEdge(subject.id, testId, "tested_by", "inferred", `${subject.label} tested by ${file}`));
  }

  return { repository: ctx.repository, revision: ctx.revision, query: ctx.query, nodes, edges, generatedAt: new Date().toISOString(), providers: [PROVIDER] };
}

function parseExtras(depsMd: string, jobsMd: string, traceMd: string, ctx: ParseContext): FeatureGraph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];

  for (const m of depsMd.matchAll(/^\s*([A-Z]\w*(?:::[A-Z]\w*)*)\s*-->\|(belongs_to|has_many|has_one)\|\s*([A-Z]\w*(?:::[A-Z]\w*)*)/gm)) {
    const [, src, assoc, dst] = m;
    if (!src || !assoc || !dst) continue;
    for (const modelName of [src, dst]) {
      const file = fileFromClassName("model", modelName);
      nodes.push({ id: `model:${modelName}`, kind: "model", label: modelName, file, metadata: {}, evidence: [{ provider: PROVIDER, kind: "rails_metadata", file, description: `Model ${modelName}` }] });
    }
    edges.push(makeEdge(`model:${src}`, `model:${dst}`, assoc as EdgeKind, "explicit", `${src} ${assoc} ${dst}`));
  }

  for (const [title, body] of splitSections(jobsMd).entries()) {
    if (title === "Recurring Tasks") continue;
    const file = /\*\*File:\*\*\s*`([^`]+)`/.exec(body)?.[1];
    if (!file) continue;
    nodes.push({ id: `job:${title}`, kind: "job", label: title, file, metadata: {}, evidence: [{ provider: PROVIDER, kind: "rails_metadata", file, description: `Job ${title}` }] });
    const calls = /\*\*Calls:\*\*\s*(.+)/.exec(body)?.[1]?.replace(/\.call$/, "").trim();
    if (calls) {
      nodes.push({ id: `service:${calls}`, kind: "service", label: calls, metadata: {}, evidence: [{ provider: PROVIDER, kind: "static_analysis", description: `Called by ${title}` }] });
      edges.push(makeEdge(`job:${title}`, `service:${calls}`, "calls", "inferred", `${title} calls ${calls}`));
    }
  }

  const traceSections = splitSections(traceMd);
  const targetMatch = [...traceMd.matchAll(/^###\s+(app\/[^\s(]+)/gm)].find((m) => nodeFromPath(m[1]!).label.toLowerCase().endsWith(ctx.query.toLowerCase()));
  if (targetMatch) {
    const target = { ...nodeFromPath(targetMatch[1]!), file: targetMatch[1]! };
    nodes.push({ ...target, metadata: {}, evidence: [{ provider: PROVIDER, kind: "static_analysis", file: target.file, description: `Traced ${target.label}` }] });
    for (const m of (traceSections.get("Called from") ?? "").matchAll(/^###\s+([^\s(]+)/gm)) {
      if (m[1] === target.file || m[1] === "db/seeds.rb") continue;
      const caller = nodeFromPath(m[1]!);
      nodes.push({ ...caller, file: m[1]!, metadata: {}, evidence: [{ provider: PROVIDER, kind: "static_analysis", file: m[1]!, description: `Calls ${target.label}` }] });
      edges.push(makeEdge(caller.id, target.id, "calls", "inferred", `${caller.label} calls ${target.label}`));
    }
  }

  return { repository: ctx.repository, revision: ctx.revision, query: ctx.query, nodes, edges, generatedAt: new Date().toISOString(), providers: [PROVIDER] };
}

function withTimeout<T>(promise: Promise<T>, ms: number, tool: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<never>((_r, reject) => { timer = setTimeout(() => reject(new Error(`MCP ${tool} timed out`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

export async function exploreRailsFeature(options: { repository: string; revision: string; query: string }): Promise<FeatureGraph> {
  const transport = new StdioClientTransport({
    command: "rails-ai-context",
    args: ["serve", `--app-path=${options.repository}`],
    cwd: options.repository,
    env: buildSanitizedEnv(),
    stderr: "pipe",
  });
  const client = new Client({ name: "local-workbench-rails-flow", version: "0.1.0" });
  await withTimeout(client.connect(transport), 15_000, "connect");
  const callText = async (name: string, args: Record<string, unknown>) => {
    const res = await withTimeout(client.callTool({ name, arguments: args }), 15_000, name);
    const content = Array.isArray(res.content) ? res.content : [];
    const text = content.filter((c): c is { type: "text"; text: string } => c.type === "text").map((c) => c.text).join("\n");
    if (res.isError) throw new Error(`MCP tool ${name} failed: ${text}`);
    return text;
  };
  try {
    const featureMd = await callText("rails_analyze_feature", { feature: options.query });
    const secondary = await Promise.allSettled([
      callText("rails_dependency_graph", {}),
      callText("rails_get_job_pattern", { detail: "full" }),
      callText("rails_search_code", { pattern: options.query, match_type: "trace" }),
    ]);
    const depsMd = secondary[0]?.status === "fulfilled" ? secondary[0].value : "";
    const jobsMd = secondary[1]?.status === "fulfilled" ? secondary[1].value : "";
    const traceMd = secondary[2]?.status === "fulfilled" ? secondary[2].value : "";
    const ctx = { repository: options.repository, revision: options.revision, query: options.query };
    return mergeFeatureGraphs([parseAnalyzeFeature(featureMd, ctx), parseExtras(depsMd, jobsMd, traceMd, ctx)]);
  } finally {
    await client.close();
  }
}
