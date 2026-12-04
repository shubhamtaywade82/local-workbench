import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { GET as getRepos, POST as postRepo } from "./repos/route";
import { GET as getSource } from "./source/route";

function makeReq(url: string, init: RequestInit & { headers?: Record<string, string> } = {}): Request {
  return new Request(url, {
    ...init,
    headers: {
      host: "localhost:3000",
      "x-workbench-fs": "1",
      ...init.headers,
    },
  });
}

describe("/api/rails-flow routes", () => {
  let tmpDir: string;
  let railsApp: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "lw-rf-api-"));
    process.env.RAILS_FLOW_DB_PATH = path.join(tmpDir, "test.db");
    railsApp = path.join(tmpDir, "demo_rails");
    await mkdir(path.join(railsApp, "config"), { recursive: true });
    await mkdir(path.join(railsApp, "app/models"), { recursive: true });
    await writeFile(path.join(railsApp, "Gemfile"), 'source "https://rubygems.org"\n');
    await writeFile(path.join(railsApp, "config/routes.rb"), "Rails.application.routes.draw {}\n");
    await writeFile(path.join(railsApp, "app/models/order.rb"), "class Order < ApplicationRecord\nend\n");
    await writeFile(path.join(railsApp, ".env"), "API_KEY=secret\n");
  });

  afterEach(async () => {
    delete process.env.RAILS_FLOW_DB_PATH;
    await rm(tmpDir, { recursive: true, force: true });
  });

  it("rejects requests without X-Workbench-FS header or disallowed host", async () => {
    const noHeader = new Request(`http://localhost:3000/api/rails-flow/repos?scanDir=${tmpDir}`, {
      headers: { host: "localhost:3000" },
    });
    expect((await getRepos(noHeader)).status).toBe(403);

    const badHost = new Request(`http://evil.example/api/rails-flow/repos?scanDir=${tmpDir}`, {
      headers: { host: "evil.example", "x-workbench-fs": "1" },
    });
    expect((await getRepos(badHost)).status).toBe(403);
  });

  it("discovers Rails projects in scanDir, registers one, and blocks secret file reads", async () => {
    const scanRes = await getRepos(makeReq(`http://localhost:3000/api/rails-flow/repos?scanDir=${encodeURIComponent(tmpDir)}`));
    expect(scanRes.status).toBe(200);
    const scanBody = (await scanRes.json()) as { discovered: Array<{ name: string; path: string }> };
    expect(scanBody.discovered.some((d) => d.name === "demo_rails")).toBe(true);

    const regRes = await postRepo(
      makeReq("http://localhost:3000/api/rails-flow/repos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: railsApp }),
      })
    );
    expect(regRes.status).toBe(201);
    const repo = (await regRes.json()) as { id: string; name: string };
    expect(repo.name).toBe("demo_rails");

    const okSrc = await getSource(
      makeReq(`http://localhost:3000/api/rails-flow/source?repoId=${repo.id}&file=app/models/order.rb&startLine=1&endLine=2`)
    );
    expect(okSrc.status).toBe(200);
    expect(((await okSrc.json()) as { lines: unknown[] }).lines).toHaveLength(2);

    const blockedSrc = await getSource(
      makeReq(`http://localhost:3000/api/rails-flow/source?repoId=${repo.id}&file=.env`)
    );
    expect(blockedSrc.status).toBe(403);
  });
});
