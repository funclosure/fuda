// Who may talk to the page's server. One check ahead of everything. The server
// listens on 127.0.0.1 only; this decides which of the requests that arrive there it serves.
//
// - Host: this Mac's loopback names on our port, its Tailscale serve names that lead to our port (asked again each
//   minute), and any allowed with FUDA_HOSTS. So a website that points its own name at 127.0.0.1 gets nothing.
// - Origin, when there is one: one of those exactly. Sec-Fetch-Site from elsewhere: only a plain visit to the page.
// - GET and HEAD read; POST changes, and must be JSON, which another site can't send without asking first.
import { existsSync } from "node:fs";

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];
const tailscaleAt = () => Bun.which("tailscale") ?? ["/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale"].find((p) => existsSync(p)) ?? null;

/** the names Tailscale serves our port under, from `tailscale serve status --json`: "mac.example.ts.net:443" */
export function servedNames(status: any, port: number): string[] {
  return Object.entries<any>(status?.Web ?? {}).filter(([, web]) => Object.values<any>(web?.Handlers ?? {}).some((h) => {
    try { const u = new URL(String(h?.Proxy ?? "")); return LOOPBACK.includes(u.hostname) && Number(u.port || 80) === port; } catch { return false; }
  })).map(([name]) => name.toLowerCase());
}

export function makeGuard(port: number, extra = (process.env.FUDA_HOSTS ?? "").split(","), tailscale = tailscaleAt()) {
  const allowed = extra.map((h) => h.trim().toLowerCase()).filter(Boolean);
  let served: string[] = [], asked = 0;
  async function ask() {
    if (!tailscale || Date.now() - asked < 60_000) return;
    asked = Date.now();
    try {
      const p = Bun.spawn([tailscale, "serve", "status", "--json"], { stdout: "pipe", stderr: "ignore", stdin: "ignore", timeout: 4000 });
      const said = await new Response(p.stdout).text();
      served = (await p.exited) === 0 ? servedNames(JSON.parse(said || "{}"), port) : [];
    } catch { served = []; }                 // (no answer: no names)
  }
  const isLoopback = (host: string) => LOOPBACK.some((n) => host === `${n}:${port}`);
  const isServed = (host: string) => served.some((n) => host === n || host === n.replace(/:443$/, ""));
  const no = (why: string, status = 403) => Response.json({ error: why }, { status });

  /** null: serve it; else the answer that refuses it */
  return async function guard(req: Request): Promise<Response | null> {
    const host = (req.headers.get("host") ?? "").toLowerCase(), origin = req.headers.get("origin"), url = new URL(req.url);
    if (!isLoopback(host)) await ask();
    if (!isLoopback(host) && !isServed(host) && !allowed.includes(host)) return no(`Fuda doesn't answer for "${host.slice(0, 80)}". If it's yours, start it with FUDA_HOSTS=${host.slice(0, 80)}`);
    if (origin !== null) {
      const from = URL.canParse(origin) ? new URL(origin) : null, ok = from && from.host.toLowerCase() === host
        && (from.protocol === "https:" || (from.protocol === "http:" && !isServed(host)));
      if (!ok) return no("Fuda answers only its own page.");
    }
    if (["cross-site", "same-site"].includes(req.headers.get("sec-fetch-site") ?? "")) {
      const visit = req.method === "GET" && url.pathname === "/" && req.headers.get("sec-fetch-mode") === "navigate" && req.headers.get("sec-fetch-dest") === "document";
      if (!visit) return no("Fuda answers only its own page.");
    }
    if (req.method === "GET" || req.method === "HEAD") return null;
    if (req.method !== "POST") return no("GET or POST only", 405);
    return (req.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase() === "application/json" ? null : no("send JSON", 415);
  };
}
