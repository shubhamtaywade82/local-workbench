import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { CacheStore } from "./cache";
import { ScanDirectoryError, discoverRailsProjects, resolveScanRoot } from "./scanner";
import { RailsFlowService } from "./service";
import { SourceAccessError, readRepositorySource } from "./source";
import { buildSequenceSteps, computeImpact, findShortestPath, mergeFeatureGraphs, sliceByMode } from "./traversal";
import { FeatureGraphSchema, type FeatureGraph } from "./schema";

const execFileAsync = promisify(execFile);

function makeGraph(): FeatureGraph {
  return {
    repository: "/repos/sample",
    revision: "abc1234",
    query: "secret",
    generatedAt: "2026-12-04T00:00:00.000Z",
    providers: ["rails-ai-context"],
    nodes: [
      { id: "route:POST:/secrets", kind: "route", label: "POST /secrets", metadata: {}, evidence: [] },
      { id: "service:WriteSecret", kind: "service", label: "WriteSecret", metadata: {}, evidence: [] },
      { id: "model:Secret", kind: "model", label: "Secret", metadata: {}, evidence: [] },
      { id: "test:spec/secret_spec.rb", kind: "test", label: "spec/secret_spec.rb", metadata: {}, evidence: [] },
    ],
    edges: [
      { id: "e1", source: "route:POST:/secrets", target: "service:WriteSecret", kind: "calls", confidence: "inferred", evidence: [] },
      { id: "e2", source: "service:WriteSecret", target: "model:Secret", kind: "writes", confidence: "inferred", evidence: [] },
      { id: "e3", source: "service:WriteSecret", target: "test:spec/secret_spec.rb", kind: "tested_by", confidence: "inferred", evidence: [] },
    ],
  };
}

