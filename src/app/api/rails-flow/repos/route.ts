import { z } from "zod";
import { guardRailsFlowRequest } from "@/lib/rails-flow/guard";
import { ScanDirectoryError } from "@/lib/rails-flow/scanner";
import { RepoValidationError, getRailsFlowService } from "@/lib/rails-flow/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RegisterSchema = z.object({
  path: z.string().min(1),
  name: z.string().optional(),
});

export async function GET(req: Request): Promise<Response> {
  const denied = guardRailsFlowRequest(req);
  if (denied) return denied;

  const service = getRailsFlowService();
  const url = new URL(req.url);
  const scanDir = url.searchParams.get("scanDir") ?? process.env.RFE_SCAN_ROOTS;

  if (!scanDir) {
    return Response.json({ repos: service.listRepos(), discovered: [] });
  }

  try {
    const discovered = await service.discover(scanDir);
    return Response.json({ repos: service.listRepos(), discovered });
  } catch (err) {
    if (err instanceof ScanDirectoryError) {
      return Response.json({ error: err.message }, { status: err.statusCode });
    }
    throw err;
  }
}

export async function POST(req: Request): Promise<Response> {
  const denied = guardRailsFlowRequest(req);
  if (denied) return denied;

  const body = RegisterSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    return Response.json({ error: body.error.message }, { status: 400 });
  }

  try {
    const record = await getRailsFlowService().registerRepo(body.data.path, body.data.name);
    return Response.json(record, { status: 201 });
  } catch (err) {
    if (err instanceof RepoValidationError) {
      return Response.json({ error: err.message }, { status: 400 });
    }
    throw err;
  }
}
