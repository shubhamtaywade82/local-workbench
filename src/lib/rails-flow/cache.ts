import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { FeatureGraph } from "./schema";

export interface RepoRecord {
  id: string;
  name: string;
  path: string;
  branch: string;
  revision: string;
  updatedAt: string;
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS repositories (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    branch TEXT NOT NULL,
    revision TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS graphs (
    repo_id TEXT NOT NULL,
    query TEXT NOT NULL,
    revision TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (repo_id, query, revision)
  );
`;

export class CacheStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(SCHEMA_SQL);
  }

  listRepos(): RepoRecord[] {
    const rows = this.db
      .prepare("SELECT id, name, path, branch, revision, updated_at FROM repositories ORDER BY updated_at DESC")
      .all() as Array<Record<string, string>>;
    return rows.map((row) => ({
      id: row.id!, name: row.name!, path: row.path!,
      branch: row.branch!, revision: row.revision!, updatedAt: row.updated_at!,
    }));
  }

  getRepo(id: string): RepoRecord | undefined {
    const row = this.db
      .prepare("SELECT id, name, path, branch, revision, updated_at FROM repositories WHERE id = ?")
      .get(id) as Record<string, string> | undefined;
    if (!row) return undefined;
    return {
      id: row.id!, name: row.name!, path: row.path!,
      branch: row.branch!, revision: row.revision!, updatedAt: row.updated_at!,
    };
  }

  upsertRepo(repo: RepoRecord): void {
    this.db
      .prepare(
        `INSERT INTO repositories (id, name, path, branch, revision, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET
           name = excluded.name, branch = excluded.branch,
           revision = excluded.revision, updated_at = excluded.updated_at`
      )
      .run(repo.id, repo.name, repo.path, repo.branch, repo.revision, repo.updatedAt);
  }

  getGraph(repoId: string, query: string, revision: string): FeatureGraph | undefined {
    const row = this.db
      .prepare("SELECT payload_json FROM graphs WHERE repo_id = ? AND query = ? AND revision = ?")
      .get(repoId, query, revision) as { payload_json: string } | undefined;
    return row ? (JSON.parse(row.payload_json) as FeatureGraph) : undefined;
  }

  saveGraph(repoId: string, graph: FeatureGraph): void {
    this.db
      .prepare(
        `INSERT INTO graphs (repo_id, query, revision, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(repo_id, query, revision) DO UPDATE SET
           payload_json = excluded.payload_json, created_at = excluded.created_at`
      )
      .run(repoId, graph.query, graph.revision, JSON.stringify(graph), new Date().toISOString());
  }

  invalidateRepo(repoId: string): void {
    this.db.prepare("DELETE FROM graphs WHERE repo_id = ?").run(repoId);
  }

  close(): void {
    this.db.close();
  }
}
