import type {
  ConfidenceLevel,
  EdgeKind,
  ExplorerMode,
  FeatureGraph,
  GraphEdge,
  GraphEvidence,
  GraphNode,
  ImpactReport,
  NodeKind,
  SequenceStep,
} from "./schema";

const DATA_NODE_KINDS = new Set<NodeKind>(["model", "database_table"]);
const DATA_EDGE_KINDS = new Set<EdgeKind>(["reads", "writes", "belongs_to", "has_many", "has_one", "depends_on"]);
const CALL_EDGE_KINDS = new Set<EdgeKind>(["routes_to", "calls", "enqueues", "includes"]);
const FLOW_EDGE_KINDS = new Set<EdgeKind>(["routes_to", "calls", "enqueues"]);
const CONFIDENCE_RANK: Record<ConfidenceLevel, number> = { inferred: 1, explicit: 2, observed: 3 };

function filterGraph(graph: FeatureGraph, nodeIds: Set<string>, edges: GraphEdge[]): FeatureGraph {
  return {
    ...graph,
    nodes: graph.nodes.filter((node) => nodeIds.has(node.id)),
    edges: edges.filter((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target)),
  };
}

function collectCallNeighborhood(graph: FeatureGraph, focusNodeId?: string): FeatureGraph {
  const edges = graph.edges.filter((edge) => CALL_EDGE_KINDS.has(edge.kind));
  if (!focusNodeId) {
    const connected = new Set(edges.flatMap((e) => [e.source, e.target]));
    return filterGraph(graph, connected, edges);
  }
  const nearby = edges.filter((e) => e.source === focusNodeId || e.target === focusNodeId);
  const nodeIds = new Set([focusNodeId, ...nearby.flatMap((e) => [e.source, e.target])]);
  return filterGraph(graph, nodeIds, nearby);
}

function collectDataFlow(graph: FeatureGraph): FeatureGraph {
  const edges = graph.edges.filter((edge) => DATA_EDGE_KINDS.has(edge.kind));
  const nodeIds = new Set<string>();
  for (const node of graph.nodes) {
    if (DATA_NODE_KINDS.has(node.kind)) nodeIds.add(node.id);
  }
  for (const edge of edges) {
    nodeIds.add(edge.source);
    nodeIds.add(edge.target);
  }
  return filterGraph(graph, nodeIds, edges);
}

export function sliceByMode(graph: FeatureGraph, mode: ExplorerMode, focusNodeId?: string): FeatureGraph {
  if (mode === "feature_flow" || mode === "sequence_view") return graph;
  if (mode === "data_flow") return collectDataFlow(graph);
  if (mode === "call_graph") return collectCallNeighborhood(graph, focusNodeId);
  return focusNodeId ? computeImpact(graph, focusNodeId).graph : graph;
}

export function buildSequenceSteps(graph: FeatureGraph, startNodeId?: string): SequenceStep[] {
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const flowEdges = graph.edges.filter((edge) => FLOW_EDGE_KINDS.has(edge.kind));
  const rootId = startNodeId ?? graph.nodes.find((n) => n.kind === "route")?.id ?? graph.nodes[0]?.id;
  if (!rootId) return [];

  const queue = [rootId];
  const visited = new Set<string>([rootId]);
  const orderedEdges: GraphEdge[] = [];

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of flowEdges) {
      if (edge.source !== current || orderedEdges.some((e) => e.id === edge.id)) continue;
      orderedEdges.push(edge);
      if (!visited.has(edge.target)) {
        visited.add(edge.target);
        queue.push(edge.target);
      }
    }
  }

  return orderedEdges.map((edge, idx) => ({
    order: idx + 1,
    edgeId: edge.id,
    fromNodeId: edge.source,
    fromLabel: nodeById.get(edge.source)?.label ?? edge.source,
    toNodeId: edge.target,
    toLabel: nodeById.get(edge.target)?.label ?? edge.target,
    edgeKind: edge.kind,
    confidence: edge.confidence,
    description: edge.evidence[0]?.description ?? `${edge.kind} ${edge.target}`,
  }));
}

export function findShortestPath(graph: FeatureGraph, sourceId: string, targetId: string): string[] {
  if (sourceId === targetId) return [sourceId];
  const queue: string[][] = [[sourceId]];
  const visited = new Set<string>([sourceId]);
  while (queue.length > 0) {
    const path = queue.shift()!;
    const tail = path[path.length - 1]!;
    for (const edge of graph.edges) {
      if (edge.source !== tail || visited.has(edge.target)) continue;
      const nextPath = [...path, edge.target];
      if (edge.target === targetId) return nextPath;
      visited.add(edge.target);
      queue.push(nextPath);
    }
  }
  return [];
}

