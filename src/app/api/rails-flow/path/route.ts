import { z } from "zod";
import { guardRailsFlowRequest } from "@/lib/rails-flow/guard";
import { getRailsFlowService } from "@/lib/rails-flow/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PathQuerySchema = z.object({
  repoId: z.string().min(1),
  q: z.string().min(1),
  source: z.string().min(1),
  target: z.string().min(1),
});

export async function GET(req: Request): Promise<Response> {
  const denied = guardRailsFlowRequest(req);
  if (denied) return denied;

  const url = new URL(req.url);
  const parsed = PathQuerySchema.safeParse({
    repoId: url.searchParams.get("repoId"),
    q: url.searchParams.get("q"),
    source: url.searchParams.get("source"),
    target: url.searchParams.get("target"),
  });
  if (!parsed.success) {
    return Response.json({ error: parsed.error.message }, { status: 400 });
  }
  const path = await getRailsFlowService().findPath(parsed.data.repoId, parsed.data.q, parsed.data.source, parsed.data.target);
  return Response.json({ path });
}

export async function POST(req: Request): Promise<Response> {
  const denied = guardRailsFlowRequest(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as { repoId?: string } | null;
  if (!body?.repoId) return Response.json({ error: "repoId required" }, { status: 400 });
  const updated = await getRailsFlowService().reindexRepo(body.repoId);
  return Response.json({ status: "invalidated", repoId: body.repoId, revision: updated?.revision });
}
