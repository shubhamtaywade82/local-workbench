"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { FolderSearch, RefreshCw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { documentRegistry } from "@/documents/core/registry";
import { revealInEditor } from "@/features/workbench/editor/editor-bridge";
import { useWorkbench } from "@/features/workbench/store";
import {
  CONFIDENCE_LEVELS,
  NODE_KINDS,
  type ConfidenceLevel,
  type ExplorerMode,
  type GraphEdge,
  type GraphNode,
  type NodeKind,
} from "@/lib/rails-flow/schema";
import {
  fetchRailsGraph,
  fetchRailsSource,
  registerRailsRepo,
  reindexRailsRepo,
  scanRailsRepos,
  type DiscoveredRepo,
  type GraphExplorePayload,
  type RepoSummary,
  type SourcePayload,
} from "./client";
import { buildFlowLayout, type RailsNodeData } from "./dagre-layout";
import { RailsInspector } from "./rails-inspector";

const MODES: Array<{ id: ExplorerMode; label: string }> = [
  { id: "feature_flow", label: "Feature Flow" },
  { id: "call_graph", label: "Call Graph" },
  { id: "sequence_view", label: "Inferred Flow" },
  { id: "data_flow", label: "Data Flow" },
  { id: "impact_analysis", label: "Impact Analysis" },
];