describe("rails-flow core services", () => {
  let tmpRoot: string;

  beforeEach(async () => {
    tmpRoot = await mkdtemp(path.join(os.tmpdir(), "lw-rf-test-"));
  });

  afterEach(async () => {
    await rm(tmpRoot, { recursive: true, force: true });
  });

  it("discovers Rails projects in a scanned directory and refuses filesystem root", async () => {
    const appA = path.join(tmpRoot, "nested", "orders_api");
    const appB = path.join(tmpRoot, "billing_app");
    const nodeIgnored = path.join(tmpRoot, "node_modules", "fake_rails");
    const plainDir = path.join(tmpRoot, "notes");

    for (const dir of [appA, appB, nodeIgnored]) {
      await mkdir(path.join(dir, "config"), { recursive: true });
      await writeFile(path.join(dir, "Gemfile"), 'source "https://rubygems.org"\n');
      await writeFile(path.join(dir, "config/routes.rb"), "Rails.application.routes.draw {}\n");
    }
    await mkdir(plainDir, { recursive: true });

    const homeResolved = await resolveScanRoot("~");
    expect(homeResolved).toBe(os.homedir());
    await expect(resolveScanRoot("/")).rejects.toThrow(ScanDirectoryError);

    const discovered = await discoverRailsProjects(tmpRoot, new Set([appB]));
    expect(discovered.map((d) => d.name).sort()).toEqual(["billing_app", "orders_api"]);
    expect(discovered.find((d) => d.name === "billing_app")?.alreadyRegistered).toBe(true);
    expect(discovered.find((d) => d.name === "orders_api")?.alreadyRegistered).toBe(false);
  });

  it("blocks secrets, relative traversal, and symlink escapes in readRepositorySource", async () => {
    const repoDir = path.join(tmpRoot, "vault");
    const outside = path.join(tmpRoot, "outside");
    await mkdir(path.join(repoDir, "app/services"), { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(repoDir, "app/services/s.rb"), "class S\nend\n");
    await writeFile(path.join(repoDir, ".env"), "SECRET=1\n");
    await writeFile(path.join(outside, "leak.txt"), "nope\n");
    await symlink(path.join(outside, "leak.txt"), path.join(repoDir, "escape.rb"));

    const ok = await readRepositorySource(repoDir, "app/services/s.rb", 1, 2);
    expect(ok.lines).toHaveLength(2);
    await expect(readRepositorySource(repoDir, ".env")).rejects.toThrow(SourceAccessError);
    await expect(readRepositorySource(repoDir, "../outside/leak.txt")).rejects.toThrow(SourceAccessError);
    await expect(readRepositorySource(repoDir, "escape.rb")).rejects.toThrow(SourceAccessError);

    await writeFile(path.join(repoDir, ".envrc"), "TOKEN=x\n");
    await writeFile(path.join(repoDir, "app/services/blob.bin"), Buffer.from([0x61, 0x00, 0x62]));
    await writeFile(path.join(repoDir, "app/services/huge.rb"), "x".repeat(600 * 1024));
    await writeFile(path.join(repoDir, "app/services/long.rb"), Array.from({ length: 450 }, (_, i) => `# ${i}`).join("\n"));

    await expect(readRepositorySource(repoDir, ".envrc")).rejects.toThrow(SourceAccessError);
    await expect(readRepositorySource(repoDir, "app/services")).rejects.toThrow(SourceAccessError);
    await expect(readRepositorySource(repoDir, "app/services/blob.bin")).rejects.toThrow(SourceAccessError);
    await expect(readRepositorySource(repoDir, "app/services/huge.rb")).rejects.toThrow(SourceAccessError);
    expect((await readRepositorySource(repoDir, "app/services/long.rb", 1, 450)).lines.length).toBeLessThanOrEqual(400);
  });

  it("enforces schema integrity, invocation-only impact, flow-only sequence, and dirty git reindex", async () => {
    const cache = new CacheStore(path.join(tmpRoot, "cache.db"));
    const g = makeGraph();
    cache.upsertRepo({ id: "r1", name: "sample", path: "/repos/sample", branch: "main", revision: "abc1234", updatedAt: "now" });
    cache.saveGraph("r1", g);
    expect(cache.getGraph("r1", "secret", "abc1234")?.nodes).toHaveLength(4);

    expect(sliceByMode(g, "data_flow").nodes.map((n) => n.id)).toEqual(["service:WriteSecret", "model:Secret"]);
    expect(findShortestPath(g, "route:POST:/secrets", "model:Secret")).toEqual(["route:POST:/secrets", "service:WriteSecret", "model:Secret"]);
    expect(buildSequenceSteps(g, "route:POST:/secrets").map((s) => s.edgeId)).toEqual(["e1"]);

    const svcImpact = computeImpact(g, "service:WriteSecret");
    expect(svcImpact.directCallers.map((n) => n.id)).toEqual(["route:POST:/secrets"]);
    expect(svcImpact.dataDependents?.map((n) => n.id)).toEqual(["model:Secret"]);
    expect(svcImpact.relatedTests.map((n) => n.id)).toEqual(["test:spec/secret_spec.rb"]);

    const modelImpact = computeImpact(g, "model:Secret");
    expect(modelImpact.directCallers).toEqual([]);
    expect(modelImpact.dataDependents?.map((n) => n.id)).toEqual(["service:WriteSecret"]);

    expect(() => FeatureGraphSchema.parse({ ...g, edges: [{ ...g.edges[0]!, target: "missing:Node" }] })).toThrow();
    const gObserved: FeatureGraph = {
      ...g,
      providers: ["runtime"],
      edges: [{ ...g.edges[0]!, confidence: "observed", evidence: [{ provider: "rails-ai-context", kind: "static_analysis", description: "dup" }] }],
    };
    const merged = mergeFeatureGraphs([
      { ...g, edges: [{ ...g.edges[0]!, evidence: [{ provider: "rails-ai-context", kind: "static_analysis", description: "dup" }] }] },
      gObserved,
    ]);
    expect(merged.edges[0]?.confidence).toBe("observed");
    expect(merged.edges[0]?.evidence).toHaveLength(1);

    const repoDir = path.join(tmpRoot, "git-app");
    await mkdir(path.join(repoDir, "config"), { recursive: true });
    await writeFile(path.join(repoDir, "config/routes.rb"), "Rails.application.routes.draw {}\n");
    await execFileAsync("git", ["init"], { cwd: repoDir });
    await execFileAsync("git", ["config", "user.email", `test${"@example.invalid"}`], { cwd: repoDir });
    await execFileAsync("git", ["config", "user.name", "T"], { cwd: repoDir });
    await execFileAsync("git", ["add", "config/routes.rb"], { cwd: repoDir });
    await execFileAsync("git", ["commit", "-m", "init"], { cwd: repoDir });

    const service = new RailsFlowService(cache, async ({ repository, revision, query }) => ({ ...makeGraph(), repository, revision, query }));
    const reg = await service.registerRepo(repoDir, "git-app");
    await writeFile(path.join(repoDir, "config/routes.rb"), "Rails.application.routes.draw { get '/x' }\n");
    const refreshed = await service.reindexRepo(reg.id);
    expect(refreshed?.revision).toContain("+dirty.");
    cache.close();
  });
});
