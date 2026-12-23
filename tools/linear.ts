// Copies Linear's tickets into Fuda. Run again later, it brings what's new or changed in Linear since the last time, and
// leaves whatever was changed in Fuda as it is. It never talks to Linear itself: a session asks for the pages and saves
// each answer as it came (Linear's ListIssues: the team's "all" view, archiveMode "all", orderBy createdAt ASC, 50 at a
// time, every field that `convert` reads and any other worth keeping), then:
//
//   bun tools/linear.ts <page.json>…       into ~/.fuda, or FUDA_HOME for a rehearsal. Within five minutes of asking:
//                                          Linear's links to pictures stop working after that
//   bun tools/linear-check.ts              then compares the two, field by field
//
// Pictures go in files/FUN-nn/. What Linear said is kept whole, without the signatures on its links, in
// linear/issues.json beside the tickets: it's how the next run knows what changed.
import fs from "node:fs";
import { join } from "node:path";
import { check, FudaError, type Comment, type Link, type Ticket } from "../src/ticket.ts";
import { Store } from "../src/store.ts";

const BY = "Linear", KEPT = "linear/issues.json";

/** the issues from Linear's pages; stops if a page is missing or two of them overlap */
export function joinPages(pages: any[]): any[] {
  const sorted = pages.toSorted((a, b) => a.page.offset - b.page.offset), issues: any[] = [];
  for (const p of sorted) {
    if (p.page.offset !== issues.length) throw new FudaError(`the pages don't join up: one starts at ${p.page.offset}, after ${issues.length} tickets`);
    issues.push(...p.issues);
  }
  if (!sorted.length || sorted.at(-1).page.hasMore) throw new FudaError("the last page is missing: Linear says there are more");
  const ids = issues.map((i) => i.identifier), twice = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (twice.length) throw new FudaError(`in the pages twice, so one may be missing: ${twice.join(", ")}. Ask Linear for them again`);
  return issues;
}

