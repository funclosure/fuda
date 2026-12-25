// The page's server: the tickets as JSON, the changes, and a word to every open page when a ticket changes, whoever
// changed it. It listens on this Mac only; guard.ts decides what it answers.
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { find } from "./find.ts";
import { makeGuard } from "./guard.ts";
import { render } from "./markdown.ts";
import { HOME, look as lookAt, named, stillOf } from "./named.ts";
import { onChange, type OnChange } from "./onchange.ts";
import { iconFrom, kindOf, KINDS } from "./pictures.ts";
import { iconOf, Store, type Put, type Unreadable } from "./store.ts";
import { teller, type Teller } from "./tell.ts";
import { clean, FudaError, LINKS, oneLine, PRIORITIES, revOf, STATUSES, type Comment, type Ticket, type Told } from "./ticket.ts";

const WEB = join(import.meta.dir, "../web");
/** a picture the page sent waits here, outside the tracker, until the text that names it is saved */
const PASTED = join(tmpdir(), "fuda-pasted");
const NAMED = /(?:!\[([^\]\n]*)\]\()?(?<![\w/.-])pasted\/([0-9a-f]{16}\.(?:png|jpg|gif|webp))/g;
/** the text, with the pictures that were waiting now kept beside its ticket */
const settle = (body: string, put: Put) => body.replace(NAMED, (_, words: string | undefined, name: string) => {
  let bytes: Uint8Array;
  try { bytes = fs.readFileSync(join(PASTED, name)); }
  catch { throw new FudaError(`The picture “${words || name}” isn't waiting here any more. Take it out of the text, and add it again.`); }
  const file = put(words || "picture", bytes);
  return words === undefined ? file : `![${words}](${file}`;
});
/** for what has another address whenever it changes */
const FOREVER = "private, max-age=31536000, immutable";
const HEADERS = {
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; media-src 'self'; manifest-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store",
};

class Conflict extends FudaError {}

/** what the list needs of a ticket */
const row = (t: Ticket) => ({
  id: t.id, title: t.title, status: t.status, priority: t.priority, project: t.project, labels: t.labels,
  created: t.created, updated: t.updated, closed: t.closed,
});

