// Compares Fuda's tickets with what Linear said, field by field, and prints the counts and every difference.
//
//   bun tools/linear-check.ts [<page.json>…]     without pages: what was kept in linear/issues.json at the last import
//
// It shares no code with the import, and reads the tickets through `fuda export`, so that a mistake in one shows in the other.
import { join } from "node:path";
import { homedir } from "node:os";

const home = process.env.FUDA_HOME || join(homedir(), ".fuda"), pages = process.argv.slice(2);
const read = (file: string) => Bun.file(file).json();
const kept = await read(join(home, "linear/issues.json"));
const linear: any[] = pages.length ? (await Promise.all(pages.map(read))).flatMap((p) => p.issues) : kept.issues;
const out = Bun.spawnSync([join(import.meta.dir, "../bin/fuda"), "export"], { env: { ...process.env, FUDA_HOME: home }, maxBuffer: 1e9 });
if (out.exitCode) { console.error(out.stderr.toString()); process.exit(1); }
const fuda = new Map<string, any>(JSON.parse(out.stdout.toString()).map((t: any) => [t.id, t]));

/** the text as it should read in Fuda, taken apart at Linear's tags instead of replaced in place */
function expected(text: string): string {
  const attr = (tag: string, name: string) => tag.split(`${name}="`)[1]!.split('"')[0]!;
  return text.split(/(<issue [^>]*>|<pull-request [^>]*>|<linear-image[^>]*>.*?<\/linear-image>|<linear-embed[^>]*>.*?<\/linear-embed>)/).map((part, i) => {
    if (i % 2 === 0) return part;
    if (part.startsWith("<issue ")) return attr(part, "label");
    if (part.startsWith("<pull-request ")) return `[${attr(part, "label")}](${attr(part, "href")})`;
    const it = JSON.parse(part.slice(part.indexOf(">") + 1, part.lastIndexOf("</"))), image = part.startsWith("<linear-image"), a = image ? it.attrs : it;
    return `${image ? "!" : ""}[${a.alt ?? a.title ?? (image ? "picture" : "video")}](${kept.pictures[a.src.split("?")[0]] ?? a.src.split("?")[0]})`;
  }).join("");
}

// Every link as one line of text, gathered from both ends in Linear.
const links = new Map<string, Set<string>>(), fudaLinks = new Map<string, Set<string>>();
const add = (to: typeof links, line: string, ...ids: string[]) => ids.forEach((id) => to.set(id, (to.get(id) ?? new Set()).add(line)));
const pair = (a: string, b: string) => [a, b].sort().join(" related ");
for (const i of linear) {
  const me = i.identifier;
  for (const r of i.relations) {
    const other = r.issue.identifier, from = r.direction === "outbound" ? me : other, to = from === me ? other : me;
    add(links, r.relationType === "related" ? pair(me, other) : `${from} ${r.relationType.startsWith("duplicate") ? "duplicates" : "blocks"} ${to}`, me, other);
  }
  if (i.parentIssue) add(links, `${me} child-of ${i.parentIssue.identifier}`, me, i.parentIssue.identifier);
}
for (const t of fuda.values()) for (const l of t.links) add(fudaLinks, l.kind === "related" ? pair(t.id, l.id) : `${t.id} ${l.kind} ${l.id}`, t.id, l.id);

