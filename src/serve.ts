// The page's server: the tickets as JSON, the changes, and a word to every open page when a ticket changes, whoever
// changed it. It listens on this Mac only; guard.ts decides what it answers.
import fs from "node:fs";
import { join } from "node:path";
import { find } from "./find.ts";
import { makeGuard } from "./guard.ts";
import { render } from "./markdown.ts";
import { onChange, type OnChange } from "./onchange.ts";
import { Store, type Unreadable } from "./store.ts";
import { clean, FudaError, LINKS, PRIORITIES, revOf, STATUSES, type Ticket } from "./ticket.ts";

const WEB = join(import.meta.dir, "../web");
const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
const HEADERS = {
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; manifest-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store",
};

class Conflict extends FudaError {}

/** what the list needs of a ticket */
const row = (t: Ticket) => ({
  id: t.id, title: t.title, status: t.status, priority: t.priority, project: t.project, labels: t.labels,
  created: t.created, updated: t.updated, closed: t.closed,
});

/** `onChange`: a command to run after a ticket changes; of `project` only, if that's given */
export async function serve(store: Store, o: { port: number; by: string; guard?: ReturnType<typeof makeGuard>; onChange?: string; project?: string; times?: Parameters<typeof onChange>[1] }) {
  const built = await Bun.build({ entrypoints: [join(WEB, "app.ts")], target: "browser" });
  const file = (name: string) => fs.readFileSync(join(WEB, name));
  const page: Record<string, [string | Buffer<ArrayBuffer>, string]> = {
    "/": [file("index.html"), "text/html; charset=utf-8"],
    "/app.js": [await built.outputs[0]!.text(), "text/javascript; charset=utf-8"],
    "/style.css": [file("style.css"), "text/css; charset=utf-8"],
    "/icon.svg": [file("icon.svg"), "image/svg+xml"],
    "/manifest.json": [file("manifest.json"), "application/manifest+json"],
  };
  for (const size of [180, 192, 512]) page[`/icon-${size}.png`] = [file(`icon-${size}.png`), "image/png"];

  let tickets = new Map<string, Ticket>(), unreadable: Unreadable[] = [];
  const open = new Set<ReadableStreamDefaultController<string>>();
  const tell = (what: object) => open.forEach((c) => { try { c.enqueue(`data: ${JSON.stringify(what)}\n\n`); } catch { open.delete(c); } });
  let after: OnChange | undefined;
  const ours = (t?: Ticket) => !!t && (!o.project || t.project.toLowerCase() === o.project.toLowerCase());
  /** reads the folder again, and tells the pages what's different */
  function look() {
    const now = store.all(), next = new Map(now.tickets.map((t) => [t.id, t]));
    const changed = now.tickets.filter((t) => !Bun.deepEquals(tickets.get(t.id), t)), gone = [...tickets.keys()].filter((id) => !next.has(id));
    const other = !Bun.deepEquals(unreadable, now.unreadable);
    // (a ticket that left the project, or is gone, was ours before)
    if ([...changed.map((t) => t.id), ...gone].some((id) => ours(tickets.get(id)) || ours(next.get(id)))) after?.changed();
    tickets = next; unreadable = now.unreadable;
    if (changed.length || gone.length || other) tell({ changed: changed.map(row), gone, unreadable });
  }
  look();
  let soon: Timer | undefined;
  const watcher = fs.watch(join(store.home, "tickets"), () => {
    soon ??= setTimeout(() => { soon = undefined; try { look(); } catch (e: any) { console.error(`fuda: ${e.message}`); } }, 30);
  });

  /** who to show. Linear signed every session's work with its one account, so what that account wrote is only "from Linear" */
  const who = (by: string) => [...tickets.values()].some((t) => t.linear && t.by === by) ? "from Linear" : by;
  const whole = (t: Ticket) => ({
    ...t, by: who(t.by), rev: revOf(t), backlinks: Store.backlinks(t.id, [...tickets.values()]), html: render(t.body), comments: t.comments.map((c) => ({ at: c.at, by: who(c.by), html: render(c.body) })),
  });
  const get = (id: unknown) => store.read(store.id(String(id)));
  const text = (v: unknown, what: string) => { if (typeof v !== "string") throw new FudaError(`${what} must be text`); return v; };

  const changes: Record<string, (q: any) => Ticket> = {
    "/api/new": (q) => store.create({ title: q.title, body: clean(text(q.body ?? "", "body")), status: q.status ?? "Backlog", priority: q.priority ?? "None", project: q.project ?? "", labels: q.labels ?? [] }, o.by),
    "/api/change": (q) => store.change(store.id(String(q.id)), o.by, (t) => {
      const did: string[] = [], was = t.status;
      for (const f of ["title", "status", "priority", "project", "labels"] as const) if (q[f] !== undefined) {
        // (`was`: what the page thinks is there. If something else is, it's a session's work, and the page must ask)
        if (q.was?.[f] !== undefined && t[f] !== q.was[f] && t[f] !== q[f]) throw new Conflict(`The ${f} changed since: it's “${t[f]}” now.`);
        (t as any)[f] = q[f]; did.push(f);
      }
      if (q.body !== undefined) {
        const body = clean(text(q.body, "body"));
        if (body !== t.body && t.body && q.rev !== revOf(t)) throw new Conflict("The description changed while you were writing.");
        t.body = body; did.push("body");
      }
      return did.join() === "status" ? `${was} → ${q.status}` : `edit: ${did.join(", ")}`;
    }).ticket,
    "/api/label": (q) => store.change(store.id(String(q.id)), o.by, (t) => {
      const label = text(q.label, "label");
      t.labels = q.on ? [...t.labels, label] : t.labels.filter((l) => l !== label);
      return `edit: ${q.on ? "label" : "unlabel"} ${label}`;
    }).ticket,
    "/api/comment": (q) => store.change(store.id(String(q.id)), o.by, (t) => {
      const body = clean(text(q.body, "comment"));
      if (!body) throw new FudaError("The comment is empty.");
      t.comments.push({ at: new Date().toISOString(), by: o.by, body });
      return "comment";
    }).ticket,
    "/api/link": (q) => { store.link(store.id(String(q.id)), text(q.kind, "kind"), store.id(String(q.to)), o.by, !!q.remove); return get(q.id); },
  };

  async function answer(req: Request): Promise<Response> {
    const url = new URL(req.url), path = url.pathname;
    if (req.method === "POST") {
      const change = changes[path];
      if (!change) return Response.json({ error: "there's nothing here" }, { status: 404 });
      const q = await req.json().catch(() => null);
      if (typeof q !== "object" || q === null) throw new FudaError("send a JSON object");
      store.warnings = [];
      const t = change(q);
      look();                                     // (so the answer, and what the pages hear, are never behind)
      return Response.json({ ticket: whole(t), row: row(t), warnings: store.warnings });
    }
    if (page[path]) return new Response(page[path][0], { headers: { "content-type": page[path][1] } });
    if (path === "/api/tickets") {
      return Response.json({ tickets: [...tickets.values()].map(row), unreadable, by: o.by, statuses: STATUSES, priorities: PRIORITIES, links: [...new Set(Object.entries(LINKS).flat())] });
    }
    if (path === "/api/search") return Response.json(find([...tickets.values()], url.searchParams.get("q") ?? "").map((h) => ({ id: h.t.id, match: h.match })));
    if (path.startsWith("/api/ticket/")) return Response.json(whole(get(decodeURIComponent(path.slice(12)))));
    if (path === "/api/events") {
      let mine: ReadableStreamDefaultController<string>;
      const beat = setInterval(() => { try { mine.enqueue(": still here\n\n"); } catch { clearInterval(beat); } }, 20_000);
      const stream = new ReadableStream<string>({ start(c) { mine = c; open.add(c); c.enqueue(": hello\n\n"); }, cancel() { open.delete(mine); clearInterval(beat); } });
      return new Response(stream as any, { headers: { "content-type": "text/event-stream" } });
    }
    const file = /^\/files\/([A-Z][A-Z0-9]*-\d+)\/([A-Za-z0-9_-][\w.-]*)$/.exec(path);
    if (file) {
      const at = join(store.home, "files", file[1]!, file[2]!), type = TYPES[file[2]!.split(".").pop()!.toLowerCase()];
      if (fs.lstatSync(at, { throwIfNoEntry: false })?.isFile()) return new Response(Bun.file(at), { headers: type ? { "content-type": type } : { "content-type": "application/octet-stream", "content-disposition": "attachment" } });
    }
    return Response.json({ error: "there's nothing here" }, { status: 404 });
  }

  let guard = o.guard;
  const options = {
    port: o.port, hostname: "127.0.0.1", idleTimeout: 60, maxRequestBodySize: 2_000_000,
    async fetch(req: Request): Promise<Response> {
      let r = await guard!(req);
      if (!r) try { r = await answer(req); }
      catch (e: any) { r = Response.json({ error: e.message }, { status: e instanceof Conflict ? 409 : e instanceof FudaError ? 400 : 500 }); }
      for (const [k, v] of Object.entries(HEADERS)) r.headers.set(k, v);
      return r;
    },
  };
  let server: ReturnType<typeof Bun.serve>;
  try { server = Bun.serve(options); }
  catch (e: any) { watcher.close(); throw e.code === "EADDRINUSE" ? new FudaError(`port ${o.port} is taken: Fuda's page may be open there already. Another one: --port ${o.port + 1}`) : e; }
  guard ??= makeGuard(server.port!);
  if (o.onChange) { after = onChange(o.onChange, o.times); after.changed(); }     // (once now: something may have changed while no server ran)
  return { url: `http://localhost:${server.port}`, port: server.port, stop() { watcher.close(); clearTimeout(soon); after?.stop(); open.forEach((c) => { try { c.close(); } catch {} }); return server.stop(true); } };
}
