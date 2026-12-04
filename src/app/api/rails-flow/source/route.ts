import { z } from "zod";
import { guardRailsFlowRequest } from "@/lib/rails-flow/guard";
import { getRailsFlowService } from "@/lib/rails-flow/service";
import { SourceAccessError, readRepositorySource } from "@/lib/rails-flow/source";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SourceQuerySchema = z.object({
  repoId: z.string().min(1),
  file: z.string().min(1),
  startLine: z.coerce.number().int().positive().optional(),
  endLine: z.coerce.number().int().positive().optional(),
});

export async function GET(req: Request): Promise<Response> {
  const denied = guardRailsFlowRequest(req);
  if (denied) return denied;

  const url = new URL(req.url);
  const parsed = SourceQuerySchema.safeParse({
    repoId: url.searchParams.get("repoId"),
    file: url.searchParams.get("file"),
    startLine: url.searchParams.get("startLine") ?? undefined,
    endLine: url.searchParams.get("endLine") ?? undefined,
  });
  if (!parsed.success) {
    return Response.json({ error: parsed.error.message }, { status: 400 });
  }

  const repo = getRailsFlowService().getRepo(parsed.data.repoId);
  if (!repo) return Response.json({ error: "Repository not found" }, { status: 404 });

  try {
    const slice = await readRepositorySource(repo.path, parsed.data.file, parsed.data.startLine, parsed.data.endLine);
    return Response.json(slice);
  } catch (err) {
    if (err instanceof SourceAccessError) {
      return Response.json({ error: err.message }, { status: err.statusCode });
    }
    throw err;
  }
}
