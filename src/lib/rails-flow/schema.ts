import { z } from "zod";

export const NODE_KINDS = [
  "route", "middleware", "controller", "callback", "service",
  "concern", "model", "job", "mailer", "event",
  "external_api", "database_table", "test", "method", "file",
] as const;

export const EDGE_KINDS = [
  "routes_to", "calls", "includes", "inherits", "reads",
  "writes", "enqueues", "renders", "belongs_to", "has_many",
  "has_one", "tested_by", "depends_on",
] as const;

export const EVIDENCE_KINDS = [
  "source_reference", "rails_metadata", "static_analysis", "runtime_observation",
] as const;

export const CONFIDENCE_LEVELS = ["explicit", "inferred", "observed"] as const;

export const EXPLORER_MODES = [
  "feature_flow", "call_graph", "sequence_view", "data_flow", "impact_analysis",
] as const;

export const NodeKindSchema = z.enum(NODE_KINDS);
export const EdgeKindSchema = z.enum(EDGE_KINDS);
export const EvidenceKindSchema = z.enum(EVIDENCE_KINDS);
export const ConfidenceLevelSchema = z.enum(CONFIDENCE_LEVELS);
export const ExplorerModeSchema = z.enum(EXPLORER_MODES);

export type NodeKind = z.infer<typeof NodeKindSchema>;
export type EdgeKind = z.infer<typeof EdgeKindSchema>;
export type EvidenceKind = z.infer<typeof EvidenceKindSchema>;
export type ConfidenceLevel = z.infer<typeof ConfidenceLevelSchema>;
export type ExplorerMode = z.infer<typeof ExplorerModeSchema>;

export const GraphEvidenceSchema = z.object({
  provider: z.string().min(1),
  kind: EvidenceKindSchema,
  file: z.string().optional(),
  startLine: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
  description: z.string().min(1),
});

export type GraphEvidence = z.infer<typeof GraphEvidenceSchema>;

export const GraphNodeSchema = z.object({
  id: z.string().min(1),
  kind: NodeKindSchema,
  label: z.string().min(1),
  file: z.string().optional(),
  startLine: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
  metadata: z.record(z.string(), z.unknown()),
  evidence: z.array(GraphEvidenceSchema),
});

export type GraphNode = z.infer<typeof GraphNodeSchema>;

export const GraphEdgeSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  target: z.string().min(1),
  kind: EdgeKindSchema,
  confidence: ConfidenceLevelSchema,
  evidence: z.array(GraphEvidenceSchema),
});

export type GraphEdge = z.infer<typeof GraphEdgeSchema>;

function checkLineSpan(s: number | undefined, e: number | undefined, label: string, ctx: z.RefinementCtx): void {
  if (s !== undefined && e !== undefined && s > e) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Invalid line range on ${label}` });
  }
}

export const FeatureGraphSchema = z.object({
  repository: z.string().min(1),
  revision: z.string().min(1),
  query: z.string().min(1),
  nodes: z.array(GraphNodeSchema),
  edges: z.array(GraphEdgeSchema),
  generatedAt: z.string().min(1),
  providers: z.array(z.string()),
}).superRefine((graph, ctx) => {
  const nodeIds = new Set<string>();
  for (const n of graph.nodes) {
    if (nodeIds.has(n.id)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Duplicate node ID: ${n.id}` });
    nodeIds.add(n.id);
    checkLineSpan(n.startLine, n.endLine, n.id, ctx);
    for (const ev of n.evidence) checkLineSpan(ev.startLine, ev.endLine, n.id, ctx);
  }
  const edgeIds = new Set<string>();
  for (const e of graph.edges) {
    if (edgeIds.has(e.id)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Duplicate edge ID: ${e.id}` });
    edgeIds.add(e.id);
    if (!nodeIds.has(e.source) || !nodeIds.has(e.target)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Dangling edge ${e.id}` });
    }
  }
});

export type FeatureGraph = z.infer<typeof FeatureGraphSchema>;

export interface SequenceStep {
  order: number;
  edgeId: string;
  fromNodeId: string;
  fromLabel: string;
  toNodeId: string;
  toLabel: string;
  edgeKind: EdgeKind;
  confidence: ConfidenceLevel;
  description: string;
}

export interface ImpactReport {
  focusNodeId: string;
  directCallers: GraphNode[];
  transitiveCallers: GraphNode[];
  dataDependents?: GraphNode[];
  relatedTests: GraphNode[];
  graph: FeatureGraph;
}
