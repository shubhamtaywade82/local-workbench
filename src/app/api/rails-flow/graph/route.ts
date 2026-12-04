import { z } from "zod";
import { guardRailsFlowRequest } from "@/lib/rails-flow/guard";
import { ExplorerModeSchema } from "@/lib/rails-flow/schema";
import { RepoValidationError, getRailsFlowService } from "@/lib/rails-flow/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const QuerySchema = z.object({
  repoId: z.string().min(1),
  q: z.string().default("secret"),
  mode: ExplorerModeSchema.default("feature_flow"),
  focus: z.string().optional(),
  refresh: z.string().optional(),
});

export async function GET(req: Request): Promise<Response> {
  const denied = guardRailsFlowRequest(req);
  if (denied) return denied;

  const url = new URL(req.url);
  const parsed = QuerySchema.safeParse({
    repoId: url.searchParams.get("repoId"),
    q: url.searchParams.get("q") ?? undefined,
    mode: url.searchParams.get("mode") ?? undefined,
    focus: url.searchParams.get("focus") ?? undefined,
    refresh: url.searchParams.get("refresh") ?? undefined,
  });
  if (!parsed.success) {
    return Response.json({ error: parsed.error.message }, { status: 400 });
  }

  try {
    const result = await getRailsFlowService().exploreGraph({
      repoId: parsed.data.repoId,
      query: parsed.data.q,
      mode: parsed.data.mode,
      focusNodeId: parsed.data.focus,
      refresh: parsed.data.refresh === "1",
    });
    return Response.json(result);
  } catch (err) {
    if (err instanceof RepoValidationError) {
      return Response.json({ error: err.message }, { status: 404 });
    }
    throw err;
  }
}
