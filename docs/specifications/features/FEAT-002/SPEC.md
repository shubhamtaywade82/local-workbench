# FEAT-002: Rails Flow Hardening and Trust Sync

## Overview
Synchronize the correctness, snapshot freshness, parser fidelity, source-access limits, and race-condition protections from `rails-flow-explorer` (`FEAT-005` and `FEAT-006`) into `local-workbench`'s embedded Rails Flow modules (`src/lib/rails-flow/`, `src/app/api/rails-flow/`, `src/features/rails-flow/`).

## Problem
Currently `local-workbench`'s `src/lib/rails-flow/` modules still exhibit early review gaps:
1. `computeImpact()` walks all incoming edge kinds as callers, and `buildSequenceSteps()` mixes schema associations (`belongs_to`, `has_many`, `depends_on`) with control-flow steps.
2. `FeatureGraphSchema` lacks `has_one` and integrity `superRefine` invariants; `mergeFeatureGraphs` does not deduplicate evidence or order confidence (`observed > explicit > inferred`).
3. `mcpAdapter.ts` maps `has_one` to `has_many`, drops namespaced constants (`Billing::Invoice`), ignores `isError`/timeouts, and fails completely on optional tool errors.
4. `readRepositorySource()` lacks byte/line caps, binary/directory rejection, and extended secret paths; `reindexRepo()` / `exploreGraph()` do not refresh Git HEAD + dirty working-tree state.
5. `RailsFlowPanel` has no `AbortController` / request generation guard and labels static flow as "Sequence View" without clarifying inferred status.

## Scope

### In Scope
- Update `schema.ts`, `traversal.ts`, `source.ts`, `service.ts`, `mcpAdapter.ts`, and `path/route.ts` with hardened schema integrity, impact/sequence semantics, Git dirty-tree snapshot fingerprinting, source limits, and resilient MCP parsing.
- Update `src/features/rails-flow/client.ts` and `rails-flow-panel.tsx` with `AbortController` + request generation guards and `Inferred Flow (Static)` clarity, plus matching unit and UI tests.

### Out of Scope
- Changing unrelated document adapters or workbench core stores.

## Acceptance Criteria
- **ACC-001**: `computeImpact()` isolates invocation callers from `dataDependents`, `buildSequenceSteps()` includes only `routes_to`/`calls`/`enqueues`, `FeatureGraphSchema` enforces uniqueness/endpoint/line-range integrity, `readRepositorySource()` enforces bounds/binary/secret checks, `reindexRepo()` refreshes Git dirty fingerprints, and `mcpAdapter` preserves `has_one`/namespaces/callbacks with error/timeout safety.
- **ACC-002**: `RailsFlowPanel` cancels superseded requests with `AbortController`/generation checks and labels sequence mode as inferred static flow, with `bun test src`, `bun run lint`, `bun x tsc --noEmit`, and Next build passing.
