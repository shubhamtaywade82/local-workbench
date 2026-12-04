"use client";

import { useState } from "react";
import { Code2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { FeatureGraph, GraphEdge, GraphNode } from "@/lib/rails-flow/schema";
import type { SourcePayload } from "./client";

interface InspectorProps {
  graph: FeatureGraph | null;
  selectedNode: GraphNode | null;
  selectedEdge: GraphEdge | null;
  source: SourcePayload | null;
  sourceError: string | null;
  onOpenInMonaco: (node: GraphNode) => void;
  onFocusImpact: (nodeId: string) => void;
  onSelectNodeId: (nodeId: string) => void;
}

export function RailsInspector({
  graph,
  selectedNode,
  selectedEdge,
  source,
  sourceError,
  onOpenInMonaco,
  onFocusImpact,
  onSelectNodeId,
}: InspectorProps) {
  const [tab, setTab] = useState<"source" | "relationships" | "evidence">("source");

  if (!selectedNode && !selectedEdge) {
    return (
      <div className="border-t bg-card p-3 text-xs text-muted-foreground">
        Select a node or edge to inspect source, relationships, and evidence.
      </div>
    );
  }

  const incoming = selectedNode ? (graph?.edges.filter((e) => e.target === selectedNode.id) ?? []) : [];
  const outgoing = selectedNode ? (graph?.edges.filter((e) => e.source === selectedNode.id) ?? []) : [];
  const evidence = selectedNode ? selectedNode.evidence : (selectedEdge?.evidence ?? []);

  return (
    <div className="flex max-h-64 flex-col border-t bg-card text-xs">
      <div className="flex items-center justify-between gap-2 border-b px-3 py-1.5">
        <div className="min-w-0 truncate">
          <span className="mr-2 rounded bg-muted px-1.5 py-0.5 text-[10px] uppercase">
            {selectedNode ? selectedNode.kind : selectedEdge?.kind}
          </span>
          <strong className="truncate">
            {selectedNode ? selectedNode.label : `${selectedEdge?.source} → ${selectedEdge?.target}`}
          </strong>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {selectedNode?.file && (
            <Button variant="secondary" size="sm" className="h-6 gap-1 px-2 text-[11px]" onClick={() => onOpenInMonaco(selectedNode)}>
              <Code2 className="h-3 w-3" /> Open in Monaco
            </Button>
          )}
          {selectedNode && (
            <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={() => onFocusImpact(selectedNode.id)}>
              Impact
            </Button>
          )}
        </div>
      </div>

      <div className="flex gap-1 border-b px-3 py-1">
        {(["source", "relationships", "evidence"] as const).map((t) => (
          <button
            key={t}
            type="button"
            className={`rounded px-2 py-0.5 capitalize ${tab === t ? "bg-primary/15 text-primary" : "text-muted-foreground"}`}
            onClick={() => setTab(t)}
          >
            {t}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-3">
        {tab === "source" && (
          sourceError ? (
            <div className="text-destructive">{sourceError}</div>
          ) : source ? (
            <pre className="overflow-x-auto font-mono text-[11px] leading-relaxed">
              {source.lines.map((l) => (
                <div key={l.number}>
                  <span className="mr-3 inline-block w-7 text-right text-muted-foreground">{l.number}</span>
                  <span>{l.content}</span>
                </div>
              ))}
            </pre>
          ) : (
            <div className="text-muted-foreground">No source slice attached.</div>
          )
        )}
        {tab === "relationships" && (
          <div className="flex flex-wrap gap-1.5">
            {incoming.map((e) => (
              <button key={e.id} type="button" className="rounded border px-2 py-0.5 hover:bg-muted" onClick={() => onSelectNodeId(e.source)}>
                {e.kind} ← {e.source}
              </button>
            ))}
            {outgoing.map((e) => (
              <button key={e.id} type="button" className="rounded border px-2 py-0.5 hover:bg-muted" onClick={() => onSelectNodeId(e.target)}>
                {e.kind} → {e.target}
              </button>
            ))}
          </div>
        )}
        {tab === "evidence" && (
          <ul className="space-y-1">
            {evidence.map((ev, i) => (
              <li key={i} className="rounded border p-1.5">
                <strong>{ev.provider} · {ev.kind}</strong> — {ev.description}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