const differ: string[] = [];
let fields = 0, comments = 0;
for (const i of linear) {
  const t = fuda.get(i.identifier);
  if (!t) { differ.push(`${i.identifier}: not in Fuda`); continue; }
  const is = (what: string, theirs: unknown, ours: unknown) => {
    fields++;
    const [a, b] = [theirs ?? null, ours ?? null].map((v) => JSON.stringify(v));
    if (a !== b) differ.push(`${t.id} ${what}: Linear ${a!.slice(0, 80)} · Fuda ${b!.slice(0, 80)}`);
  };
  is("title", i.title.trim().split(/\s+/).join(" "), t.title);
  is("status", i.status, t.status);
  is("priority", i.priority === "No priority" ? "None" : i.priority, t.priority);
  is("project", i.project ? i.project.name : "", t.project);
  is("labels", i.labels.map((l: any) => l.name).sort(), [...t.labels].sort());
  is("description", expected(i.description ?? ""), t.body);
  is("links", [...links.get(t.id) ?? []].sort(), [...fudaLinks.get(t.id) ?? []].sort());
  is("by", i.creator ? i.creator.name : "Linear", t.by);
  is("created", i.createdAt, t.created);
  is("updated", i.updatedAt, t.updated);
  is("completed or canceled", i.completedAt || i.canceledAt, t.closed);
  is("Linear's address", i.url, t.linear?.url);
  is("assignee", i.assignee?.name, t.linear?.assignee);
  is("milestone", i.projectMilestone?.name, t.linear?.milestone);
  is("started", i.startedAt, t.linear?.started);
  is("archived", i.archivedAt, t.linear?.archived);
  is("attachments", i.attachments.map((a: any) => [a.title, a.url]), (t.linear?.attachments ?? []).map((a: any) => [a.title, a.url]));
  is("number of comments", i.comments.length, t.comments.length);
  i.comments.toSorted((a: any, b: any) => a.createdAt.localeCompare(b.createdAt)).forEach((c: any, n: number) => {
    comments++;
    const o = t.comments[n];
    is(`comment ${n + 1}`, [c.createdAt, c.author?.name ?? "Linear", expected(c.body)], o && [o.at, o.by, o.body]);
  });
}

function counts(what: string, theirs: (i: any) => string, ours: (t: any) => string) {
  const rows = new Map<string, [number, number]>();
  const up = (k: string, n: 0 | 1) => { const r = rows.get(k) ?? [0, 0]; r[n]++; rows.set(k, r); };
  linear.forEach((i) => up(theirs(i), 0)); fuda.forEach((t) => up(ours(t), 1));
  console.log(`\n${what.padEnd(14)} Linear  Fuda`);
  for (const [k, [a, b]] of [...rows].sort((x, y) => y[1][0] - x[1][0])) console.log(`${k.padEnd(14)} ${String(a).padStart(6)} ${String(b).padStart(5)}${a === b ? "" : "  ← differs"}`);
}
const highest = (ids: string[]) => Math.max(...ids.map((id) => Number(id.split("-")[1])));
console.log(`Tickets: Linear ${linear.length}, Fuda ${fuda.size}. Highest number: Linear ${highest(linear.map((i) => i.identifier))}, Fuda ${highest([...fuda.keys()])}`);
counts("Project", (i) => i.project?.name ?? "(none)", (t) => t.project || "(none)");
counts("Status", (i) => i.status, (t) => t.status);
const paths: string[] = Object.values(kept.pictures), missing: string[] = [];
for (const p of paths) if (!(await Bun.file(join(home, p)).exists()) || ![...fuda.values()].some((t) => JSON.stringify(t).includes(`](${p})`))) missing.push(p);
console.log(`\nPictures: ${paths.length} saved, ${missing.length} missing or not in their ticket's text${missing.length ? `: ${missing.join(", ")}` : ""}`);
const keys = [out.stdout.toString(), JSON.stringify(kept)].join("").match(/[?&](signature|token|X-Amz-Signature)=/gi) ?? [];
console.log(`Signed links in the tickets or the kept export: ${keys.length}`);
const only = [...fuda.keys()].filter((id) => !linear.some((i) => i.identifier === id));
if (only.length) console.log(`\nOnly in Fuda: ${only.join(", ")}`);
console.log(`\n${fields} fields compared on ${linear.length} tickets and ${comments} comments: ${differ.length} differ`);
differ.forEach((d) => console.log(`  ${d}`));
process.exitCode = differ.length || missing.length || keys.length ? 1 : 0;