function RailsNodeCard({ data }: NodeProps<Node<RailsNodeData>>) {
  const { node, isSelected } = data;
  return (
    <div className={`min-w-[200px] rounded-md border bg-card px-2.5 py-2 text-xs shadow-sm ${isSelected ? "border-primary ring-2 ring-primary/30" : "border-border"}`}>
      <Handle type="target" position={Position.Left} />
      <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{node.kind.replace("_", " ")}</div>
      <div className="font-semibold text-foreground">{node.label}</div>
      {node.file && <div className="truncate text-[10px] text-muted-foreground">{node.file}</div>}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

const nodeTypes = { railsNode: RailsNodeCard };

export function RailsFlowPanel() {
  const [scanDir, setScanDir] = useState("~/projects");
  const [repos, setRepos] = useState<RepoSummary[]>([]);
  const [discovered, setDiscovered] = useState<DiscoveredRepo[]>([]);
  const [selectedRepoId, setSelectedRepoId] = useState("");
  const [query, setQuery] = useState("secret");
  const [mode, setMode] = useState<ExplorerMode>("feature_flow");
  const [focusNodeId, setFocusNodeId] = useState<string | undefined>(undefined);
  const [payload, setPayload] = useState<GraphExplorePayload | null>(null);
  const [selectedNode, setSelectedNode] = useState<GraphNode | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<GraphEdge | null>(null);
  const [source, setSource] = useState<SourcePayload | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const visibleKinds = useMemo(() => new Set<NodeKind>(NODE_KINDS), []);
  const visibleConfidence = useMemo(() => new Set<ConfidenceLevel>(CONFIDENCE_LEVELS), []);
  const openTab = useWorkbench((s) => s.openTab);
  const setPendingReveal = useWorkbench((s) => s.setPendingReveal);
  const graphAbortRef = useRef<AbortController | null>(null);
  const graphReqIdRef = useRef(0);
  const sourceAbortRef = useRef<AbortController | null>(null);
  const sourceReqIdRef = useRef(0);

  async function handleScan(dir = scanDir): Promise<void> {
    setError(null);
    try {
      const data = await scanRailsRepos(dir);
      setRepos(data.repos);
      setDiscovered(data.discovered);
      if (!selectedRepoId && data.repos[0]) setSelectedRepoId(data.repos[0].id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Scan failed");
    }
  }

  useEffect(() => {
    void handleScan("~/projects");
  }, []);

  async function loadGraph(refresh = false, nextMode = mode, nextFocus = focusNodeId): Promise<void> {
    if (!selectedRepoId) return;
    graphAbortRef.current?.abort();
    const controller = new AbortController();
    graphAbortRef.current = controller;
    const reqId = ++graphReqIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const data = await fetchRailsGraph({ repoId: selectedRepoId, query, mode: nextMode, focus: nextFocus, refresh, signal: controller.signal });
      if (reqId !== graphReqIdRef.current) return;
      setPayload(data);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      if (reqId === graphReqIdRef.current) setError(err instanceof Error ? err.message : "Failed to load graph");
    } finally {
      if (reqId === graphReqIdRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    void loadGraph(false, mode, focusNodeId);
    return () => graphAbortRef.current?.abort();
  }, [selectedRepoId, mode, focusNodeId]);

  useEffect(() => {
    if (!selectedRepoId || !selectedNode?.file) {
      setSource(null);
      setSourceError(null);
      return;
    }
    sourceAbortRef.current?.abort();
    const controller = new AbortController();
    sourceAbortRef.current = controller;
    const reqId = ++sourceReqIdRef.current;
    fetchRailsSource(selectedRepoId, selectedNode.file, selectedNode.startLine, selectedNode.endLine, controller.signal)
      .then((s) => { if (reqId === sourceReqIdRef.current) { setSource(s); setSourceError(null); } })
      .catch((err: Error) => {
        if (err.name === "AbortError" || reqId !== sourceReqIdRef.current) return;
        setSource(null);
        setSourceError(err.message);
      });
    return () => controller.abort();
  }, [selectedRepoId, selectedNode]);

  async function handleSelectDiscovered(item: DiscoveredRepo): Promise<void> {
    const reg = await registerRailsRepo(item.path, item.name);
    setRepos((prev) => [reg, ...prev.filter((r) => r.id !== reg.id)]);
    setSelectedRepoId(reg.id);
    setDiscovered((prev) => prev.map((d) => (d.path === item.path ? { ...d, alreadyRegistered: true } : d)));
  }

  async function handleOpenInMonaco(node: GraphNode): Promise<void> {
    if (!selectedRepoId || !node.file) return;
    const full = await fetchRailsSource(selectedRepoId, node.file);
    const text = full.lines.map((l) => l.content).join("\n");
    const adapter = documentRegistry.resolve(node.file);
    openTab({ path: node.file, name: node.file.split("/").pop() ?? node.file, languageId: adapter.languageId, adapterId: adapter.id }, text);
    const line = node.startLine ?? 1;
    setPendingReveal({ path: node.file, startLine: line, endLine: node.endLine });
    revealInEditor(node.file, line, node.endLine);
  }

  const layout = useMemo(() => {
    if (!payload) return { nodes: [], edges: [] };
    return buildFlowLayout({ graph: payload.graph, visibleKinds, visibleConfidence, selectedNodeId: selectedNode?.id });
  }, [payload, visibleKinds, visibleConfidence, selectedNode]);

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <div className="flex flex-wrap items-center gap-1.5 border-b bg-card px-3 py-2 text-xs">
        <span className="font-semibold text-primary">Rails Flow</span>
        <input
          aria-label="Scan Directory"
          className="h-7 w-40 rounded border bg-background px-2 font-mono text-[11px]"
          value={scanDir}
          onChange={(e) => setScanDir(e.target.value)}
          placeholder="~/projects"
        />
        <Button variant="secondary" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={() => void handleScan()}>
          <FolderSearch className="h-3.5 w-3.5" /> Scan
        </Button>
        {repos.length > 0 && (
          <select
            aria-label="Active Rails Repository"
            className="h-7 rounded border bg-background px-2 text-xs"
            value={selectedRepoId}
            onChange={(e) => setSelectedRepoId(e.target.value)}
          >
            {repos.map((r) => (<option key={r.id} value={r.id}>{r.name} ({r.branch})</option>))}
          </select>
        )}
        <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); void loadGraph(); }}>
          <input
            aria-label="Feature query"
            className="h-7 w-36 rounded border bg-background px-2 text-xs"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Button type="submit" size="sm" className="h-7 gap-1 px-2 text-xs">
            <Search className="h-3.5 w-3.5" /> Explore
          </Button>
        </form>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          title="Reindex"
          onClick={async () => {
            if (!selectedRepoId) return;
            await reindexRailsRepo(selectedRepoId);
            await loadGraph(true);
          }}
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </Button>
      </div>

      {discovered.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-b bg-muted/30 px-3 py-1.5 text-[11px]">
          <span className="text-muted-foreground">Discovered:</span>
          {discovered.map((d) => (
            <button
              key={d.path}
              type="button"
              className="rounded border bg-card px-2 py-0.5 hover:border-primary"
              onClick={() => void handleSelectDiscovered(d)}
            >
              {d.name} <span className="text-muted-foreground">({d.branch})</span>
            </button>
          ))}
        </div>
      )}

      <div className="flex gap-1 border-b bg-card px-3 py-1.5 text-xs">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            className={`rounded px-2 py-1 ${mode === m.id ? "bg-primary/15 font-medium text-primary" : "text-muted-foreground"}`}
            onClick={() => setMode(m.id)}
          >
            {m.label}
          </button>
        ))}
      </div>

      {error && <div className="bg-destructive/10 px-3 py-1.5 text-xs text-destructive">{error}</div>}

      <div className="min-h-0 flex-1">
        {loading ? (
          <div className="flex h-full items-center justify-center text-xs text-muted-foreground">Analyzing Rails feature…</div>
        ) : mode === "sequence_view" ? (
          <ol className="h-full space-y-2 overflow-auto p-3 text-xs">
            {(payload?.sequenceSteps ?? []).map((s) => (
              <li key={`${s.order}-${s.edgeId}`} className="rounded border bg-card p-2">
                <strong>{s.order}.</strong> {s.fromLabel} <span className="text-muted-foreground">{s.edgeKind}</span> {s.toLabel}
                <div className="text-[11px] text-muted-foreground">{s.description}</div>
              </li>
            ))}
          </ol>
        ) : (
          <ReactFlow
            nodes={layout.nodes}
            edges={layout.edges}
            nodeTypes={nodeTypes}
            fitView
            onNodeClick={(_e, n) => { setSelectedNode(n.data.node); setSelectedEdge(null); }}
            onEdgeClick={(_e, edge) => {
              const raw = (edge.data as { edge?: GraphEdge } | undefined)?.edge ?? null;
              setSelectedEdge(raw);
              setSelectedNode(null);
            }}
          >
            <Background gap={20} />
            <Controls />
          </ReactFlow>
        )}
      </div>

      <RailsInspector
        graph={payload?.graph ?? null}
        selectedNode={selectedNode}
        selectedEdge={selectedEdge}
        source={source}
        sourceError={sourceError}
        onOpenInMonaco={(node) => void handleOpenInMonaco(node)}
        onFocusImpact={(id) => { setFocusNodeId(id); setMode("impact_analysis"); }}
        onSelectNodeId={(id) => {
          setSelectedNode(payload?.graph.nodes.find((n) => n.id === id) ?? null);
          setSelectedEdge(null);
        }}
      />
    </div>
  );
}