function collectCallersForTargets(edges: GraphEdge[], targets: string[], visited: Set<string>): string[] {
  const next: string[] = [];
  for (const edge of edges) {
    if (!CALL_EDGE_KINDS.has(edge.kind)) continue;
    if (!targets.includes(edge.target) || visited.has(edge.source)) continue;
    visited.add(edge.source);
    next.push(edge.source);
  }
  return next;
}

function collectDataDependents(graph: FeatureGraph, focusNodeId: string, exclude: Set<string>, nodeById: Map<string, GraphNode>): GraphNode[] {
  const out: GraphNode[] = [];
  const seen = new Set<string>();
  for (const edge of graph.edges) {
    if (!DATA_EDGE_KINDS.has(edge.kind)) continue;
    const peer = edge.source === focusNodeId ? edge.target : edge.target === focusNodeId ? edge.source : null;
    if (!peer || exclude.has(peer) || seen.has(peer)) continue;
    seen.add(peer);
    const node = nodeById.get(peer);
    if (node) out.push(node);
  }
  return out;
}

export function computeImpact(graph: FeatureGraph, focusNodeId: string, maxDepth = 4): ImpactReport {
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const visited = new Set<string>([focusNodeId]);
  const directIds = new Set<string>();
  const transitiveIds = new Set<string>();
  let frontier = [focusNodeId];

  for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth++) {
    frontier = collectCallersForTargets(graph.edges, frontier, visited);
    const bucket = depth === 1 ? directIds : transitiveIds;
    for (const id of frontier) bucket.add(id);
  }

  const dataDependents = collectDataDependents(graph, focusNodeId, visited, nodeById);
  const relatedTests: GraphNode[] = [];
  for (const edge of graph.edges) {
    if (edge.kind !== "tested_by" || !visited.has(edge.source)) continue;
    const testNode = nodeById.get(edge.target);
    if (testNode && !relatedTests.some((t) => t.id === testNode.id)) relatedTests.push(testNode);
  }
  for (const n of [...dataDependents, ...relatedTests]) visited.add(n.id);

  return {
    focusNodeId,
    directCallers: [...directIds].map((id) => nodeById.get(id)!).filter(Boolean),
    transitiveCallers: [...transitiveIds].map((id) => nodeById.get(id)!).filter(Boolean),
    dataDependents,
    relatedTests,
    graph: filterGraph(graph, visited, graph.edges),
  };
}

function dedupeEvidence(items: GraphEvidence[]): GraphEvidence[] {
  const seen = new Set<string>();
  return items.filter((e) => {
    const key = `${e.provider}|${e.kind}|${e.file ?? ""}|${e.startLine ?? ""}|${e.description}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function mergeFeatureGraphs(graphs: FeatureGraph[]): FeatureGraph {
  const first = graphs[0];
  if (!first) throw new Error("mergeFeatureGraphs requires at least one graph");
  for (const g of graphs.slice(1)) {
    if (g.repository !== first.repository) throw new Error(`Repository mismatch during merge: ${g.repository}`);
  }
  const nodeMap = new Map<string, GraphNode>();
  const edgeMap = new Map<string, GraphEdge>();

  for (const graph of graphs) {
    for (const node of graph.nodes) {
      const existing = nodeMap.get(node.id);
      if (!existing) { nodeMap.set(node.id, { ...node, evidence: dedupeEvidence(node.evidence) }); continue; }
      nodeMap.set(node.id, {
        ...existing, file: existing.file ?? node.file,
        startLine: existing.startLine ?? node.startLine, endLine: existing.endLine ?? node.endLine,
        metadata: { ...existing.metadata, ...node.metadata },
        evidence: dedupeEvidence([...existing.evidence, ...node.evidence]),
      });
    }
    for (const edge of graph.edges) {
      const key = `${edge.source}|${edge.kind}|${edge.target}`;
      const existing = edgeMap.get(key);
      if (!existing) { edgeMap.set(key, { ...edge, evidence: dedupeEvidence(edge.evidence) }); continue; }
      const confidence = CONFIDENCE_RANK[edge.confidence] > CONFIDENCE_RANK[existing.confidence] ? edge.confidence : existing.confidence;
      edgeMap.set(key, { ...existing, confidence, evidence: dedupeEvidence([...existing.evidence, ...edge.evidence]) });
    }
  }
  return {
    ...first,
    providers: [...new Set(graphs.flatMap((g) => g.providers))],
    nodes: [...nodeMap.values()],
    edges: [...edgeMap.values()],
  };
}
