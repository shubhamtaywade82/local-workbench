const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function hostWithoutPort(host: string): string {
  const h = host.trim().toLowerCase();
  if (h.startsWith("[")) return h.slice(0, h.indexOf("]") + 1);
  return h.split(":")[0] ?? "";
}

/** Enforce localhost Host, Origin, Sec-Fetch-Site, and X-Workbench-FS header checks. */
export function guardRailsFlowRequest(req: Request): Response | null {
  const extraHosts = (process.env.WORKSPACE_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  const allowedHosts = new Set([...LOCAL_HOSTS, ...extraHosts]);

  const host = req.headers.get("host");
  if (!host || !allowedHosts.has(hostWithoutPort(host))) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }
  if (req.headers.get("sec-fetch-site") === "cross-site") {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }
  const origin = req.headers.get("origin");
  if (origin !== null) {
    try {
      if (new URL(origin).host.toLowerCase() !== host.trim().toLowerCase()) {
        return Response.json({ error: "Forbidden" }, { status: 403 });
      }
    } catch {
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }
  }
  if (req.headers.get("x-workbench-fs") !== "1") {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }
  return null;
}
