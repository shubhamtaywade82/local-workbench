import dagre from "@dagrejs/dagre";
import { MarkerType, type Edge, type Node } from "@xyflow/react";
import type {
  ConfidenceLevel,
  FeatureGraph,
  GraphEdge,
  GraphNode,
  NodeKind,
} from "@/lib/rails-flow/schema";

export interface RailsNodeData extends Record<string, unknown> {
  node: GraphNode;
  isSelected: boolean;
}

const NODE_WIDTH = 220;
const NODE_HEIGHT = 64;

const EDGE_COLORS: Record<ConfidenceLevel, string> = {
  explicit: "#60a5fa",
  inferred: "#f59e0b",
  observed: "#34d399",
};

function makeDagre(nodes: GraphNode[], edges: GraphEdge[]) {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: "LR", nodesep: 36, ranksep: 80 });
  for (const n of nodes) g.setNode(n.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
  for (const e of edges) g.setEdge(e.source, e.target);
  dagre.layout(g);
  return g;
}

export function buildFlowLayout(options: {
  graph: FeatureGraph;
  visibleKinds: Set<NodeKind>;
  visibleConfidence: Set<ConfidenceLevel>;
  selectedNodeId?: string;
}): { nodes: Node<RailsNodeData>[]; edges: Edge[] } {
  const visibleNodes = options.graph.nodes.filter((n) => options.visibleKinds.has(n.kind));
  const ids = new Set(visibleNodes.map((n) => n.id));
  const visibleEdges = options.graph.edges.filter(
    (e) => ids.has(e.source) && ids.has(e.target) && options.visibleConfidence.has(e.confidence)
  );
  const g = makeDagre(visibleNodes, visibleEdges);

  const nodes: Node<RailsNodeData>[] = visibleNodes.map((node) => {
    const pos = g.node(node.id);
    return {
      id: node.id,
      type: "railsNode",
      position: { x: (pos?.x ?? 0) - NODE_WIDTH / 2, y: (pos?.y ?? 0) - NODE_HEIGHT / 2 },
      data: { node, isSelected: options.selectedNodeId === node.id },
    };
  });

  const edges: Edge[] = visibleEdges.map((edge) => {
    const stroke = EDGE_COLORS[edge.confidence];
    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      label: edge.kind,
      animated: edge.confidence === "observed",
      markerEnd: { type: MarkerType.ArrowClosed, color: stroke },
      style: {
        stroke,
        strokeWidth: 1.7,
        strokeDasharray: edge.confidence === "inferred" ? "6 4" : undefined,
      },
      data: { edge },
    };
  });

  return { nodes, edges };
}