/** the same without the signature on any link to Linear's files: it's a key, if a short-lived one, and another each time */
const unsigned = <T>(value: T): T => JSON.parse(JSON.stringify(value), (_, v) => (typeof v === "string" ? v.replace(SIGNED, "$1") : v));
const SIGNED = /(https:\/\/uploads\.linear\.app\/[^\s"'<>()?\\]+)\?[^\s"'<>()\\]*/g;
const IMAGE = /<linear-image [^<>]*>(\{.*?\})<\/linear-image>/g;

/** where each picture was saved: its address at Linear (unsigned) → its path from the tracker's folder */
export type Pictures = Record<string, string>;
const KINDS: Record<string, { type: string; starts: RegExp }> = {
  png: { type: "image/png", starts: /^\x89PNG\r\n\x1a\n/ }, jpg: { type: "image/jpeg", starts: /^\xff\xd8\xff/ },
  gif: { type: "image/gif", starts: /^GIF8[79]a/ }, webp: { type: "image/webp", starts: /^RIFF[^]{4}WEBP/ },
};
const AT_MOST = 20e6;         // (all together; more than that is worth a question before it goes into git)

/** downloads the pictures we don't have yet. Only signed links: Linear's own samples have none, and stay links */
export async function getPictures(issues: any[], have: Pictures, get: (url: string) => Promise<Response> = (url) => fetch(url, { signal: AbortSignal.timeout(30_000) })) {
  const pictures = { ...have }, files: Record<string, Uint8Array> = {}, not: string[] = [];
  let total = 0;
  for (const i of issues) {
    const texts = [i.description ?? "", ...i.comments.map((c: any) => c.body)];
    for (const [, json] of texts.flatMap((t) => [...t.matchAll(IMAGE)])) {
      const { src, alt, title } = JSON.parse(json!).attrs, url = unsigned(src), called = alt || title || "picture.png";
      if (src === url || pictures[url]) continue;
      try {
        const r = await get(src), type = r.headers.get("content-type")?.split(";")[0], bytes = await r.bytes();
        if (!r.ok) throw new Error(`Linear answered ${r.status}`);
        const end = called.split(".").pop()!.toLowerCase().replace("jpeg", "jpg"), kind = KINDS[end];
        if (!kind || type !== kind.type || !kind.starts.test(Buffer.from(bytes.subarray(0, 16)).toString("latin1"))) throw new Error(`it isn't the ${end} it says it is (sent as ${type})`);
        const plainName = called.replace(/\.[^.]*$/, "").normalize("NFKD").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "picture";     // (one case: to a Mac, A.png is a.png)
        const taken = Object.values(pictures), path = (n: number) => `files/${i.identifier}/${plainName}${n > 1 ? `-${n}` : ""}.${end}`;
        let n = 1; while (taken.includes(path(n))) n++;
        pictures[url] = path(n);
        files[path(n)] = bytes;
        total += bytes.length;
      } catch (e: any) { not.push(`${i.identifier}: ${called}: ${unsigned(String(e.message))}`); }
    }
    const signed = [...JSON.stringify(i).matchAll(SIGNED)].map((m) => m[1]!).filter((url) => !pictures[url]);
    if (signed.length && !not.some((n) => n.startsWith(`${i.identifier}:`))) not.push(`${i.identifier}: ${signed.length} files that aren't pictures`);
  }
  if (total > AT_MOST) throw new FudaError(`nothing was brought in: the pictures come to ${(total / 1e6).toFixed(1)} MB, more than ${AT_MOST / 1e6}`);
  return { pictures, files, not };
}

/** Linear's text as plain Markdown: its own tags become the number, link or picture they stand for */
const plain = (s: string | null, pictures: Pictures) => (s ?? "")
  .replace(/<issue [^<>]*?label="([^"]+)"[^<>]*?\/>/g, "$1")
  .replace(/<pull-request [^<>]*?label="([^"]+)" href="([^"]+)"[^<>]*?\/>/g, "[$1]($2)")
  .replace(/<linear-(image|embed) [^<>]*>(\{.*?\})<\/linear-\1>/g, (_, kind, json) => {
    const { attrs, ...own } = JSON.parse(json), it = attrs ?? own;
    return `${kind === "image" ? "!" : ""}[${it.alt || it.title || (kind === "image" ? "picture" : "video")}](${pictures[it.src] ?? it.src})`;
  });

const PRIORITY: Record<string, string> = { "No priority": "None" };
const name = (who: any) => who?.name ?? BY;

/** what of an issue the ticket has a place for; anything else that isn't empty is named in the report */
const CARRIED = ["id", "identifier", "title", "status", "statusType", "priority", "project", "labels", "relations", "parentIssue", "creator", "createdAt",
  "updatedAt", "completedAt", "canceledAt", "description", "comments", "url", "assignee", "projectMilestone", "startedAt", "archivedAt", "attachments"];
const CARRIED_COMMENT = ["id", "createdAt", "author", "body", "url", "updatedAt"];

export function convert(i: any, pictures: Pictures = {}): Ticket {
  const links: Link[] = [];
  for (const r of i.relations) {
    const id = r.issue.identifier;
    if (r.relationType === "related") { if (Number(i.identifier.split("-")[1]) < Number(id.split("-")[1])) links.push({ kind: "related", id }); }
    else if (r.direction === "inbound") continue;              // (it's on the other one, outbound)
    else if (r.relationType === "blocks") links.push({ kind: "blocks", id });
    else if (r.relationType === "duplicate") links.push({ kind: "duplicates", id });
    else throw new FudaError(`${i.identifier} has a kind of link I don't know: ${r.relationType}`);
  }
  if (i.parentIssue) links.push({ kind: "child-of", id: i.parentIssue.identifier });
  const comments: Comment[] = i.comments.map((c: any) => ({ at: c.createdAt, by: name(c.author), body: plain(c.body, pictures) }));
  // What Fuda has no field for, as Linear had it.
  const linear = Object.fromEntries(Object.entries({
    url: i.url, assignee: i.assignee?.name, milestone: i.projectMilestone?.name, started: i.startedAt, archived: i.archivedAt,
    attachments: i.attachments.length ? i.attachments.map((a: any) => ({ title: a.title, url: a.url })) : undefined,
  }).filter(([, v]) => v != null));
  try {
    return check({
      id: i.identifier, title: i.title, status: i.status, priority: PRIORITY[i.priority] ?? i.priority, project: i.project?.name ?? "",
      labels: i.labels.map((l: any) => l.name).sort(), links: links.sort((a, b) => (a.kind + a.id < b.kind + b.id ? -1 : 1)),
      by: name(i.creator), created: i.createdAt, updated: i.updatedAt, closed: i.completedAt ?? i.canceledAt ?? undefined,
      body: plain(i.description, pictures), comments: comments.sort((a, b) => (a.at < b.at ? -1 : 1)), linear,
    });
  } catch (e: any) { throw new FudaError(`${i.identifier}: ${e.message}`); }
}

/** takes into `t` what changed in Linear between `was` and `now`; says what it took, and what it left because Fuda changed it too */
export function merge(t: Ticket, was: Ticket, now: Ticket): { took: string[]; left: string[] } {
  const took: string[] = [], left: string[] = [], same = (a: unknown, b: unknown) => Bun.deepEquals(a, b);
  for (const f of ["title", "status", "priority", "project", "body", "by", "created", "linear"] as const) {
    if (same(was[f], now[f]) || same(t[f], now[f])) continue;
    if (!same(t[f], was[f])) { left.push(f); continue; }
    (t as any)[f] = now[f];
    took.push(f);
  }
  if (t.status === now.status && t.closed === was.closed) t.closed = now.closed;
  for (const f of ["labels", "links"] as const) {
    const has = (list: unknown[], x: unknown) => list.some((y) => same(x, y));
    const merged = [...t[f].filter((x) => has(now[f], x) || !has(was[f], x)), ...now[f].filter((x) => !has(was[f], x) && !has(t[f], x))];
    if (!same(merged, t[f])) { (t as any)[f] = merged; took.push(f); }
  }
  const find = (list: Comment[], c: Comment) => list.find((o) => o.at === c.at && o.by === c.by);
  for (const c of now.comments) {
    const old = find(was.comments, c), ours = find(t.comments, c);
    if (old?.body === c.body || ours?.body === c.body) continue;
    if (!old && !ours) { t.comments.push(c); took.push("a comment"); }
    else if (ours && ours.body === old?.body) { ours.body = c.body; took.push("an edited comment"); }
    else left.push(`the comment of ${c.at}`);
  }
  for (const c of was.comments) if (!find(now.comments, c) && find(t.comments, c)) left.push(`the comment of ${c.at}, deleted in Linear`);
  t.comments.sort((a, b) => (a.at < b.at ? -1 : 1));
  if (t.updated === was.updated) t.updated = now.updated;
  return { took, left };
}

export async function bring(store: Store, signed: any[], get?: (url: string) => Promise<Response>) {
  const file = join(store.home, KEPT), kept = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { pictures: {}, issues: [] };
  const { pictures, files, not } = await getPictures(signed, kept.pictures, get), issues = unsigned(signed);
  const before = new Map<string, Ticket>(kept.issues.map((i: any) => [i.identifier, convert(i, kept.pictures)]));
  const { tickets, unreadable } = store.all();
  if (unreadable.length) throw new FudaError(`nothing was brought in, since these can't be read: ${unreadable.map((u) => u.file).join(", ")}`);
  const here = new Map(tickets.map((t) => [t.id, t])), theirs = issues.map((i) => convert(i, pictures));

  const report = { added: [] as string[], changed: [] as string[], left: [] as string[], clash: [] as string[], gone: [] as string[], not, saved: Object.entries(files).map(([f, b]) => `${f}  ${(b.length / 1e3).toFixed(0)} KB`), onlyInTheExport: {} as Record<string, number> };
  for (const [path, bytes] of Object.entries(files)) store.keep(path, bytes, BY, `${path.split("/")[1]} its picture`);
  report.added = store.import(theirs.filter((t) => !here.has(t.id)), BY).added;
  for (const now of theirs) {
    if (!here.has(now.id)) continue;
    // Never brought in before, and not from Linear: two tickets with one number. Neither is touched.
    if (!before.has(now.id) && !here.get(now.id)!.linear) { report.clash.push(now.id); continue; }
    if (!before.has(now.id) && !Bun.deepEquals(here.get(now.id), now)) { report.left.push(`${now.id}: it's different here, with no record of what Linear said last time`); continue; }
    let said = { took: [] as string[], left: [] as string[] };
    const { changed } = store.change(now.id, BY, (t) => { said = merge(t, before.get(now.id) ?? now, now); return `from Linear: ${said.took.join(", ") || "dates"}`; });
    if (changed) report.changed.push(`${now.id}: ${said.took.join(", ") || "dates"}`);
    if (said.left.length) report.left.push(`${now.id}: ${said.left.join(", ")}`);
  }
  const ids = new Set(theirs.map((t) => t.id));
  report.gone = [...before.keys()].filter((id) => !ids.has(id));
  const count = (o: any, carried: string[], what = "") => {
    for (const [k, v] of Object.entries(o)) if (!carried.includes(k) && v && !(Array.isArray(v) && !v.length)) report.onlyInTheExport[what + k] = (report.onlyInTheExport[what + k] ?? 0) + 1;
  };
  for (const i of issues) { count(i, CARRIED); for (const c of i.comments) count(c, CARRIED_COMMENT, "comment "); }
  store.keep(KEPT, JSON.stringify({ pictures, issues }, null, 1) + "\n", BY, `What Linear said about ${issues.length} tickets`);
  return report;
}

if (import.meta.main) {
  try {
    const files = process.argv.slice(2);
    if (!files.length) throw new FudaError("it's: bun tools/linear.ts <page.json>…");
    const store = Store.open(), r = await bring(store, joinPages(files.map((f) => JSON.parse(fs.readFileSync(f, "utf8")))));
    const say = (what: string, list: string[]) => list.length && console.log(`${what}:\n${list.map((l) => `  ${l}`).join("\n")}`);
    console.log(`${store.home}: ${r.added.length} added, ${r.changed.length} changed`);
    say("Pictures saved", r.saved);
    say("Files at Linear that weren't saved, so their links stay", r.not);
    say("Changed", r.changed);
    say("Changed in both, so Fuda's was left as it is", r.left);
    say("Two different tickets with one number, neither touched", r.clash);
    say("No longer in Linear, kept here", r.gone);
    say(`Not on the tickets, only in ${KEPT}`, Object.entries(r.onlyInTheExport).map(([k, n]) => `${k} (${n})`));
    store.warnings.forEach((w) => console.error(w));
  } catch (e: any) { console.error(e instanceof FudaError ? e.message : e); process.exitCode = 1; }
}
