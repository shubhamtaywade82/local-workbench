# FEAT-001: Native Rails Flow Explorer Integration

## Overview
Integrate `rails-flow-explorer` natively into `local-workbench` so developers can scan a local directory (such as `~/projects`) for Rails applications, explore routes, controllers, services, models, tables, jobs, and tests across five visual modes (`Feature Flow`, `Call Graph`, `Sequence View`, `Data Flow`, `Impact Analysis`), inspect evidence, and jump directly to any symbol's line range in `local-workbench`'s Monaco Editor.

## Problem
Currently, `local-workbench` supports document editing and Archify diagrams, while `rails-flow-explorer` runs as a separate Vite/Fastify app with its own read-only source viewer and manual path input. Integrating `rails-flow-explorer`'s core packages directly into `local-workbench` adds directory-based Rails project discovery, unified graph exploration, and live Monaco jump-to-line navigation inside one workbench.

## Scope

### In Scope
- Reuse `@rails-flow-explorer/graph-core` and `@rails-flow-explorer/mcp-adapters` inside `local-workbench` (`file:` links or compiled workspace packages) plus `@xyflow/react` and `@dagrejs/dagre`.
- Directory scanner (`src/lib/rails-flow/scanner.ts`) that expands `~/`, bounds depth (`maxDepth = 3`), skips ignored directories (`node_modules`, `.git`, `vendor`, `tmp`, `dist`, `storage`), and lists discovered Rails applications (`config/routes.rb` + `Gemfile`) with branch/revision info.
- Guarded Next.js App Router endpoints under `src/app/api/rails-flow/` (`repos`, `graph`, `source`, `path`) enforcing localhost Host/Origin/`X-Workbench-FS: 1` header checks, `fs.realpath` containment, secret-file blocking (`.env*`, `*.key`, `*.pem`, `config/credentials*`), and `node:sqlite` caching.
- Ruby/ERB language adapter (`rubyAdapter`) in `src/documents/adapters/code/code.ts` and `revealRange(startLine, endLine?)` in `editor-bridge.ts` / `editor-pane.tsx`.
- `src/features/rails-flow/` workbench UI integrated into `workbench-header.tsx`, `workbench-shell.tsx`, and `store.ts` with 1-click "Open in Monaco" jump-to-line navigation.

### Out of Scope
- `ruby-console-mcp` or arbitrary Ruby execution.
- Remote hosting, multi-user authentication, or modifying target Rails files from the graph canvas.
- OpenTelemetry / AppMap runtime execution tracing.

## Acceptance Criteria
- **ACC-001**: `src/lib/rails-flow/scanner.ts` safely scans a target directory (expanding `~/`, rejecting `/`, bounding depth) and lists discovered Rails applications alongside `node:sqlite` caching and `fs.realpath`-contained secret-blocking source reads.
- **ACC-002**: `/api/rails-flow/*` routes enforce Host/Origin/`X-Workbench-FS: 1` guards, reject traversal and `.env` reads with HTTP `403`, and serve normalized `FeatureGraph` and shortest-path responses.
- **ACC-003**: `local-workbench` supports `.rb`/`.erb` files in `documentRegistry` and exposes `revealRange(startLine, endLine?)` via `editor-bridge.ts` and `editor-pane.tsx`.
- **ACC-004**: `RailsFlowPanel` renders inside `local-workbench`, discovers Rails projects in a scanned folder, renders all 5 modes, triggers `Open in Monaco` with line reveal, and passes `bun test src`, `bun run lint`, `bun x tsc --noEmit`, and `bun run build`.