/** `onChange`: a command to run after a ticket changes; of `project` only, if that's given. `tell`: one that passes comments on */
export async function serve(store: Store, o: { port: number; by: string; guard?: ReturnType<typeof makeGuard>; onChange?: string; project?: string; home?: string; times?: Parameters<typeof onChange>[1]; tell?: string; limits?: Parameters<typeof teller>[1] }) {
  const built = await Bun.build({ entrypoints: [join(WEB, "app.ts")], target: "browser" });
  const file = (name: string) => fs.readFileSync(join(WEB, name));
  const page: Record<string, [string | Buffer<ArrayBuffer>, string]> = {
    "/": [file("index.html"), "text/html; charset=utf-8"],
    "/app.js": [await built.outputs[0]!.text(), "text/javascript; charset=utf-8"],
    "/style.css": [file("style.css"), "text/css; charset=utf-8"],
    "/PaperMono.woff2": [file("PaperMono.woff2"), "font/woff2"],
    "/icon.svg": [file("icon.svg"), "image/svg+xml"],
    "/manifest.json": [file("manifest.json"), "application/manifest+json"],
  };
  for (const size of [180, 192, 512]) page[`/icon-${size}.png`] = [file(`icon-${size}.png`), "image/png"];

  const home = o.home ?? HOME;
  let tickets = new Map<string, Ticket>(), unreadable: Unreadable[] = [], icons: Record<string, string> = {};
  const open = new Set<ReadableStreamDefaultController<string>>();
  const tell = (what: object) => open.forEach((c) => { try { c.enqueue(`data: ${JSON.stringify(what)}\n\n`); } catch { open.delete(c); } });
  let after: OnChange | undefined;
  const ours = (t?: Ticket) => !!t && (!o.project || t.project.toLowerCase() === o.project.toLowerCase());
  /** reads the folder again, and tells the pages what's different */
  function look() {
    const now = store.all(), next = new Map(now.tickets.map((t) => [t.id, t]));
    const changed = now.tickets.filter((t) => !Bun.deepEquals(tickets.get(t.id), t)), gone = [...tickets.keys()].filter((id) => !next.has(id));
    // (where the page finds each project's icon: another address when it's another picture, so a browser can keep it)
    const pictures = Object.fromEntries([...new Set(now.tickets.map((t) => t.project))].flatMap((p) => { const f = p && fs.statSync(join(store.home, iconOf(p)), { throwIfNoEntry: false }); return f ? [[p, `/${iconOf(p)}?${Math.round(f.mtimeMs)}`]] : []; }));
    const other = !Bun.deepEquals(unreadable, now.unreadable) || !Bun.deepEquals(icons, pictures);
    // (a ticket that left the project, or is gone, was ours before)
    if ([...changed.map((t) => t.id), ...gone].some((id) => ours(tickets.get(id)) || ours(next.get(id)))) after?.changed();
    tickets = next; unreadable = now.unreadable; icons = pictures;
    if (changed.length || gone.length || other) tell({ changed: changed.map(row), gone, unreadable, icons });
  }
  look();
  let soon: Timer | undefined;
  fs.mkdirSync(join(store.home, "icons"), { recursive: true });
  const watchers = ["tickets", "icons"].map((folder) => fs.watch(join(store.home, folder), () => {
    soon ??= setTimeout(() => { soon = undefined; try { look(); } catch (e: any) { console.error(`fuda: ${e.message}`); } }, 30);
  }));

  /** who to show. Linear signed every session's work with its one account, so what that account wrote is only "from Linear" */
  const who = (by: string) => [...tickets.values()].some((t) => t.linear && t.by === by) ? "from Linear" : by;
  /** the files a text names, for the page: where to ask for each, or why it can't be shown. `n`: 0 is the description, 1 the first comment */
  const filesOf = (t: Ticket, n: number) => Promise.all(named(n ? t.comments[n - 1]!.body : t.body, home).map(async (path, i) => {
    const f = await lookAt(path, home);
    if ("why" in f) return { path, why: f.why };
    const src = `/named/${t.id}/${n}/${i}`, video = f.type.startsWith("video/");
    return { path, src, video, ...(video && f.type !== "video/webm" ? { still: `${src}/still?${f.changed}` } : {}) };          // (macOS doesn't read WebM)
  }));
  /** each video's still, made when it's first asked for, and again when the video has changed */
  const stills = new Map<string, ReturnType<typeof stillOf>>(), stopped = new AbortController();
  // What's written on the page can go to whoever works on the ticket. Only this server passes a comment on, and only one
  // written here: from the command line anyone can sign as anyone, and sessions would answer each other for ever.
  const post: Teller | undefined = o.tell ? teller(o.tell, o.limits) : undefined, now = new Map<string, Told>();        // (`now`: what's under way)
  const toldOf = (id: string, c: Comment): Told | undefined => now.get(`${id}/${c.at}`) ?? (c.told?.state === "sending" ? { to: c.told.to, state: "not sent", why: "Fuda was stopped before it was" } : c.told);
  /** a ticket as the command gets it: as `show --json`, with who worked on it and where its files are */
  const known = (t: Ticket) => ({ ...t, rev: revOf(t), backlinks: Store.backlinks(t.id, [...tickets.values()]), people: store.people(t.id).filter((n) => n !== o.by), folder: store.home });
  async function pass(id: string, c: Comment) {
    const key = `${id}/${c.at}`, set = (told: Told, extra = {}) => { now.set(key, told); const t = tickets.get(id); if (t) tell({ changed: [row(t)], gone: [], unreadable, ...extra }); };
    if (now.has(key)) return;
    set({ to: c.told!.to, state: "sending" });
    let end: Told | undefined;
    try {
      end = await post!.send(c.told!.to, () => ({ id: key, ticket: known(get(id)), comment: { at: c.at, by: c.by, body: c.body } }), set);
      if (!end) return;
      const told = end;
      set(end, end.state === "sent" ? {} : { unsent: id });
      store.warnings = [];
      store.change(id, o.by, (t) => { const mine = t.comments.find((x) => x.at === c.at); if (mine) mine.told = told; return `comment ${told.state} to ${told.to}`; });
      for (const w of store.warnings) console.error(`fuda: ${w}`);
      now.delete(key);
      look();
    } catch (e: any) {
      // (what became of it isn't in the file then, so it stays in `now`)
      console.error(`${new Date().toLocaleString("sv")} --tell, ${key}: ${e.message}`);
      if (!end) set({ to: c.told!.to, state: "not sent", why: e.message }, { unsent: id });
    }
  }

  const whole = async (t: Ticket) => ({
    ...t, by: who(t.by), rev: revOf(t), backlinks: Store.backlinks(t.id, [...tickets.values()]), html: render(t.body), files: await filesOf(t, 0),
    comments: await Promise.all(t.comments.map(async (c, i) => ({ at: c.at, by: who(c.by), told: toldOf(t.id, c), html: render(c.body), files: await filesOf(t, i + 1) }))),
  });
  const get = (id: unknown) => store.read(store.id(String(id)));
  const nameOf = (to: unknown) => { const name = to === undefined ? "" : oneLine(text(to, "to")); if (name.length > 200) throw new FudaError("That name is too long."); return name; };
  const text = (v: unknown, what: string) => { if (typeof v !== "string") throw new FudaError(`${what} must be text`); return v; };

  const changes: Record<string, (q: any) => Ticket> = {
    "/api/new": (q) => store.create({ title: q.title, status: q.status ?? "Backlog", priority: q.priority ?? "None", project: q.project ?? "", labels: q.labels ?? [] }, o.by, (t, put) => { t.body = settle(clean(text(q.body ?? "", "body")), put); }),
    "/api/change": (q) => store.change(store.id(String(q.id)), o.by, (t, put) => {
      const did: string[] = [], was = t.status;
      for (const f of ["title", "status", "priority", "project", "labels"] as const) if (q[f] !== undefined) {
        // (`was`: what the page thinks is there. If something else is, it's a session's work, and the page must ask)
        if (q.was?.[f] !== undefined && t[f] !== q.was[f] && t[f] !== q[f]) throw new Conflict(`The ${f} changed since: it's “${t[f]}” now.`);
        (t as any)[f] = q[f]; did.push(f);
      }
      if (q.body !== undefined) {
        const body = clean(text(q.body, "body"));
        if (body !== t.body && t.body && q.rev !== revOf(t)) throw new Conflict("The description changed while you were writing.");
        t.body = settle(body, put); did.push("body");
      }
      return did.join() === "status" ? `${was} → ${q.status}` : `edit: ${did.join(", ")}`;
    }).ticket,
    "/api/label": (q) => store.change(store.id(String(q.id)), o.by, (t) => {
      const label = text(q.label, "label");
      t.labels = q.on ? [...t.labels, label] : t.labels.filter((l) => l !== label);
      return `edit: ${q.on ? "label" : "unlabel"} ${label}`;
    }).ticket,
    // (`to`: who gets it; without one it's a note)
    "/api/comment": (q) => {
      const to = nameOf(q.to);
      if (to && !post) throw new FudaError("This page passes no comments on: it was started without --tell.");
      const { ticket } = store.change(store.id(String(q.id)), o.by, (t, put) => {
        const body = clean(text(q.body, "comment"));
        if (!body) throw new FudaError("The comment is empty.");
        t.comments.push({ at: new Date().toISOString(), by: o.by, body: settle(body, put), ...(to ? { told: { to, state: "sending" } } : {}) });
        return "comment";
      });
      if (to) pass(ticket.id, ticket.comments.at(-1)!);
      return ticket;
    },
    // (once more, for one that wasn't sent; to someone else, if it says so)
    "/api/tell": (q) => {
      const t = get(q.id), c = t.comments.find((c) => c.at === q.at && c.by === o.by && c.told), state = c && toldOf(t.id, c)!.state;
      if (!c || !post) throw new FudaError("That comment isn't one to send.");
      if (state === "not sent") { const to = nameOf(q.to) || c.told!.to; now.delete(`${t.id}/${c.at}`); pass(t.id, { ...c, told: { to, state: "sending" } }); }
      return t;
    },
    "/api/link": (q) => { store.link(store.id(String(q.id)), text(q.kind, "kind"), store.id(String(q.to)), o.by, !!q.remove); return get(q.id); },
  };
  /** what brings a picture along, so it may be long, and isn't about one ticket */
  const pictures: Record<string, (q: any) => object> = {
    "/api/picture": (q) => {
      const bytes = Buffer.from(text(q.data, "data"), "base64"), name = `${Bun.SHA256.hash(bytes, "hex").slice(0, 16)}.${kindOf(bytes, text(q.name ?? "picture", "name"))}`;
      fs.mkdirSync(PASTED, { recursive: true, mode: 0o700 });
      fs.writeFileSync(join(PASTED, `${name}.tmp`), bytes);
      fs.renameSync(join(PASTED, `${name}.tmp`), join(PASTED, name));
      return { path: `pasted/${name}` };
    },
    // (without a picture: no icon)
    "/api/icon": (q) => {
      const project = text(q.project, "project");
      if (!project || ![...tickets.values()].some((t) => t.project === project)) throw new FudaError(`There's no project “${project}”.`);
      store.warnings = [];
      store.keep(iconOf(project), q.data === undefined ? null : iconFrom(Buffer.from(text(q.data, "data"), "base64"), text(q.name ?? "picture", "name")), o.by, `${project}: ${q.data === undefined ? "no icon" : "a new icon"}`);
      look();
      return { icons, warnings: store.warnings };
    },
  };

  async function answer(req: Request): Promise<Response> {
    const url = new URL(req.url), path = url.pathname;
    if (req.method === "POST") {
      const change = changes[path], picture = pictures[path];
      if (!change && !picture) return Response.json({ error: "there's nothing here" }, { status: 404 });
      if (!picture && Number(req.headers.get("content-length")) > 2_000_000) return Response.json({ error: "That's too long to save: the most is 200 KB." }, { status: 413 });
      const q = await req.json().catch(() => null);
      if (typeof q !== "object" || q === null) throw new FudaError("send a JSON object");
      if (picture) return Response.json(picture(q));
      store.warnings = [];
      const t = change!(q);
      look();                                     // (so the answer, and what the pages hear, are never behind)
      return Response.json({ ticket: await whole(t), row: row(t), warnings: store.warnings });
    }
    if (page[path]) return new Response(page[path][0], { headers: { "content-type": page[path][1] } });
    if (path === "/api/tickets") {
      return Response.json({ tickets: [...tickets.values()].map(row), unreadable, icons, by: o.by, tells: !!post, statuses: STATUSES, priorities: PRIORITIES, links: [...new Set(Object.entries(LINKS).flat())] });
    }
    if (path === "/api/search") return Response.json(find([...tickets.values()], url.searchParams.get("q") ?? "").map((h) => ({ id: h.t.id, match: h.match })));
    if (path.startsWith("/api/ticket/")) return Response.json(await whole(get(decodeURIComponent(path.slice(12)))));
    if (path.startsWith("/api/who/") && post) return Response.json(await post.who(known(get(decodeURIComponent(path.slice(9))))));
    if (path === "/api/events") {
      let mine: ReadableStreamDefaultController<string>;
      const beat = setInterval(() => { try { mine.enqueue(": still here\n\n"); } catch { clearInterval(beat); } }, 20_000);
      const stream = new ReadableStream<string>({ start(c) { mine = c; open.add(c); c.enqueue(": hello\n\n"); }, cancel() { open.delete(mine); clearInterval(beat); } });
      return new Response(stream as any, { headers: { "content-type": "text/event-stream" } });
    }
    const file = /^\/files\/([A-Z][A-Z0-9]*-\d+)\/([A-Za-z0-9_-][\w.-]*)$/.exec(path), waiting = /^\/pasted\/([0-9a-f]{16}\.[a-z]+)$/.exec(path);
    if (file || waiting) {
      const at = file ? join(store.home, "files", file[1]!, file[2]!) : join(PASTED, waiting![1]!), type = KINDS[path.split(".").pop()!.toLowerCase().replace("jpeg", "jpg")]?.type;
      if (fs.lstatSync(at, { throwIfNoEntry: false })?.isFile()) return new Response(Bun.file(at), { headers: type ? { "content-type": type } : { "content-type": "application/octet-stream", "content-disposition": "attachment" } });
    }
    // (only the ones it told of: no other path is asked of the disk)
    if (path.startsWith("/icons/") && Object.values(icons).some((i) => i.split("?")[0] === path)) return new Response(Bun.file(join(store.home, path)), { headers: { "content-type": "image/png", "cache-control": FOREVER } });
    const place = /^\/named\/([A-Z][A-Z0-9]*-\d+)\/(\d{1,5})\/(\d{1,5})(\/still)?$/.exec(path);
    if (place) {
      const t = get(place[1]), n = Number(place[2]), at = named((n ? t.comments[n - 1]?.body : t.body) ?? "", home)[Number(place[3])];
      const f = at ? await lookAt(at, home) : { why: "isn't named there" };
      if ("file" in f && place[4]) {
        const key = `${f.changed} ${f.file}`;
        if (f.type.startsWith("video/") && !stills.has(key)) stills.set(key, stillOf(f.file, stopped.signal));
        const still = await stills.get(key);
        return still ? new Response(still, { headers: { "content-type": "image/jpeg", "cache-control": FOREVER } }) : Response.json({ error: "there's no still of it" }, { status: 404 });
      }
      if ("file" in f) return new Response(Bun.file(f.file), { headers: { "content-type": f.type, "accept-ranges": "bytes" } });        // (Bun answers byte ranges itself)
      return Response.json({ error: `${at ?? "It"} ${f.why}.` }, { status: 404 });
    }
    return Response.json({ error: "there's nothing here" }, { status: 404 });
  }

  let guard = o.guard;
  const options = {
    port: o.port, hostname: "127.0.0.1", idleTimeout: 60, maxRequestBodySize: 15_000_000,     // (a picture of 10 MB, as the page sends it)
    async fetch(req: Request): Promise<Response> {
      let r = await guard!(req);
      if (!r) try { r = await answer(req); }
      catch (e: any) { r = Response.json({ error: e.message }, { status: e instanceof Conflict ? 409 : e instanceof FudaError ? 400 : 500 }); }
      for (const [k, v] of Object.entries(HEADERS)) if (k !== "cache-control" || !r.headers.has(k)) r.headers.set(k, v);
      return r;
    },
  };
  let server: ReturnType<typeof Bun.serve>;
  try { server = Bun.serve(options); }
  catch (e: any) { watchers.forEach((w) => w.close()); throw e.code === "EADDRINUSE" ? new FudaError(`port ${o.port} is taken: Fuda's page may be open there already. Another one: --port ${o.port + 1}`) : e; }
  guard ??= makeGuard(server.port!);
  if (o.onChange) { after = onChange(o.onChange, o.times); after.changed(); }     // (once now: something may have changed while no server ran)
  return { url: `http://localhost:${server.port}`, port: server.port, stop() { stopped.abort(); watchers.forEach((w) => w.close()); clearTimeout(soon); after?.stop(); post?.stop(); open.forEach((c) => { try { c.close(); } catch {} }); return server.stop(true); } };
}
